/**
 * 积分消耗账本：只根据**成功读到的积分余额差**做采样估算。
 *
 * 上游只给当前 `/sash/api/v2/me/usage` 快照，没有逐请求或历史扣费流水；因此
 * 这里记录的是「相邻两次成功读数之间的余额变化」，不是账单。账本只依赖纯
 * 数值、时间戳与不透明的 accountId，不保存 PAT、账号名或任何上游原文。
 *
 * @module dsh-connect-qoder/credit-ledger
 */

import type { QoderPoolCredits } from './account-pool.ts'

/** 一次采集失败的原因分类；不保存上游原文。 */
export type QoderCreditLedgerError = 'timeout' | 'network' | 'http' | 'parse' | 'unknown'

/** 每个账号上一次成功读到的余额与时刻（差额计算的基线）。 */
export interface QoderCreditLedgerBaseline extends QoderPoolCredits {
  atMs: number
}

export interface QoderCreditLedgerAccount {
  baseline?: QoderCreditLedgerBaseline
  lastAttemptAtMs?: number
  lastSuccessAtMs?: number
  lastError?: QoderCreditLedgerError
}

/**
 * 按**本地日历日**切分的差额桶（`dayStartMs` 为本地零点）。
 *
 * 不保存每次完整样本，也不保存事件流；一个账号一天最多一行，30 天最多
 * 30 × 账号数个桶。字段都是采样估算，不是账单。
 */
export interface QoderCreditLedgerBucket {
  dayStartMs: number
  accountId: string
  spent: number
  granted: number
  expired: number
  unknown: number
  samples: number
  /** 该桶曾有采样与已知的「重测/模型测试」时间窗口重叠；只做提示，不做归因。 */
  probeOverlap?: true
}

export interface QoderCreditLedgerGap {
  fromMs: number
  toMs: number
}

export interface QoderCreditLedger {
  version: 1
  /** 首次成功采样的时刻（历史起点）。 */
  startedAtMs?: number
  lastAttemptAtMs?: number
  lastSuccessAtMs?: number
  lastError?: QoderCreditLedgerError
  accounts: Record<string, QoderCreditLedgerAccount>
  buckets: QoderCreditLedgerBucket[]
  /** 最近几段超过阈值的采样空白；空白内的消耗无法计入。 */
  gaps?: QoderCreditLedgerGap[]
}

/** 每区域可配置的低余额 / 临期提醒设置。 */
export interface QoderCreditAlerts {
  /** 任一账号的已知余额低于此值时提醒；0 = 关闭。 */
  lowBalanceThreshold: number
  /** 是否提醒现有 `expiringSoon` / `nearestExpiryMs` 覆盖到的临期积分。 */
  expiryReminder: boolean
}

export const DEFAULT_CREDIT_ALERTS: QoderCreditAlerts = {
  lowBalanceThreshold: 0,
  expiryReminder: true,
}

export interface QoderCreditUsageTotals {
  spent: number
  granted: number
  expired: number
  unknown: number
  samples: number
}

export interface QoderCreditLedgerSample {
  atMs: number
  /** 本次真的尝试读取的账号（用于区分「这次失败」与「不在样本里」）。 */
  attemptedAccountIds: readonly string[]
  /** 成功读到的账号读数；缺失表示该账号本次失败。 */
  readings: ReadonlyMap<string, QoderPoolCredits>
  /** 本次读取发生/刚结束于已知的测试窗口。 */
  probeOverlap?: boolean
  /** 超过这个间隔不计算差额，记作覆盖缺口。 */
  maxGapMs?: number
}

const DAY_MS = 86_400_000
const RETENTION_MS = 30 * DAY_MS
const DEFAULT_MAX_GAP_MS = 2 * 60 * 60_000
const EXPIRY_TOLERANCE_MS = 60_000
const MAX_GAPS = 20
const ERROR_KINDS: readonly QoderCreditLedgerError[] = ['timeout', 'network', 'http', 'parse', 'unknown']

const EMPTY_TOTALS = (): QoderCreditUsageTotals => ({ spent: 0, granted: 0, expired: 0, unknown: 0, samples: 0 })

export function emptyCreditLedger(): QoderCreditLedger {
  return { version: 1, accounts: {}, buckets: [] }
}

/**
 * Seed baselines from a snapshot persisted before the ledger existed (1.30.x
 * upgrades). No buckets/history are invented: the first post-upgrade sample
 * still has to pass the normal gap check before any delta is counted.
 */
export function creditLedgerFromSnapshot(snapshot: {
  atMs: number
  readings: Record<string, QoderPoolCredits>
}): QoderCreditLedger {
  const accounts: Record<string, QoderCreditLedgerAccount> = {}
  for (const [accountId, reading] of Object.entries(snapshot.readings)) {
    if (accountId === '') continue
    accounts[accountId] = {
      baseline: { atMs: snapshot.atMs, ...reading },
      lastSuccessAtMs: snapshot.atMs,
    }
  }
  return {
    version: 1,
    ...(snapshot.atMs > 0 ? { lastSuccessAtMs: snapshot.atMs } : {}),
    accounts,
    buckets: [],
  }
}

/** 本地日历日的零点（毫秒）。账本桶与 UI 的「今日」用同一本地时区。 */
export function localDayStartMs(atMs: number): number {
  const date = new Date(atMs)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/**
 * 把一次采样并入账本。纯函数：不修改输入。
 *
 * 分类规则刻意保守：
 * - 只把「余额下降且没有已知到期窗口」记为 `spent`；
 * - 到期窗口内的下降记 `expired`（不超过当时 `expiringSoon`）或 `unknown`；
 * - 余额上升记 `granted`，不是负消费；
 * - 间隔超过 `maxGapMs` 不计算差额，记缺口并重建基线；
 * - 失败样本只更新尝试状态，绝不把「缺失」当 0。
 */
export function applyCreditLedgerSample(
  ledger: QoderCreditLedger,
  sample: QoderCreditLedgerSample,
): QoderCreditLedger {
  const atMs = sample.atMs
  const dayStartMs = localDayStartMs(atMs)
  const maxGapMs = sample.maxGapMs ?? DEFAULT_MAX_GAP_MS
  const accounts: Record<string, QoderCreditLedgerAccount> = { ...ledger.accounts }
  const buckets = ledger.buckets.map(bucket => ({ ...bucket }))
  const gaps = [...(ledger.gaps ?? [])]
  const ids = new Set<string>([...sample.attemptedAccountIds, ...sample.readings.keys()])
  let sawSuccess = false
  let sawFailure = false

  const bucketFor = (accountId: string): QoderCreditLedgerBucket => {
    let bucket = buckets.find(entry => entry.dayStartMs === dayStartMs && entry.accountId === accountId)
    if (bucket === undefined) {
      bucket = {
        dayStartMs,
        accountId,
        spent: 0,
        granted: 0,
        expired: 0,
        unknown: 0,
        samples: 0,
      }
      buckets.push(bucket)
    }
    if (sample.probeOverlap === true) bucket.probeOverlap = true
    return bucket
  }

  for (const accountId of ids) {
    if (accountId === '') continue
    const prior = accounts[accountId] ?? {}
    const reading = sample.readings.get(accountId)
    if (reading === undefined) {
      sawFailure = true
      accounts[accountId] = {
        ...prior,
        ...(atMs > (prior.lastAttemptAtMs ?? 0) ? { lastAttemptAtMs: atMs } : {}),
        ...(atMs >= (prior.lastSuccessAtMs ?? 0) ? { lastError: 'unknown' } : {}),
      }
      continue
    }

    sawSuccess = true
    const previous = prior.baseline
    // Duplicate / out-of-order samples must not rewind the baseline or double count.
    if (previous !== undefined && atMs <= previous.atMs) continue

    const next: QoderCreditLedgerAccount = {
      ...prior,
      lastAttemptAtMs: atMs,
      lastSuccessAtMs: atMs,
    }
    delete next.lastError
    const bucket = bucketFor(accountId)
    bucket.samples += 1

    if (previous !== undefined) {
      const gapMs = atMs - previous.atMs
      if (gapMs > maxGapMs) {
        gaps.push({ fromMs: previous.atMs, toMs: atMs })
      } else {
        const delta = reading.total - previous.total
        if (delta > 0) {
          bucket.granted += delta
        } else if (delta < 0) {
          const amount = -delta
          // Only classify as expiry when the previous reading already carried an
          // expiry timestamp inside this sampling interval. Anything bigger than
          // the reported expiring amount is mixed -> unknown, never spent.
          const expiryInWindow = previous.nearestExpiryMs !== undefined
            && previous.nearestExpiryMs > previous.atMs
            && previous.nearestExpiryMs <= atMs + EXPIRY_TOLERANCE_MS
          if (expiryInWindow) {
            if (amount <= (previous.expiringSoon ?? 0) + 1e-9) bucket.expired += amount
            else bucket.unknown += amount
          } else {
            bucket.spent += amount
          }
        }
      }
    }
    next.baseline = {
      atMs,
      total: reading.total,
      expiringSoon: reading.expiringSoon,
      ...(reading.nearestExpiryMs === undefined ? {} : { nearestExpiryMs: reading.nearestExpiryMs }),
      ...(reading.planExpiresAtMs === undefined ? {} : { planExpiresAtMs: reading.planExpiresAtMs }),
    }
    accounts[accountId] = next
  }

  const cutoff = atMs - RETENTION_MS
  const keptBuckets = buckets.filter(bucket => bucket.dayStartMs >= cutoff)
  const keptGaps = gaps.filter(gap => gap.toMs >= cutoff).slice(-MAX_GAPS)
  const lastSuccessAtMs = sawSuccess
    ? Math.max(ledger.lastSuccessAtMs ?? 0, atMs)
    : ledger.lastSuccessAtMs

  return {
    version: 1,
    ...(ledger.startedAtMs === undefined ? { startedAtMs: atMs } : { startedAtMs: ledger.startedAtMs }),
    lastAttemptAtMs: Math.max(ledger.lastAttemptAtMs ?? 0, atMs),
    ...(lastSuccessAtMs === undefined || lastSuccessAtMs === 0 ? {} : { lastSuccessAtMs }),
    ...(sawFailure ? { lastError: 'unknown' as const } : ledger.lastError === undefined ? {} : { lastError: ledger.lastError }),
    accounts,
    buckets: keptBuckets,
    ...(keptGaps.length === 0 ? {} : { gaps: keptGaps }),
  }
}

/** Sum buckets whose local day falls inside `[fromMs, toMs)`. */
export function creditLedgerTotalsInRange(
  ledger: QoderCreditLedger,
  fromMs: number,
  toMs: number,
): { total: QoderCreditUsageTotals, accounts: Record<string, QoderCreditUsageTotals> } {
  const total = EMPTY_TOTALS()
  const accounts: Record<string, QoderCreditUsageTotals> = {}
  for (const bucket of ledger.buckets) {
    if (bucket.dayStartMs < fromMs || bucket.dayStartMs >= toMs) continue
    const row = accounts[bucket.accountId] ?? EMPTY_TOTALS()
    for (const key of ['spent', 'granted', 'expired', 'unknown', 'samples'] as const) {
      row[key] += bucket[key]
      total[key] += bucket[key]
    }
    accounts[bucket.accountId] = row
  }
  return { total, accounts }
}

/**
 * Merge a ledger loaded from disk into samples that arrived before the async
 * startup read finished. Buckets are summed (the in-memory side started from
 * empty and therefore cannot overlap the persisted history); the newer baseline
 * wins per account. Only used for that startup race, never for normal sampling.
 */
export function mergeCreditLedgers(stored: QoderCreditLedger, memory: QoderCreditLedger): QoderCreditLedger {
  const accounts: Record<string, QoderCreditLedgerAccount> = {}
  for (const accountId of new Set([...Object.keys(stored.accounts), ...Object.keys(memory.accounts)])) {
    const a = stored.accounts[accountId]
    const b = memory.accounts[accountId]
    if (a === undefined) {
      if (b !== undefined) accounts[accountId] = { ...b }
      continue
    }
    if (b === undefined) {
      accounts[accountId] = { ...a }
      continue
    }
    const baseline = (b.baseline?.atMs ?? 0) >= (a.baseline?.atMs ?? 0) ? b.baseline : a.baseline
    const lastAttemptAtMs = Math.max(a.lastAttemptAtMs ?? 0, b.lastAttemptAtMs ?? 0)
    const lastSuccessAtMs = Math.max(a.lastSuccessAtMs ?? 0, b.lastSuccessAtMs ?? 0)
    accounts[accountId] = {
      ...(baseline === undefined ? {} : { baseline }),
      ...(lastAttemptAtMs === 0 ? {} : { lastAttemptAtMs }),
      ...(lastSuccessAtMs === 0 ? {} : { lastSuccessAtMs }),
      ...(b.lastAttemptAtMs !== undefined
        ? b.lastError === undefined ? {} : { lastError: b.lastError }
        : a.lastError === undefined ? {} : { lastError: a.lastError }),
    }
  }

  const bucketMap = new Map<string, QoderCreditLedgerBucket>()
  for (const bucket of [...stored.buckets, ...memory.buckets]) {
    const key = `${bucket.dayStartMs}:${bucket.accountId}`
    const prior = bucketMap.get(key)
    if (prior === undefined) {
      bucketMap.set(key, { ...bucket })
      continue
    }
    prior.spent += bucket.spent
    prior.granted += bucket.granted
    prior.expired += bucket.expired
    prior.unknown += bucket.unknown
    prior.samples += bucket.samples
    if (bucket.probeOverlap === true) prior.probeOverlap = true
  }

  const gapMap = new Map<string, QoderCreditLedgerGap>()
  for (const gap of [...(stored.gaps ?? []), ...(memory.gaps ?? [])]) gapMap.set(`${gap.fromMs}:${gap.toMs}`, gap)
  const gaps = [...gapMap.values()].sort((x, y) => x.toMs - y.toMs).slice(-MAX_GAPS)
  const startedAtMs = stored.startedAtMs === undefined
    ? memory.startedAtMs
    : memory.startedAtMs === undefined ? stored.startedAtMs : Math.min(stored.startedAtMs, memory.startedAtMs)
  const lastAttemptAtMs = Math.max(stored.lastAttemptAtMs ?? 0, memory.lastAttemptAtMs ?? 0)
  const lastSuccessAtMs = Math.max(stored.lastSuccessAtMs ?? 0, memory.lastSuccessAtMs ?? 0)
  const memoryHadAttempt = memory.lastAttemptAtMs !== undefined

  return {
    version: 1,
    ...(startedAtMs === undefined ? {} : { startedAtMs }),
    ...(lastAttemptAtMs === 0 ? {} : { lastAttemptAtMs }),
    ...(lastSuccessAtMs === 0 ? {} : { lastSuccessAtMs }),
    ...(memoryHadAttempt
      ? memory.lastError === undefined ? {} : { lastError: memory.lastError }
      : stored.lastError === undefined ? {} : { lastError: stored.lastError }),
    accounts,
    buckets: [...bucketMap.values()],
    ...(gaps.length === 0 ? {} : { gaps }),
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)
const isPositiveNumber = (value: unknown): value is number => isFiniteNumber(value) && value > 0
const isNonNegative = (value: unknown): value is number => isFiniteNumber(value) && value >= 0
const isErrorKind = (value: unknown): value is QoderCreditLedgerError =>
  typeof value === 'string' && ERROR_KINDS.includes(value as QoderCreditLedgerError)

/** Validate an on-disk ledger and keep only known fields. */
export function normalizeCreditLedger(raw: unknown): QoderCreditLedger | undefined {
  if (!isRecord(raw) || raw['version'] !== 1 || !isRecord(raw['accounts']) || !Array.isArray(raw['buckets'])) return undefined
  const startedAtMs = raw['startedAtMs']
  const lastAttemptAtMs = raw['lastAttemptAtMs']
  const lastSuccessAtMs = raw['lastSuccessAtMs']
  const lastError = raw['lastError']
  if (startedAtMs !== undefined && !isPositiveNumber(startedAtMs)) return undefined
  if (lastAttemptAtMs !== undefined && !isPositiveNumber(lastAttemptAtMs)) return undefined
  if (lastSuccessAtMs !== undefined && !isPositiveNumber(lastSuccessAtMs)) return undefined
  if (lastError !== undefined && !isErrorKind(lastError)) return undefined

  const accounts: Record<string, QoderCreditLedgerAccount> = {}
  for (const [accountId, rawAccount] of Object.entries(raw['accounts'])) {
    if (accountId === '' || !isRecord(rawAccount)) return undefined
    const account: QoderCreditLedgerAccount = {}
    const baseline = rawAccount['baseline']
    if (baseline !== undefined) {
      if (!isRecord(baseline) || !isPositiveNumber(baseline['atMs'])
        || typeof baseline['total'] !== 'number' || !Number.isFinite(baseline['total'])
        || !isNonNegative(baseline['expiringSoon'])) return undefined
      if (baseline['nearestExpiryMs'] !== undefined && !isFiniteNumber(baseline['nearestExpiryMs'])) return undefined
      if (baseline['planExpiresAtMs'] !== undefined && !isFiniteNumber(baseline['planExpiresAtMs'])) return undefined
      account.baseline = {
        atMs: baseline['atMs'],
        total: baseline['total'],
        expiringSoon: baseline['expiringSoon'],
        ...(baseline['nearestExpiryMs'] === undefined ? {} : { nearestExpiryMs: baseline['nearestExpiryMs'] }),
        ...(baseline['planExpiresAtMs'] === undefined ? {} : { planExpiresAtMs: baseline['planExpiresAtMs'] }),
      }
    }
    if (rawAccount['lastAttemptAtMs'] !== undefined) {
      if (!isPositiveNumber(rawAccount['lastAttemptAtMs'])) return undefined
      account.lastAttemptAtMs = rawAccount['lastAttemptAtMs']
    }
    if (rawAccount['lastSuccessAtMs'] !== undefined) {
      if (!isPositiveNumber(rawAccount['lastSuccessAtMs'])) return undefined
      account.lastSuccessAtMs = rawAccount['lastSuccessAtMs']
    }
    if (rawAccount['lastError'] !== undefined) {
      if (!isErrorKind(rawAccount['lastError'])) return undefined
      account.lastError = rawAccount['lastError']
    }
    accounts[accountId] = account
  }

  const buckets: QoderCreditLedgerBucket[] = []
  for (const rawBucket of raw['buckets']) {
    if (!isRecord(rawBucket)) return undefined
    const accountId = rawBucket['accountId']
    const dayStartMs = rawBucket['dayStartMs']
    const spent = rawBucket['spent']
    const granted = rawBucket['granted']
    const expired = rawBucket['expired']
    const unknown = rawBucket['unknown']
    const samples = rawBucket['samples']
    const probeOverlap = rawBucket['probeOverlap']
    if (typeof accountId !== 'string' || accountId === '' || !isPositiveNumber(dayStartMs)) return undefined
    if (!isNonNegative(spent) || !isNonNegative(granted) || !isNonNegative(expired)
      || !isNonNegative(unknown) || !isNonNegative(samples)) return undefined
    if (probeOverlap !== undefined && typeof probeOverlap !== 'boolean') return undefined
    buckets.push({
      dayStartMs,
      accountId,
      spent,
      granted,
      expired,
      unknown,
      samples,
      ...(probeOverlap === true ? { probeOverlap: true as const } : {}),
    })
  }

  let gaps: QoderCreditLedgerGap[] | undefined
  if (raw['gaps'] !== undefined) {
    if (!Array.isArray(raw['gaps'])) return undefined
    gaps = []
    for (const gap of raw['gaps']) {
      if (!isRecord(gap)) return undefined
      const fromMs = gap['fromMs']
      const toMs = gap['toMs']
      if (!isPositiveNumber(fromMs) || !isPositiveNumber(toMs) || toMs <= fromMs) return undefined
      gaps.push({ fromMs, toMs })
    }
  }

  return {
    version: 1,
    ...(startedAtMs === undefined ? {} : { startedAtMs }),
    ...(lastAttemptAtMs === undefined ? {} : { lastAttemptAtMs }),
    ...(lastSuccessAtMs === undefined ? {} : { lastSuccessAtMs }),
    ...(lastError === undefined ? {} : { lastError }),
    accounts,
    buckets,
    ...(gaps === undefined ? {} : { gaps }),
  }
}
