/**
 * The account pool's RUNTIME store: measured facts, on disk, outside settings.
 *
 * 参考：dingminhua/dsh-connect-workbuddy（MIT）的 `src/account-pool-store.ts`。
 * 改动：文件名前缀换成本插件的 `.qoder-pool`；其余逐行沿用 —— 同一套
 *   `$DSH_HOME` 落盘约定（`withFileLock` + `writeFileAtomic`、`0o600`）、
 *   「观测数据与用户设置分开落盘」（否则卡片草稿保存会用几分钟前的草稿覆盖掉
 *   探测结果）、以及「读写从不抛异常给调用方」。
 *
 * @module dsh-connect-qoder/account-pool-store
 */

import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { QoderPoolCredits, QoderPoolProbe, QoderPoolProbeSource } from './account-pool.ts'
import { normalizeCreditLedger } from './credit-ledger.ts'
import type { QoderCreditLedger } from './credit-ledger.ts'
import { normalizeConversationCreditStore, validateConversationCreditStoreForWrite } from './conversation-credit.ts'
import type { QoderConversationCreditStore } from './conversation-credit.ts'
import type { QoderRegion } from './upstream.ts'

/** On-disk format version; readers reject anything else. */
const STORE_FORMAT_VERSION = 1

/** Filename prefix for one region's measured pool facts. */
const POOL_STORE_PREFIX = '.qoder-pool'

/** The document actually written to disk. */
interface PoolDocument {
  version: typeof STORE_FORMAT_VERSION
  /** Account id → its most recent measurement of the region's target model. */
  probes: Record<string, QoderPoolProbe>
  /**
   * 账号 id → 签到得到的积分批次（issue #31）。
   *
   * 落盘的理由：这些批次是「这批 100 分什么时候作废」的唯一依据，而它只可能
   * 由**一次成功的签到**产生。放在进程内意味着进程一重启，那天领到的 100 分就
   * 从「30 天后过期」变成「不知道什么时候过期」—— 而它其实还在上游账上。
   */
  credits?: Record<string, QoderStoredCheckinBatch[]>
  /**
   * 账号 id → 当日额度窗口的结束时刻（issue #32 的第三条）。
   *
   * `checkinSnapshots` 是进程内的，注释里也写了「重启后由下一次签到重新写入」。
   * 可是 code 110 的兜底冷却（30 分钟）恰恰只在「窗口时刻不知道」时生效，
   * 而进程一重启窗口时刻就没了 —— 兜底于是从「几乎不生效」变成「经常生效」。
   * 把上游给过的那一个时刻落盘，重启后仍能说「约 N 小时后解禁」。
   *
   * 存**时刻**而不是快照对象：`claimed` 是「今天领没领」，跨进程没有意义
   * （今天可能已经过了），而窗口时刻本身就是上游给的一个绝对时间点。
   */
  windows?: Record<string, number>
  /**
   * The last numeric pool-credit snapshot used by ranking. No credential,
   * account name, or upstream text — only account ids and the four numeric
   * fields {@link QoderPoolCredits} defines.
   */
  creditSnapshot?: QoderPoolCreditSnapshot
  /** 积分消耗估算账本；缺席 = 还没开始记录。 */
  creditLedger?: QoderCreditLedger
  /** 按对话（会话）统计的积分分摊账本；只含数值与 id，不存对话文本。 */
  conversationCredit?: QoderConversationCreditStore
}

/** 落盘的一批签到积分（issue #31）。 */
export interface QoderStoredCheckinBatch {
  /** 领取时刻（epoch ms）—— 上游没给，本地在领到的那一刻记下。 */
  atMs: number
  /** 有效天数，来自 `benefit.validity.days`。 */
  validityDays: number
  /** 这一批的数额（`benefit.amount`），缺席 = 上游没说。 */
  amount?: number
}

/**
 * The credential-free numeric snapshot the ranking rule consumes. Persisting
 * it lets a restart (or a process where no settings/composer UI ever opened)
 * rank by the same balances the last successful refresh saw.
 */
export interface QoderPoolCreditSnapshot {
  /** When these readings were taken (epoch ms). */
  atMs: number
  /** Account id → the numeric credit view used by `rankPool`. */
  readings: Record<string, QoderPoolCredits>
}

/** Whether a parsed value looks like a stored probe. */
function isProbe(value: unknown): value is QoderPoolProbe {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const candidate = value as Record<string, unknown>
  return typeof candidate['outcome'] === 'string'
    && typeof candidate['atMs'] === 'number' && Number.isFinite(candidate['atMs'])
    && (candidate['retryAtMs'] === undefined
      || (typeof candidate['retryAtMs'] === 'number' && Number.isFinite(candidate['retryAtMs'])))
    && (candidate['message'] === undefined || typeof candidate['message'] === 'string')
    // A source this build does not recognise is DROPPED, not rejected.
    && (candidate['source'] === undefined || typeof candidate['source'] === 'string')
}

/**
 * 一条落盘的签到批次，形状不对就丢掉（不猜）。
 *
 * `validityDays` 必须是正的有限数：0 或负数会让「到期时刻」落在领取之前，
 * 于是「最近到期」被算成一个已经过去的时刻 —— 那正是 issue #31 前半要修的症状。
 */
function knownBatch(value: unknown): QoderStoredCheckinBatch | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const atMs = record['atMs']
  const validityDays = record['validityDays']
  const amount = record['amount']
  if (typeof atMs !== 'number' || !Number.isFinite(atMs) || atMs <= 0) return undefined
  if (typeof validityDays !== 'number' || !Number.isFinite(validityDays) || validityDays <= 0) return undefined
  return {
    atMs,
    validityDays,
    ...typeof amount === 'number' && Number.isFinite(amount) ? { amount } : {},
  }
}

function knownPoolCredits(value: unknown): QoderPoolCredits | undefined {
  if (!isPlainRecord(value)) return undefined
  const total = value['total']
  const expiringSoon = value['expiringSoon']
  const nearestExpiryMs = value['nearestExpiryMs']
  const planExpiresAtMs = value['planExpiresAtMs']
  if (typeof total !== 'number' || !Number.isFinite(total)) return undefined
  if (typeof expiringSoon !== 'number' || !Number.isFinite(expiringSoon)) return undefined
  if (nearestExpiryMs !== undefined
    && (typeof nearestExpiryMs !== 'number' || !Number.isFinite(nearestExpiryMs))) return undefined
  if (planExpiresAtMs !== undefined
    && (typeof planExpiresAtMs !== 'number' || !Number.isFinite(planExpiresAtMs))) return undefined
  return {
    total,
    expiringSoon,
    ...(nearestExpiryMs === undefined ? {} : { nearestExpiryMs }),
    ...(planExpiresAtMs === undefined ? {} : { planExpiresAtMs }),
  }
}

/** One region's path for measured pool facts. */
export function qoderPoolStorePath(region: QoderRegion): string {
  return join(resolveDshHome(), `${POOL_STORE_PREFIX}.${region}.json`)
}

/**
 * Read one region's measured facts.
 *
 * Returns an empty map for a missing, unreadable, malformed, or
 * version-mismatched file: all four mean "nothing measured yet".
 */
export async function readPoolProbes(
  region: QoderRegion,
): Promise<Record<string, QoderPoolProbe>> {
  return (await readPoolDocument(region)).probes
}

/** 落盘文档的完整读法（probes + 签到批次 + 窗口时刻）。 */
export interface QoderPoolDocument {
  probes: Record<string, QoderPoolProbe>
  /** 账号 id → 签到批次（issue #31）；缺席 = 这一版还没落过盘。 */
  credits: Record<string, QoderStoredCheckinBatch[]>
  /** 账号 id → 当日窗口结束时刻（issue #32 第三条）；缺席 = 从没拿到过。 */
  windows: Record<string, number>
  /** 上一次供排名使用的纯数值积分快照；缺席 = 还没落过盘。 */
  creditSnapshot?: QoderPoolCreditSnapshot
  /** 积分消耗估算账本；只含数值、时间戳、不透明账号 id 与枚举。 */
  creditLedger?: QoderCreditLedger
  /** 按对话统计的积分分摊账本。 */
  conversationCredit?: QoderConversationCreditStore
  /** 严格写读取保留的未知顶层字段；仅供写路径原样带回，不参与业务读取。 */
  unknownFields?: Record<string, unknown>
}

/**
 * 读出整个文档；任何一项坏了只丢那一项，不连坐。
 *
 * 分成三项而不是一个联合类型：三者来自三个不同的上游事实（探针、签到数额、
 * 签到窗口），缺任何一项都**不影响**另外两项可用。旧文件没有 `credits` /
 * `windows` 两个键，读出来是空表 —— 这正是「这一版还没量过」的自然表达。
 */
export async function readPoolDocument(region: QoderRegion): Promise<QoderPoolDocument> {
  const empty: QoderPoolDocument = { probes: {}, credits: {}, windows: {} }
  let raw: string
  try {
    raw = await readFile(qoderPoolStorePath(region), 'utf8')
  } catch {
    return empty
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return empty
  }
  if (typeof parsed !== 'object' || parsed === null) return empty
  const document = parsed as Partial<PoolDocument>
  if (document.version !== STORE_FORMAT_VERSION) return empty
  if (typeof document.probes !== 'object' || document.probes === null) return empty
  const probes: Record<string, QoderPoolProbe> = {}
  for (const [accountId, probe] of Object.entries(document.probes)) {
    if (accountId === '' || !isProbe(probe)) continue
    probes[accountId] = normalizeProbe(probe)
  }
  const credits: Record<string, QoderStoredCheckinBatch[]> = {}
  if (typeof document.credits === 'object' && document.credits !== null) {
    for (const [accountId, batches] of Object.entries(document.credits)) {
      if (accountId === '' || !Array.isArray(batches)) continue
      const kept = batches.map(knownBatch).filter((b): b is QoderStoredCheckinBatch => b !== undefined)
      if (kept.length > 0) credits[accountId] = kept
    }
  }
  const windows: Record<string, number> = {}
  if (typeof document.windows === 'object' && document.windows !== null) {
    for (const [accountId, atMs] of Object.entries(document.windows)) {
      if (accountId === '' || typeof atMs !== 'number' || !Number.isFinite(atMs) || atMs <= 0) continue
      windows[accountId] = atMs
    }
  }
  let creditSnapshot: QoderPoolCreditSnapshot | undefined
  if (isPlainRecord(document.creditSnapshot)
    && typeof document.creditSnapshot.atMs === 'number'
    && Number.isFinite(document.creditSnapshot.atMs)
    && document.creditSnapshot.atMs > 0
    && isPlainRecord(document.creditSnapshot.readings)) {
    const readings: Record<string, QoderPoolCredits> = {}
    for (const [accountId, reading] of Object.entries(document.creditSnapshot.readings)) {
      if (accountId === '') continue
      const known = knownPoolCredits(reading)
      if (known !== undefined) readings[accountId] = known
    }
    if (Object.keys(readings).length > 0) creditSnapshot = { atMs: document.creditSnapshot.atMs, readings }
  }
  // Lenient read: a ledger that fails validation is dropped alone and never
  // takes the credit snapshot or probes down with it.
  const creditLedger = normalizeCreditLedger(document.creditLedger)
  const conversationCredit = normalizeConversationCreditStore(document.conversationCredit)
  return {
    probes,
    credits,
    windows,
    ...(creditSnapshot === undefined ? {} : { creditSnapshot }),
    ...(creditLedger === undefined ? {} : { creditLedger }),
    ...(conversationCredit === undefined ? {} : { conversationCredit }),
  }
}

/** Keep only the fields of a probe this build understands (lenient read view). */
function normalizeProbe(probe: QoderPoolProbe): QoderPoolProbe {
  return {
    outcome: probe.outcome,
    atMs: probe.atMs,
    ...knownProbeSource(probe.source) === undefined ? {} : { source: knownProbeSource(probe.source)! },
    ...probe.retryAtMs === undefined ? {} : { retryAtMs: probe.retryAtMs },
    ...knownRetrySource(probe.retrySource) === undefined ? {} : { retrySource: knownRetrySource(probe.retrySource)! },
    // 排队信息（issue #26）：形状不对就整个丢掉，不猜。
    ...knownQueue(probe.queue) === undefined ? {} : { queue: knownQueue(probe.queue)! },
    ...probe.message === undefined ? {} : { message: probe.message },
    ...probe.modelId === undefined || probe.modelId === '' ? {} : { modelId: probe.modelId },
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function ioErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as Record<string, unknown>)['code']
  return typeof code === 'string' && code !== '' ? code : undefined
}

function poolWriteRefused(path: string, reason: string): Error {
  return new Error(`refusing to rewrite the Qoder pool store: ${path} ${reason}; the existing file was left untouched`)
}

/**
 * 写路径专用的严格校验：只允许「文件不存在」被当作空文档。
 *
 * 宽松读（{@link readPoolDocument}）是给展示/排名用的——坏一条丢一条，总比
 * 没有读数好。写路径却要拿读到的结果整体覆盖文件：若沿用宽松读，损坏 JSON、
 * version 不符或坏条目都会变成「空/被过滤后的旧值」，下一次写 probe 或签到
 * 就把其他账号的探测记录与积分到期凭据一起抹掉。所以这里**任何**会被宽松读
 * 丢弃/改写的结构都拒绝写入，让原文件保持逐字节不变。
 */
async function readPoolDocumentForWrite(region: QoderRegion): Promise<QoderPoolDocument> {
  const path = qoderPoolStorePath(region)
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if (ioErrorCode(error) === 'ENOENT') return { probes: {}, credits: {}, windows: {} }
    throw poolWriteRefused(path, `cannot be read (${ioErrorCode(error) ?? 'unknown error'})`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw poolWriteRefused(path, 'is not valid JSON')
  }
  if (!isPlainRecord(parsed)) throw poolWriteRefused(path, 'is not a JSON object')
  if (parsed['version'] !== STORE_FORMAT_VERSION) {
    throw poolWriteRefused(path, `has unusable format version (expected ${STORE_FORMAT_VERSION})`)
  }
  const knownRootKeys = new Set(['version', 'probes', 'credits', 'windows', 'creditSnapshot', 'creditLedger', 'conversationCredit'])
  const unknownFields = Object.fromEntries(Object.entries(parsed).filter(([key]) => !knownRootKeys.has(key)))
  const rawProbes = parsed['probes']
  if (!isPlainRecord(rawProbes)) throw poolWriteRefused(path, 'has unusable probes')
  const probes: Record<string, QoderPoolProbe> = {}
  for (const [accountId, probe] of Object.entries(rawProbes)) {
    if (accountId === '' || !isStrictStoredProbe(probe)) {
      throw poolWriteRefused(path, 'has an unusable probe entry')
    }
    // Keep the raw validated entry: an unknown future optional field/label must
    // survive a rewrite rather than being normalized away.
    probes[accountId] = probe
  }
  const rawCredits = parsed['credits']
  const credits: Record<string, QoderStoredCheckinBatch[]> = {}
  if (rawCredits !== undefined) {
    if (!isPlainRecord(rawCredits)) throw poolWriteRefused(path, 'has unusable credits')
    for (const [accountId, batches] of Object.entries(rawCredits)) {
      if (accountId === '' || !Array.isArray(batches)) throw poolWriteRefused(path, 'has unusable credits')
      const kept: QoderStoredCheckinBatch[] = []
      for (const batch of batches) {
        const known = knownBatch(batch)
        if (known === undefined) throw poolWriteRefused(path, 'has an unusable credit batch')
        const amount = (batch as Record<string, unknown>)['amount']
        if (amount !== undefined && known.amount === undefined) {
          throw poolWriteRefused(path, 'has an unusable credit batch amount')
        }
        kept.push(batch as QoderStoredCheckinBatch)
      }
      credits[accountId] = kept
    }
  }
  const rawWindows = parsed['windows']
  const windows: Record<string, number> = {}
  if (rawWindows !== undefined) {
    if (!isPlainRecord(rawWindows)) throw poolWriteRefused(path, 'has unusable windows')
    for (const [accountId, atMs] of Object.entries(rawWindows)) {
      if (accountId === '' || typeof atMs !== 'number' || !Number.isFinite(atMs) || atMs <= 0) {
        throw poolWriteRefused(path, 'has an unusable window entry')
      }
      windows[accountId] = atMs
    }
  }
  let creditSnapshot: QoderPoolCreditSnapshot | undefined
  const rawSnapshot = parsed['creditSnapshot']
  if (rawSnapshot !== undefined) {
    if (!isPlainRecord(rawSnapshot)) throw poolWriteRefused(path, 'has unusable creditSnapshot')
    if (typeof rawSnapshot['atMs'] !== 'number' || !Number.isFinite(rawSnapshot['atMs']) || rawSnapshot['atMs'] <= 0) {
      throw poolWriteRefused(path, 'has unusable creditSnapshot')
    }
    if (!isPlainRecord(rawSnapshot['readings'])) throw poolWriteRefused(path, 'has unusable creditSnapshot')
    const readings: Record<string, QoderPoolCredits> = {}
    for (const [accountId, reading] of Object.entries(rawSnapshot['readings'])) {
      const known = knownPoolCredits(reading)
      if (accountId === '' || known === undefined) throw poolWriteRefused(path, 'has unusable creditSnapshot')
      // Preserve the validated raw object (future optional fields survive a rewrite).
      readings[accountId] = reading as QoderPoolCredits
    }
    creditSnapshot = { atMs: rawSnapshot['atMs'], readings }
  }
  let creditLedger: QoderCreditLedger | undefined
  const rawLedger = parsed['creditLedger']
  if (rawLedger !== undefined) {
    creditLedger = normalizeCreditLedger(rawLedger)
    if (creditLedger === undefined) throw poolWriteRefused(path, 'has unusable creditLedger')
  }
  let conversationCredit: QoderConversationCreditStore | undefined
  const rawConversation = parsed['conversationCredit']
  if (rawConversation !== undefined) {
    conversationCredit = validateConversationCreditStoreForWrite(rawConversation)
    if (conversationCredit === undefined) throw poolWriteRefused(path, 'has unusable conversationCredit')
  }
  return {
    probes,
    credits,
    windows,
    ...(creditSnapshot === undefined ? {} : { creditSnapshot }),
    ...(creditLedger === undefined ? {} : { creditLedger }),
    ...(conversationCredit === undefined ? {} : { conversationCredit }),
    ...(Object.keys(unknownFields).length === 0 ? {} : { unknownFields }),
  }
}

/**
 * Strict probe shape for writes: besides the basic `isProbe` fields, every
 * optional field that the lenient reader would otherwise strip (unknown
 * source/retrySource labels, invalid queue, non-string modelId) must already
 * be valid. That avoids silently normalizing away information while merging.
 */
function isStrictStoredProbe(value: unknown): value is QoderPoolProbe {
  if (!isProbe(value)) return false
  const candidate = value as unknown as Record<string, unknown>
  // Unknown source/retrySource labels are forward-compatible strings; they are
  // kept verbatim (not dropped) because the raw entry is preserved above.
  if (candidate['retrySource'] !== undefined && typeof candidate['retrySource'] !== 'string') return false
  if (candidate['modelId'] !== undefined && typeof candidate['modelId'] !== 'string') return false
  if (candidate['queue'] !== undefined) {
    const queue = candidate['queue']
    if (!isPlainRecord(queue)) return false
    const count = queue['queueCount']
    const type = queue['queueType']
    if (count !== undefined && (typeof count !== 'number' || !Number.isFinite(count) || count < 0)) return false
    if (type !== undefined && (typeof type !== 'string' || type === '')) return false
    if (knownQueue(queue) === undefined) return false
  }
  return true
}

/**
 * 落盘的排队信息，只保留形状对的那些字段（issue #26）。
 *
 * 形状不对就返回 undefined（**丢掉**而不是留半个对象）—— 半个对象读起来会像
 * 「上游说队列里有 0 个人」，那不是上游说过的话。
 */
function knownQueue(value: unknown): QoderPoolProbe['queue'] | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const count = record['queueCount']
  const type = record['queueType']
  const out: NonNullable<QoderPoolProbe['queue']> = {}
  if (typeof count === 'number' && Number.isFinite(count) && count >= 0) out.queueCount = count
  if (typeof type === 'string' && type !== '') out.queueType = type
  return Object.keys(out).length === 0 ? undefined : out
}

/** A stored source string reduced to a source this build understands. */
function knownProbeSource(value: unknown): QoderPoolProbeSource | undefined {
  return value === 'test-batch' || value === 'live-request' ? value : undefined
}

/** 同上，`retryAtMs` 的来源（issue #32）；不认识的丢掉。 */
function knownRetrySource(value: unknown): QoderPoolProbe['retrySource'] | undefined {
  switch (value) {
    case 'retry-after':
    case 'upstream-message':
    case 'quota-refresh':
    case 'upstream-reported':
    case 'unknown-cooldown':
      return value
    default:
      return undefined
  }
}

/**
 * Merge measurements into one region's store and write it atomically.
 *
 * A MERGE rather than a replace, because batches measure one account at a time
 * and a partial failure must not erase what earlier runs learned. Never
 * throws: a failed write loses only the newest measurements.
 */
export async function writePoolProbes(
  region: QoderRegion,
  updates: Readonly<Record<string, QoderPoolProbe>>,
): Promise<void> {
  await writePoolDocument(region, { probes: updates })
}

/**
 * 合并写整个文档：三个键各自 merge，只写调用方给了的那一项。
 *
 * 为什么不复用 `writePoolProbes` 再读改写：那会把「读」放在锁外，两个不同的
 * 写入者（探针与签到）交错时后写的会吞掉先写的。这里在**同一次** `withFileLock`
 * 里读、合并、写。
 */
export async function writePoolDocument(
  region: QoderRegion,
  updates: {
    probes?: Readonly<Record<string, QoderPoolProbe>>
    credits?: Readonly<Record<string, readonly QoderStoredCheckinBatch[]>>
    windows?: Readonly<Record<string, number>>
    creditSnapshot?: QoderPoolCreditSnapshot | undefined
    creditLedger?: QoderCreditLedger | undefined
    conversationCredit?: QoderConversationCreditStore | undefined
  },
): Promise<void> {
  const probes = updates.probes ?? {}
  const credits = updates.credits ?? {}
  const windows = updates.windows ?? {}
  const creditSnapshot = updates.creditSnapshot
  const creditLedger = updates.creditLedger
  const conversationCredit = updates.conversationCredit
  if (Object.keys(probes).length === 0
    && Object.keys(credits).length === 0
    && Object.keys(windows).length === 0
    && creditSnapshot === undefined
    && creditLedger === undefined
    && conversationCredit === undefined) return
  const path = qoderPoolStorePath(region)
  try {
    // `withFileLock` creates `<path>.lock` with `wx` and requires the parent
    // directory to exist; `writeFileAtomic` would create it, but only after
    // the lock is already held. Create it first on the write path only.
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await withFileLock(path, async () => {
      // Strict read: a corrupt/version-mismatched/bad-entry store must not be
      // rewritten from a lenient (empty or filtered) view; the refusal is
      // caught below and leaves the existing file byte-for-byte untouched.
      const existing = await readPoolDocumentForWrite(region)
      // 只读数组在合并处展开成可变副本（`widen`）：写进文档的形状必须是普通
      // 数组，否则下一次读回来时 `Array.isArray` 之外的类型假设会不成立。
      const mergedCredits: Record<string, QoderStoredCheckinBatch[]> = { ...existing.credits }
      for (const [accountId, batches] of Object.entries(credits)) {
        mergedCredits[accountId] = [...batches]
      }
      const document: PoolDocument = {
        ...(existing.unknownFields ?? {}),
        version: STORE_FORMAT_VERSION,
        probes: { ...existing.probes, ...probes },
        credits: mergedCredits,
        windows: { ...existing.windows, ...windows },
        ...(creditSnapshot ?? existing.creditSnapshot) === undefined
          ? {}
          : { creditSnapshot: creditSnapshot ?? existing.creditSnapshot },
        ...(creditLedger ?? existing.creditLedger) === undefined
          ? {}
          : { creditLedger: creditLedger ?? existing.creditLedger },
        ...(conversationCredit ?? existing.conversationCredit) === undefined
          ? {}
          : { conversationCredit: conversationCredit ?? existing.conversationCredit },
      }
      await writeFileAtomic(path, `${JSON.stringify(document, null, 2)}\n`, {
        mode: 0o600,
        dirMode: 0o700,
      })
    })
  } catch {
    // Deliberately swallowed; see the function note.
  }
}
