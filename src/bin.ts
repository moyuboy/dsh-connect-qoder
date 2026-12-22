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
import { homedir } from 'node:os'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { baseCreditExpiresAtMs, creditsTotal, dedicatedCountedInTotal, usableCreditExpiryMs } from './credit-rules.ts'
import { resolveDeviceRiskComponent } from './device-risk.ts'

const JSON_SCHEMA_VERSION = 2
const REGION_KEYS: readonly QoderRegion[] = ['cn', 'global']
/** JSON 里的凭据范围：CLI 只读环境变量与本地 vault，看不到宿主进程内的设置页 PAT。 */
export const CLI_CREDENTIAL_SCOPE = 'cli-env-vault' as const
const CLI_CREDENTIAL_SCOPE_NOTE = 'Credential scope: environment variables + local vault only (settings-page PATs are not visible to this CLI).'

/**
 * Remove token-like strings from an unexpected diagnostic message.
 *
 * 与 upstream.ts 的错误/日志共用同一份脱敏规则，避免 CLI 与宿主出现两种脱敏口径。
 */
export function safeMessage(error: unknown): string {
  return redactSensitiveText(error instanceof Error ? error.message : String(error))
}

/**
 * 把输出路径里的用户主目录缩成 `~`，避免把本机用户名带进诊断文本。
 *
 * 只改写展示，不改变实际文件操作；Windows 上盘符大小写可能不同，比较时按
 * 平台折叠大小写。家目录之外的自定义路径没有可安全缩写的公共前缀，原样返回。
 */
export function displayPath(path: string, home: string = homedir()): string {
  const absolute = resolve(path)
  const homeAbsolute = resolve(home)
  const fold = (text: string): string => process.platform === 'win32' ? text.toLowerCase() : text
  const shortenUnder = (root: string): string | undefined => {
    if (fold(absolute) === fold(root)) return '~'
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`
    return fold(absolute).startsWith(fold(prefix)) ? `~${absolute.slice(root.length)}` : undefined
  }
  const underHome = shortenUnder(homeAbsolute)
  if (underHome !== undefined) return underHome
  // DSH_HOME can be moved outside the user's home (CI and custom deployments);
  // showing that absolute path would still leak the operator's filesystem.
  // Only consult it when the caller did not pass an explicit home, so direct
  // displayPath(path, home) tests keep their precise contract.
  if (home === homedir()) {
    const dshHome = process.env.DSH_HOME
    if (dshHome !== undefined && dshHome !== '') {
      const underDshHome = shortenUnder(resolve(dshHome))
      if (underDshHome !== undefined) return underDshHome
    }
  }
  return path
}

type CliPatSource = 'env' | 'vault' | 'none'

function cliPatSourceOf(envPatPresent: boolean, vaultAccounts: number): CliPatSource {
  return envPatPresent ? 'env' : (vaultAccounts > 0 ? 'vault' : 'none')
}

function errorTextOf(error: unknown): string {
  return isQoderUpstreamError(error)
    ? `${error.kind} (HTTP ${error.status}): ${safeMessage(error.message)}`
    : safeMessage(error)
}

// 财务数值与到期判定统一来自共享的纯积分规则模块（宿主/CLI 同口径）。

function printHelp(): void {
  process.stdout.write([
    'Usage: dsh-connect-qoder <doctor|status|logout> [--json] [--region cn|global]',
    '',
    '  doctor   CLI-visible PAT, device risk, cosy fingerprint, pi-ai, heartbeat, vault (offline)',
    '  status   per-region CLI-visible PAT, upstream model-list reachability, credits',
    '  logout   clear the local vault accounts + pool measurements for a region',
    '  --json   emit one secret-free JSON document',
    '',
    'Credential scope: environment variables + local vault only. A PAT saved in the',
    'settings page lives inside the host and is not visible to this CLI.',
    '',
    'CLI-visible credentials come from the environment:',
    `  ${QODER_PAT_ENV_VARS.global}   (global, qoder.sh)`,
    `  ${QODER_PAT_ENV_VARS.cn}       (CN, qoder.com.cn)`,
    'or from the local vault ($DSH_HOME/.qoder-accounts.<region>.json).',
    '',
    'Exit codes: 0 healthy; 1 no CLI-visible PAT, a failed credit read, or a failed doctor health check; 2 invalid arguments.',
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

interface DoctorDeviceRisk {
  required: boolean
  component: 'present' | 'missing' | 'not-required'
}

interface DoctorEntry {
  region: string
  gateway: string
  patEnv: string
  patPresent: boolean
  /** 只可能是 env / vault / none；设置页 PAT 不在此 CLI 的可见范围内。 */
  patSource: CliPatSource
  vaultAccounts: number
  deviceRisk: DoctorDeviceRisk
  fingerprint: {
    machineId: string
    machineType: string
    machineToken: string
  }
}

export interface DoctorReport {
  schemaVersion: number
  credentialScope: typeof CLI_CREDENTIAL_SCOPE
  ok: boolean
  issues: string[]
  piAi: { generation: string, version: string }
  heartbeat: { present: boolean, alive: boolean, pid?: number }
  entries: DoctorEntry[]
}

export interface DoctorOptions {
  /**
   * Resolve the local UMID component for a region.
   *
   * doctor only checks whether a component exists; it never executes the
   * component or reads/prints the device identity. The default uses the same
   * detector as the runtime (including the Windows uninstall-registry fallback);
   * tests inject a deterministic result.
   */
  probeDeviceRisk?: (region: QoderRegion) => Promise<string | undefined>
}

type DoctorHealthInput = Pick<DoctorReport, 'piAi' | 'heartbeat' | 'entries'>

/**
 * Health issues that make `doctor` exit non-zero.
 *
 * A missing region is informational when another region has a CLI-visible PAT;
 * with no visible PAT at all (or when `--region` limits the entries to one
 * unconfigured region) it is a failure. Device-risk is required only for a
 * region that actually has a CLI-visible credential, so a CN-only user without
 * the Qoder desktop client is not reported as unhealthy for global check-in.
 */
export function doctorIssuesOf(report: DoctorHealthInput): string[] {
  const issues: string[] = []
  if (!report.entries.some(entry => entry.patSource !== 'none')) issues.push('no-cli-visible-pat')
  if (report.piAi.generation === 'unknown') issues.push('pi-ai-unavailable')
  if (report.heartbeat.present && !report.heartbeat.alive) issues.push('heartbeat-stale')
  for (const entry of report.entries) {
    if (entry.deviceRisk.required && entry.deviceRisk.component === 'missing' && entry.patSource !== 'none') {
      issues.push(`device-risk-missing:${entry.region}`)
    }
  }
  return issues
}

export async function collectDoctorReport(
  regions: readonly QoderRegion[] = REGION_KEYS,
  options: DoctorOptions = {},
): Promise<DoctorReport> {
  const piAi = piAiRuntimeInfo()
  const heartbeat = await readHostHeartbeat()
  const probeDeviceRisk = options.probeDeviceRisk ?? ((region: QoderRegion) => resolveDeviceRiskComponent(region))
  const entries: DoctorEntry[] = []
  for (const region of regions) {
    const fingerprint = deriveFingerprint('', `doctor:${region}`)
    const envPat = patFromEnv(region)
    const vault = await new QoderAccountStore(region).vaultAccounts()
    const required = QODER_REGIONS[region].requiresDeviceRisk
    let component: DoctorDeviceRisk['component'] = 'not-required'
    if (required) {
      try {
        component = (await probeDeviceRisk(region)) === undefined ? 'missing' : 'present'
      } catch {
        component = 'missing'
      }
    }
    entries.push({
      region,
      gateway: QODER_REGIONS[region].gateway,
      patEnv: QODER_PAT_ENV_VARS[region],
      patPresent: envPat !== undefined,
      patSource: cliPatSourceOf(envPat !== undefined, vault.length),
      vaultAccounts: vault.length,
      deviceRisk: { required, component },
      fingerprint: {
        machineId: fingerprint.machineId,
        machineType: fingerprint.machineType,
        machineToken: fingerprint.machineToken,
      },
    })
  }
  const health: DoctorHealthInput = {
    piAi: { generation: piAi?.generation ?? 'unknown', version: piAi?.version ?? 'unknown' },
    heartbeat: {
      present: heartbeat !== undefined,
      alive: heartbeat !== undefined && isHeartbeatProcessAlive(heartbeat),
      ...(heartbeat?.pid === undefined ? {} : { pid: heartbeat.pid }),
    },
    entries,
  }
  const issues = doctorIssuesOf(health)
  return {
    schemaVersion: JSON_SCHEMA_VERSION,
    credentialScope: CLI_CREDENTIAL_SCOPE,
    ok: issues.length === 0,
    issues,
    ...health,
  }
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines = [
    `pi-ai: ${report.piAi.generation} (${report.piAi.version})`,
    `heartbeat: ${report.heartbeat.present ? (report.heartbeat.alive ? `alive (pid ${report.heartbeat.pid ?? '?'})` : 'stale') : 'absent'} — ${displayPath(qoderHostHeartbeatPath())}`,
    CLI_CREDENTIAL_SCOPE_NOTE,
  ]
  for (const entry of report.entries) {
    const deviceRisk = !entry.deviceRisk.required
      ? 'not required'
      : entry.deviceRisk.component === 'present'
        ? 'present (component found; not executed)'
        : 'MISSING — install Qoder client or set QODER_UMID_PATH (needed for global credits / check-in)'
    lines.push(`[${entry.region}] ${entry.gateway}`)
    lines.push(`  PAT ${entry.patEnv}: ${entry.patPresent ? 'present' : 'missing'}`)
    lines.push(`  vault: ${entry.vaultAccounts} account(s) — ${displayPath(qoderAccountsPath(entry.region as QoderRegion))}`)
    lines.push(`  CLI-visible PAT: ${entry.patSource}`)
    lines.push(`  device risk: ${deviceRisk}`)
    lines.push(`  fingerprint: machineId=${entry.fingerprint.machineId} type=${entry.fingerprint.machineType}`)
  }
  const missing = report.entries.filter(entry => entry.patSource === 'none')
  if (missing.length > 0) {
    lines.push('', `No CLI-visible PAT (env or vault) for: ${missing.map(entry => entry.region).join(', ')}`)
    lines.push('A settings-page PAT is managed inside the host and is not visible to this CLI.')
  }
  lines.push('', report.ok ? 'Doctor health: OK' : `Doctor health: FAILED (${report.issues.join(', ')})`)
  return `${lines.join('\n')}\n`
}

async function doctor(regions: readonly QoderRegion[]): Promise<DoctorReport> {
  const report = await collectDoctorReport(regions)
  if (process.argv.includes('--json')) printJson(report)
  else process.stdout.write(formatDoctorReport(report))
  return report
}

export interface StatusEntry {
  region: string
  gateway: string
  patSource?: CliPatSource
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
  /** 模型目录读到了，但用量读取失败/没有结果时的原因。 */
  creditsError?: string
}

export interface StatusReport {
  schemaVersion: number
  credentialScope: typeof CLI_CREDENTIAL_SCOPE
  ok: boolean
  entries: StatusEntry[]
}

export type StatusClient = Pick<QoderUpstreamClient, 'fetchModels' | 'fetchUsage'>

/**
 * Status is healthy when at least one requested region has a CLI-visible PAT
 * and no requested region failed its model or usage read.
 *
 * "Healthy" means healthy from the CLI's scope: an unconfigured region is a
 * warning, not a failed read. This mirrors doctor's `no-cli-visible-pat` rule.
 */
export function statusOkOf(entries: readonly StatusEntry[]): boolean {
  return entries.some(entry => (entry.patSource ?? 'none') !== 'none')
    && entries.every(entry => entry.error === undefined && entry.creditsError === undefined)
}

export async function collectStatus(
  regions: readonly QoderRegion[] = REGION_KEYS,
  clientFor: (region: QoderRegion) => StatusClient = region => new QoderUpstreamClient(region),
): Promise<StatusReport> {
  const entries: StatusEntry[] = []
  for (const region of regions) {
    const envPat = patFromEnv(region)
    const store = new QoderAccountStore(region)
    const vault = await store.vaultAccounts()
    const pat = envPat ?? vault[0]?.pat
    const patSource = cliPatSourceOf(envPat !== undefined, vault.length)
    const entry: StatusEntry = {
      region,
      gateway: QODER_REGIONS[region].gateway,
      patSource,
      models: 0,
    }
    if (pat === undefined) {
      entries.push(entry)
      continue
    }
    try {
      const client = clientFor(region)
      const models = await client.fetchModels(pat)
      entry.models = models.length
      try {
        const usage = await client.fetchUsage(pat)
        if (usage === undefined) {
          // Most upstream failures (timeout / 5xx / network) are converted to
          // undefined by fetchUsage. It is NOT a successful zero balance, and
          // must not be swallowed: surface it in JSON and the human output.
          entry.creditsError = 'credits read returned no data (timeout / transient upstream failure)'
        } else {
          const credits = creditsTotal(usage)
          if (credits !== undefined) entry.creditsTotal = credits
          // 与卡片同一判据：只有真的有基础积分（userQuota.total > 0）才写这一行；
          // 有这一项但取不到可用时刻时写 null，输出层渲染成 unknown。
          if ((usage.userQuota?.total ?? 0) > 0) {
            entry.baseExpiresAtMs = baseCreditExpiresAtMs(usage) ?? null
          }
          // 专属积分一个包一行，不合并：各自绑不同模型系列、各有各的到期。
          // 标题优先英文（CLI 输出英文），缺席中文回退、再回退通用词；到期过滤哨兵；
          // counted 判据与宿主「Qwen 计入合计」完全同源（见共享 credit-rules）。
          const rawDedicated = Array.isArray(usage.dedicatedResourcePackages)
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
        }
      } catch (error) {
        // Credits read failure must not mask model-list reachability, but it
        // must remain visible instead of being swallowed into an "OK" line.
        entry.creditsError = errorTextOf(error)
      }
    } catch (error) {
      entry.error = errorTextOf(error)
    }
    entries.push(entry)
  }
  return {
    schemaVersion: JSON_SCHEMA_VERSION,
    credentialScope: CLI_CREDENTIAL_SCOPE,
    ok: statusOkOf(entries),
    entries,
  }
}

export function formatStatusReport(report: StatusReport): string {
  const lines = [CLI_CREDENTIAL_SCOPE_NOTE]
  for (const entry of report.entries) {
    lines.push(`[${entry.region}] ${entry.gateway}`)
    lines.push(`  PAT: ${entry.patSource ?? 'none'}`)
    if (entry.error !== undefined) {
      lines.push(`  upstream: FAILED (${entry.error})`)
    } else if (entry.patSource !== 'none') {
      const credits = entry.creditsTotal === undefined ? '' : `, credits ${entry.creditsTotal}`
      lines.push(`  upstream: OK, ${entry.models} models${credits}`)
      if (entry.creditsError !== undefined) {
        lines.push(`  credits: FAILED (${entry.creditsError})`)
      }
      if (Object.hasOwn(entry, 'baseExpiresAtMs')) {
        const at = entry.baseExpiresAtMs
        const text = at === null || at === undefined
          ? 'unknown (upstream reported no usable expiry)'
          : `${new Date(at).toLocaleString()} (${remainingDaysText(at)})`
        lines.push(`  base credits expire: ${text}`)
      }
      for (const pkg of entry.dedicatedPackages ?? []) {
        const amount = pkg.remaining === undefined
          ? '—'
          : `${pkg.remaining}${pkg.total === undefined ? '' : ` / ${pkg.total}`}`
        const exp = pkg.expiresAtMs === null
          ? 'expiry unknown'
          : `valid until ${new Date(pkg.expiresAtMs).toLocaleDateString()}`
        lines.push(
          `  dedicated: ${pkg.title} — ${amount} left, ${exp} (${pkg.counted ? 'in the total' : 'not in the total'})`,
        )
      }
    }
  }
  const missing = report.entries.filter(entry => (entry.patSource ?? 'none') === 'none')
  if (missing.length > 0) {
    lines.push('', `No CLI-visible PAT (env or vault) for: ${missing.map(entry => entry.region).join(', ')}`)
    lines.push('A settings-page PAT is managed inside the host and is not visible to this CLI.')
  }
  if (!report.ok) lines.push('', 'Status: FAILED (see the FAILED lines or missing CLI-visible PAT above)')
  return `${lines.join('\n')}\n`
}

async function status(regions: readonly QoderRegion[]): Promise<StatusReport> {
  const report = await collectStatus(regions)
  if (process.argv.includes('--json')) printJson(report)
  else process.stdout.write(formatStatusReport(report))
  return report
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
  // Diagnostic output is routinely pasted into issues: keep paths home-relative.
  const shownCleared = cleared.map(path => displayPath(path))
  const shownAbsent = absent.map(path => displayPath(path))
  const shownFailed = failed.map(entry => ({ path: displayPath(entry.path), error: entry.error }))
  if (process.argv.includes('--json')) {
    printJson({ schemaVersion: JSON_SCHEMA_VERSION, cleared: shownCleared, absent: shownAbsent, failed: shownFailed })
    return
  }
  if (cleared.length === 0 && failed.length === 0) {
    process.stdout.write('Nothing to clear (no vault files present).\n')
    return
  }
  if (shownCleared.length > 0) process.stdout.write(`Cleared:\n${shownCleared.map(path => `  ${path}\n`).join('')}`)
  if (shownAbsent.length > 0) process.stdout.write(`Not present (nothing to do):\n${shownAbsent.map(path => `  ${path}\n`).join('')}`)
  if (failed.length > 0) {
    process.stderr.write(`Failed to clear:\n${shownFailed.map(entry => `  ${entry.path}: ${entry.error}\n`).join('')}`)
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
    const report = await doctor(parsedRegion.regions)
    process.exitCode = report.ok ? 0 : 1
    return
  }
  if (command === 'status') {
    const report = await status(parsedRegion.regions)
    process.exitCode = report.ok ? 0 : 1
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
