#!/usr/bin/env node
/**
 * Standalone status/diagnostics CLI for the dsh-connect-qoder bundle.
 *
 * 参考：dsh-connect-workbuddy（MIT，Copyright (c) 2026 LaoDing）——三个子命令
 * 的骨架（`doctor` / `status` / `logout`）、`--json` 输出、`safeMessage` 脱敏与
 * 「凭据来源 + 上游连通性」诊断的结构由该项目设计。
 * 改动（按 Qoder 上游的现实）：
 *   - 凭据只读环境变量 + 本地 vault（CLI 运行于宿主之外，无法访问设置服务）；
 *   - `doctor` 增加 cosy 指纹派生自检、pi-ai 代际、宿主心跳存活、vault 账号计数；
 *   - `status` 汇报每区域凭据来源 + 上游可达性 + 当前剩余积分（总额）；
 *   - `logout` 清除本区域的 vault 凭据与账号池测量副本（可 `--region` 指定，
 *     否则两区域都清）。
 *
 * @module dsh-connect-qoder/bin
 */

import { QoderUpstreamClient, isQoderUpstreamError, QODER_REGIONS, redactSensitiveText } from './upstream.ts'
import type { QoderDedicatedPackage, QoderRegion } from './upstream.ts'
import { deriveFingerprint } from './cosy.ts'
import { QODER_PAT_ENV_VARS, patFromEnv } from './credentials.ts'
import { qoderAccountsPath, QoderAccountStore } from './accounts.ts'
import { qoderPoolStorePath } from './account-pool-store.ts'
import { piAiRuntimeInfo } from './pi-ai-runtime.ts'
import { readHostHeartbeat, isHeartbeatProcessAlive, qoderHostHeartbeatPath } from './host-heartbeat.ts'
import { existsSync, realpathSync } from 'node:fs'
import { rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { baseCreditExpiresAtMs, creditsTotal, dedicatedCountedInTotal, usableCreditExpiryMs } from './credit-rules.ts'

const JSON_SCHEMA_VERSION = 2
const REGION_KEYS: readonly QoderRegion[] = ['cn', 'global']

/**
 * Remove token-like strings from an unexpected diagnostic message.
 *
 * 与 upstream.ts 的错误/日志共用同一份脱敏规则，避免 CLI 与宿主出现两种脱敏口径。
 */
export function safeMessage(error: unknown): string {
  return redactSensitiveText(error instanceof Error ? error.message : String(error))
}

// 财务数值与到期判定统一来自共享的纯积分规则模块（宿主/CLI 同口径）。

function printHelp(): void {
  process.stdout.write([
    'Usage: dsh-connect-qoder <doctor|status|logout> [--json] [--region cn|global]',
    '',
    '  doctor   PAT source, cosy fingerprint, pi-ai generation, heartbeat, vault (no network)',
    '  status   per-region PAT presence, upstream model-list reachability, credits',
    '  logout   clear the local vault accounts + pool measurements for a region',
    '  --json   emit one secret-free JSON document',
    '',
    'Credentials come from the environment:',
    `  ${QODER_PAT_ENV_VARS.global}   (global, qoder.sh)`,
    `  ${QODER_PAT_ENV_VARS.cn}       (CN, qoder.com.cn)`,
    'or from the local vault ($DSH_HOME/.qoder-accounts.<region>.json).',
    '',
  ].join('\n'))
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

/** `--region` 的三态解析结果；非法值必须在任何删除动作之前终止。 */
export type RegionArg =
  | { kind: 'all'; regions: readonly QoderRegion[] }
  | { kind: 'one'; regions: readonly QoderRegion[] }
  | { kind: 'invalid'; reason: string }

/**
 * 三态解析 `--region`，同时严格校验其余 CLI 参数。
 *
 * 支持 `--region cn|global` 与 `--region=cn|global`（两者等价）。值缺失、空值、
 * 以 `-` 开头、区域名非法、重复给 `--region`、未知 flag（如 `--regin`）以及
 * 多余位置参数（如 `logout cn`）都返回 `invalid`：以前缺值/拼错会安静地退回
 * 「全部区域」，而 `logout` 会删掉每个区域的 vault 与池测量文件——一个输入错误
 * 被放大成不可撤销的删除。现在非法参数必须在**任何文件操作之前**终止。
 *
 */
export function regionArgOf(argv: readonly string[]): RegionArg {
  let region: Exclude<RegionArg, { kind: 'invalid' }> | undefined
  let commandSeen = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string
    if (arg === '--json') continue
    if (arg === '--region' || arg.startsWith('--region=')) {
      if (region !== undefined) return { kind: 'invalid', reason: '--region may only be given once' }
      let value: string | undefined
      if (arg === '--region') {
        value = argv[index + 1]
        index += 1
      } else {
        value = arg.slice('--region='.length)
      }
      if (value === undefined || value === '' || value.startsWith('-')) {
        return { kind: 'invalid', reason: '--region requires a value (cn or global)' }
      }
      if (!REGION_KEYS.includes(value as QoderRegion)) {
        return { kind: 'invalid', reason: `--region ${JSON.stringify(value)} is not a known region (expected cn or global)` }
      }
      region = { kind: 'one', regions: [value as QoderRegion] }
      continue
    }
    if (arg.startsWith('-')) {
      return { kind: 'invalid', reason: `unknown option ${JSON.stringify(arg)}` }
    }
    if (arg !== 'doctor' && arg !== 'status' && arg !== 'logout') {
      return { kind: 'invalid', reason: `unexpected argument ${JSON.stringify(arg)}` }
    }
    if (commandSeen) return { kind: 'invalid', reason: `unexpected argument ${JSON.stringify(arg)}` }
    commandSeen = true
  }
  // 唯一允许的位置参数是命令词（由 commandArgOf 负责分发）；裸区域值、第二个命令或
  // 多余的位置参数都已在上面拒绝（`logout --region cn cn` 不会把最后一个 cn 当空气）。
  return region ?? { kind: 'all', regions: REGION_KEYS }
}

function regionArg(): RegionArg {
  return regionArgOf(process.argv.slice(2))
}

/**
 * 从 argv 里取出**命令词**：剥掉 flag 与区域实参，剩下的第一个就是。
 *
 * 必须是「保留**不是** flag、**不是**区域名的实参」。写反成
 * `REGION_KEYS.includes(arg)`（只留 cn/global）会让命令词自己被过滤掉，
 * 于是三条子命令全部只会打印 usage。抽成纯函数就是为了能对它断言。
 */
export function commandArgOf(argv: readonly string[]): string | undefined {
  return argv.filter(
    arg =>
      arg !== '--json'
      && arg !== '--region'
      && !arg.startsWith('--region=')
      && !REGION_KEYS.includes(arg as QoderRegion),
  )[0]
}

interface DoctorEntry {
  region: string
  gateway: string
  patEnv: string
  patPresent: boolean
  vaultAccounts: number
  fingerprint: {
    machineId: string
    machineType: string
    machineToken: string
  }
}

interface DoctorReport {
  schemaVersion: number
  piAi: { generation: string, version: string }
  heartbeat: { present: boolean, alive: boolean, pid?: number }
  entries: DoctorEntry[]
}

async function doctor(): Promise<DoctorReport> {
  const piAi = piAiRuntimeInfo()
  const heartbeat = await readHostHeartbeat()
  const entries: DoctorEntry[] = []
  for (const region of REGION_KEYS) {
    const fingerprint = deriveFingerprint('', `doctor:${region}`)
    const vault = await new QoderAccountStore(region).vaultAccounts()
    entries.push({
      region,
      gateway: QODER_REGIONS[region].gateway,
      patEnv: QODER_PAT_ENV_VARS[region],
      patPresent: patFromEnv(region) !== undefined,
      vaultAccounts: vault.length,
      fingerprint: {
        machineId: fingerprint.machineId,
        machineType: fingerprint.machineType,
        machineToken: fingerprint.machineToken,
      },
    })
  }
  const report: DoctorReport = {
    schemaVersion: JSON_SCHEMA_VERSION,
    piAi: { generation: piAi?.generation ?? 'unknown', version: piAi?.version ?? 'unknown' },
    heartbeat: {
      present: heartbeat !== undefined,
      alive: heartbeat !== undefined && isHeartbeatProcessAlive(heartbeat),
      ...(heartbeat?.pid === undefined ? {} : { pid: heartbeat.pid }),
    },
    entries,
  }
  if (process.argv.includes('--json')) {
    printJson(report)
    return report
  }
  process.stdout.write(`pi-ai: ${report.piAi.generation} (${report.piAi.version})\n`)
  process.stdout.write(`heartbeat: ${report.heartbeat.present ? (report.heartbeat.alive ? `alive (pid ${report.heartbeat.pid ?? '?'})` : 'stale') : 'absent'} — ${qoderHostHeartbeatPath()}\n`)
  for (const entry of entries) {
    process.stdout.write(`[${entry.region}] ${entry.gateway}\n`)
    process.stdout.write(`  PAT ${entry.patEnv}: ${entry.patPresent ? 'present' : 'missing'}\n`)
    process.stdout.write(`  vault: ${entry.vaultAccounts} account(s) — ${qoderAccountsPath(entry.region as QoderRegion)}\n`)
    process.stdout.write(`  fingerprint: machineId=${entry.fingerprint.machineId} type=${entry.fingerprint.machineType}\n`)
  }
  const missing = entries.filter(entry => !entry.patPresent && entry.vaultAccounts === 0)
  if (missing.length > 0) {
    process.stdout.write(`\nNo PAT in the environment or vault for: ${missing.map(entry => entry.region).join(', ')}\n`)
    process.stdout.write('Set the variable above (or add an account in the plugin card) before using that region.\n')
  }
  return report
}

interface StatusEntry {
  region: string
  gateway: string
  patSource?: 'env' | 'vault' | 'none'
  models: number
  creditsTotal?: number
  /** 基础积分到期时刻；缺席 = 该账号没有基础积分这一项，null = 有但上游未给有效时刻。 */
  baseExpiresAtMs?: number | null
  /** 专属积分逐条展示（不合并）；标题/剩余/总额/各自的到期与是否计入合计。 */
  dedicatedPackages?: Array<{
    title: string
    remaining?: number
    total?: number
    expiresAtMs: number | null
    counted: boolean
  }>
  error?: string
}

async function status(): Promise<void> {
  const entries: StatusEntry[] = []
  for (const region of REGION_KEYS) {
    const envPat = patFromEnv(region)
    const store = new QoderAccountStore(region)
    const vault = await store.vaultAccounts()
    const pat = envPat ?? vault[0]?.pat
    const patSource: StatusEntry['patSource'] = envPat !== undefined ? 'env' : (vault.length > 0 ? 'vault' : 'none')
    const entry: StatusEntry = {
      region,
      gateway: QODER_REGIONS[region].gateway,
      ...(patSource === undefined ? {} : { patSource }),
      models: 0,
    }
    if (pat === undefined) {
      entries.push(entry)
      continue
    }
    try {
      const client = new QoderUpstreamClient(region)
      const models = await client.fetchModels(pat)
      entry.models = models.length
      try {
        const usage = await client.fetchUsage(pat)
        const credits = creditsTotal(usage)
        if (credits !== undefined) entry.creditsTotal = credits
        // 与卡片同一判据：只有真的有基础积分（userQuota.total > 0）才写这一行；
        // 有这一项但取不到可用时刻时写 null，输出层渲染成 unknown。
        if (usage !== undefined && (usage.userQuota?.total ?? 0) > 0) {
          entry.baseExpiresAtMs = baseCreditExpiresAtMs(usage) ?? null
        }
        // 专属积分一个包一行，不合并：各自绑不同模型系列、各有各的到期。
        // 标题优先英文（CLI 输出英文），缺席中文回退、再回退通用词；到期过滤哨兵；
        // counted 判据与宿主「Qwen 计入合计」完全同源（见共享 credit-rules）。
        const rawDedicated = Array.isArray(usage?.dedicatedResourcePackages)
          ? usage.dedicatedResourcePackages.filter(
            (pkg): pkg is QoderDedicatedPackage =>
              pkg !== null && typeof pkg === 'object' && !Array.isArray(pkg),
          )
          : []
        if (rawDedicated.length > 0) {
          entry.dedicatedPackages = rawDedicated.map(pkg => ({
            title: pkg.title?.en ?? pkg.title?.zh ?? 'dedicated credits',
            ...(pkg.remaining === undefined ? {} : { remaining: pkg.remaining }),
            ...(pkg.total === undefined ? {} : { total: pkg.total }),
            expiresAtMs: usableCreditExpiryMs(pkg.expiresAtMs) ?? null,
            counted: dedicatedCountedInTotal(pkg),
          }))
        }
      } catch {
        // 用量读取失败不掩盖模型可达性。
      }
    } catch (error) {
      if (isQoderUpstreamError(error)) {
        entry.error = `${error.kind} (HTTP ${error.status}): ${safeMessage(error.message)}`
      } else {
        entry.error = safeMessage(error)
      }
    }
    entries.push(entry)
  }
  if (process.argv.includes('--json')) {
    printJson({ schemaVersion: JSON_SCHEMA_VERSION, entries })
    return
  }
  for (const entry of entries) {
    process.stdout.write(`[${entry.region}] ${entry.gateway}\n`)
    process.stdout.write(`  PAT: ${entry.patSource ?? 'none'}\n`)
    if (entry.error !== undefined) {
      process.stdout.write(`  upstream: FAILED (${entry.error})\n`)
    } else if (entry.patSource !== 'none') {
      const credits = entry.creditsTotal === undefined ? '' : `, credits ${entry.creditsTotal}`
      process.stdout.write(`  upstream: OK, ${entry.models} models${credits}\n`)
      if (Object.hasOwn(entry, 'baseExpiresAtMs')) {
        const at = entry.baseExpiresAtMs
        const text = at === null || at === undefined
          ? 'unknown (upstream reported no usable expiry)'
          : `${new Date(at).toLocaleString()} (${remainingDaysText(at)})`
        process.stdout.write(`  base credits expire: ${text}\n`)
      }
      for (const pkg of entry.dedicatedPackages ?? []) {
        const amount = pkg.remaining === undefined
          ? '—'
          : `${pkg.remaining}${pkg.total === undefined ? '' : ` / ${pkg.total}`}`
        const exp = pkg.expiresAtMs === null
          ? 'expiry unknown'
          : `valid until ${new Date(pkg.expiresAtMs).toLocaleDateString()}`
        process.stdout.write(
          `  dedicated: ${pkg.title} — ${amount} left, ${exp} (${pkg.counted ? 'in the total' : 'not in the total'})\n`,
        )
      }
    }
  }
}

/** `2026-12-17` 之后剩余多少天，给 CLI 一句人话；已过期时明说。 */
function remainingDaysText(atMs: number): string {
  const left = atMs - Date.now()
  if (left <= 0) return 'already past'
  const days = Math.floor(left / 864e5)
  if (days < 1) return 'under 1 day left'
  return days === 1 ? '1 day left' : `${days} days left`
}

type RemoveResult =
  | { outcome: 'cleared' | 'absent'; path: string }
  | { outcome: 'failed'; path: string; error: string }

function errorCodeOf(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object') return undefined
  const code = (error as Record<string, unknown>)['code']
  return typeof code === 'string' ? code : undefined
}

/**
 * 删一个数据文件，并**如实**报告发生了什么（cleared / absent / failed）。
 *
 * - 不使用 `rm(path, { force: true })`：force 会把 ENOENT 抹平成成功，分不清
 *   「我删掉了」与「本来就没有」；先 stat 分类，再执行不带 force 的 rm。
 * - **与宿主共用锁**：宿主对同一数据文件路径（`qoderAccountsPath` /
 *   `qoderPoolStorePath`）的读改写都在 `withFileLock(path, …)` 内；这里传入同一个
 *   path，锁文件由 withFileLock 按该 path 派生，所以落在同一把锁上，避免「宿主读到
 *   旧内容、CLI 删完之后宿主又写回」。不要另建旁路锁文件——不同路径就是不同的锁。
 * - 该 peer 已由 `host-heartbeat` 依赖；缺它时 CLI 原本也无法加载。拿锁失败也如实
 *   按 failed 报告，不吞成已删/未删。
 */
async function removeDataFile(path: string): Promise<RemoveResult> {
  /**
   * `withFileLock` 在数据文件旁边创建 `.lock`，要求父目录已经存在；若 `$DSH_HOME`
   * 目录本身还不存在，这个文件当然也不存在，应该报 `absent` 而不是拿不到锁的
   * `failed`（也不会为了 logout 去凭空创建目录）。
   */
  const parent = dirname(path)
  if (!existsSync(parent)) return { outcome: 'absent', path }
  try {
    return await withFileLock(path, async (): Promise<RemoveResult> => {
      try {
        await stat(path)
      } catch (error) {
        if (errorCodeOf(error) === 'ENOENT') return { outcome: 'absent', path }
        return { outcome: 'failed', path, error: safeMessage(error) }
      }
      try {
        await rm(path)
        return { outcome: 'cleared', path }
      } catch (error) {
        if (errorCodeOf(error) === 'ENOENT') return { outcome: 'absent', path }
        return { outcome: 'failed', path, error: safeMessage(error) }
      }
    })
  } catch (error) {
    if (errorCodeOf(error) === 'ENOENT' && !existsSync(parent)) return { outcome: 'absent', path }
    // 拿锁失败（或锁实现自身抛错）：无法证明文件状态，如实按失败报告。
    return { outcome: 'failed', path, error: safeMessage(error) }
  }
}

async function logout(): Promise<void> {
  const parsed = regionArg()
  if (parsed.kind === 'invalid') {
    // 参数错误必须在**碰任何文件之前**结束：到这里一条 stat 都还没跑过。
    process.stderr.write(`dsh-connect-qoder: ${parsed.reason}\n`)
    process.stderr.write('Refusing to clear anything. Usage: dsh-connect-qoder logout [--json] [--region cn|global]\n')
    process.exitCode = 2
    return
  }
  if (parsed.kind === 'all') {
    process.stderr.write(
      `dsh-connect-qoder: no --region given — clearing ALL regions (${REGION_KEYS.join(', ')}). Pass --region cn|global to clear only one.\n`,
    )
  }
  const results: RemoveResult[] = []
  for (const region of parsed.regions) {
    for (const path of [qoderAccountsPath(region), qoderPoolStorePath(region)]) {
      results.push(await removeDataFile(path))
    }
  }
  const pathsOf = (outcome: RemoveResult['outcome']): string[] =>
    results.filter(entry => entry.outcome === outcome).map(entry => entry.path)
  const cleared = pathsOf('cleared')
  const absent = pathsOf('absent')
  const failed = results
    .filter((entry): entry is Extract<RemoveResult, { outcome: 'failed' }> => entry.outcome === 'failed')
    .map(entry => ({ path: entry.path, error: entry.error }))
  // 有任何一个删不掉就不能报成功：脚本靠退出码判断。
  if (failed.length > 0) process.exitCode = 1
  if (process.argv.includes('--json')) {
    printJson({ schemaVersion: JSON_SCHEMA_VERSION, cleared, absent, failed })
    return
  }
  if (cleared.length === 0 && failed.length === 0) {
    process.stdout.write('Nothing to clear (no vault files present).\n')
    return
  }
  if (cleared.length > 0) process.stdout.write(`Cleared:\n${cleared.map(path => `  ${path}\n`).join('')}`)
  if (absent.length > 0) process.stdout.write(`Not present (nothing to do):\n${absent.map(path => `  ${path}\n`).join('')}`)
  if (failed.length > 0) {
    process.stderr.write(`Failed to clear:\n${failed.map(entry => `  ${entry.path}: ${entry.error}\n`).join('')}`)
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  const parsedRegion = regionArgOf(argv)
  if (parsedRegion.kind === 'invalid') {
    process.stderr.write(`dsh-connect-qoder: ${parsedRegion.reason}\n`)
    process.stderr.write('Refusing to run. Usage: dsh-connect-qoder <doctor|status|logout> [--json] [--region cn|global]\n')
    process.exitCode = 2
    return
  }
  const command = commandArgOf(argv)
  if (command === 'doctor') {
    await doctor()
    return
  }
  if (command === 'status') {
    await status()
    return
  }
  if (command === 'logout') {
    await logout()
    return
  }
  printHelp()
  process.exitCode = command === undefined ? 0 : 2
}

/**
 * 只在**直接执行**本入口时运行 `main()`；被测试/工具 import 时不得打印 Usage 或写
 * `process.exitCode`。两边都先 `realpath`，覆盖符号链接与 Windows 路径分隔符差异。
 */
export function isDirectRun(moduleUrl: string, argv1: string | undefined): boolean {
  if (argv1 === undefined) return false
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(argv1)
  } catch {
    return false
  }
}

if (isDirectRun(import.meta.url, process.argv[1])) void main()
