/**
 * 按「对话（DSH 会话）」与「单次模型调用」统计积分消耗的纯规则模块。
 *
 * ## 口径：真实余额差分摊，不是凭空公式
 *
 * 上游 `/sash/api/v2/me/usage` 只给账户当前余额快照，没有单次扣费流水；官方
 * Credits 文档也明确说明模型选择器上的「参考倍率」只是相对参考值，实际抵扣以
 * 服务消耗为准，失败请求不扣费。因此这里不把「token × 倍率」当成账单数字，而是：
 *
 * 1. **金额真值**：相邻两次同一账号的成功余额快照之差（只计非到期类的减少，
 *    与 `credit-ledger.ts` 的 `spent` 同一口径）。
 * 2. **归属权重**：落在 `[上一次成功读数时刻, 本次成功读数时刻)` 窗口内完成的
 *    模型请求，按 `(非缓存输入 + 输出 + 0.1 × 缓存命中输入) × 模型参考倍率`
 *    算相对权重 `weight`；每个请求归属积分 = `真实扣减 × (该请求 weight / 窗口总 weight)`。
 *    `priceFactor === 0` 或探针请求权重为 0。
 *
 * 性质：
 * - 窗口内 `totalWeight > 0` 时，分摊到各请求的积分之和**严格等于**该窗口的真实扣减；
 * - 窗口内没有权重（比如外部客户端花了积分、或窗口内全是免费请求），这笔真实扣减
 *   记入 `unattributed`（未归属消耗），绝不摊给窗口外的旧对话；
 * - 刚发生、还没等到下一次成功余额读数的请求放在 `buckets`（待结算池）里：面板
 *   统计它们的调用次数与 token 数，积分暂记 0 并标 `pending`，不拿拍脑袋公式冒充扣费；
 * - 读余额失败不推进余额基线，避免把超时当成余额归零；超出 1 小时的长缺口不强行
 *   归因（记为 `unattributed` 也不合适，直接归入覆盖缺口，由余额差总账本呈现）。
 *
 * 隐私：落盘只存不透明的 sessionId、accountId、模型 key 与数值，不存 PAT、账号名
 * 或对话正文；会话标题只在生成面板 DTO 时由宿主只读附加。
 *
 * @module dsh-connect-qoder/conversation-credit
 */

import { localDayStartMs } from './credit-ledger.ts'

const DAY_MS = 86_400_000
const RETENTION_MS = 30 * DAY_MS
const MAX_TRACKED_DAYS = 40
/** 单次配对窗口最长 1 小时（更长的间隔无法判断哪些请求对应这段扣费）。 */
export const MAX_PAIR_GAP_MS = 60 * 60_000
/** 缓存命中 token 在分摊权重上按 1/10 折算（只影响相对比例，不产生金额）。 */
const CACHE_READ_WEIGHT = 0.1
const MAX_TURNS_DETAIL = 50
const MAX_EVENTS_PER_BUCKET = 4000

/** 非 DSH 直连、无会话头的请求归入的展示桶键。 */
export const UNASSIGNED_SESSION_KEY = '__unassigned__'

/** 一次成功完成并已交给上游的模型请求。 */
export interface QoderConversationRequestEvent {
  /** 请求完成时刻（epoch ms）。 */
  atMs: number
  /** DSH 会话 id（来自 session-affinity 请求头）；缺省归到未分组桶。 */
  sessionId?: string | undefined
  /** 实际计费账号 id。 */
  accountId: string
  /** 模型内部 key。 */
  modelKey: string
  inputTokens: number
  outputTokens: number
  cachedTokens?: number | undefined
  /** 生效的模型积分参考倍率（活动折扣后），非负有限数。 */
  priceFactor: number
  /** 插件内部探针/模型测试（不是用户对话轮，不参与积分权重分摊）。 */
  probe?: boolean
}

export interface QoderConversationTurnStat {
  key: string
  atMs: number
  accountId: string
  modelKey: string
  inputTokens: number
  outputTokens: number
  cachedTokens?: number
  estimatedCredits: number
  weight: number
  /** true 表示该请求尚未与下一次余额读数配对，积分还未结算。 */
  pending?: boolean
}

export interface QoderConversationStat {
  sessionId: string
  /** 会话标题（宿主运行时附加，不落盘）。 */
  title?: string
  firstAtMs: number
  lastAtMs: number
  turns: number
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  estimatedCredits: number
  accountIds: string[]
  primaryModelKey: string
  /** 最近调用明细（新→旧，最多 50 条）。 */
  turnsDetail: QoderConversationTurnStat[]
}

export interface QoderConversationCreditSummary {
  /** 已结算的请求分摊积分之和（受真实余额差约束）。 */
  estimatedCredits: number
  /** 区间内有真实余额扣减但无法分摊到任何请求的部分（外部消耗/全免费窗口）。 */
  unattributedSpent: number
  /** 区间内已结算的真实扣减合计：严格等于 estimatedCredits + unattributedSpent。 */
  totalMeasuredSpent: number
  conversations: number
  turns: number
  pendingTurns: number
  inputTokens: number
  outputTokens: number
  rows: QoderConversationStat[]
}

export interface QoderConversationAccountLedger {
  lastBalanceAtMs?: number
  lastBalanceTotal?: number
  lastExpiringSoon?: number
  lastNearestExpiryMs?: number
  lastAttemptAtMs?: number
}

export interface QoderConversationDayBucket {
  dayStartMs: number
  events: QoderConversationRequestEvent[]
}

export interface QoderConversationBucketAggregate {
  dayStartMs: number
  sessionId: string
  accountIds: string[]
  firstAtMs: number
  lastAtMs: number
  turns: number
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  estimatedCredits: number
  models: Record<string, number>
  recentTurns: QoderConversationTurnStat[]
}

export interface QoderUnattributedDay {
  dayStartMs: number
  spent: number
}

export interface QoderConversationCreditStore {
  version: 1
  startedAtMs?: number
  accounts: Record<string, QoderConversationAccountLedger>
  /** 待与下一次成功余额读数配对的事件（主要是今天最新的请求）。 */
  buckets: QoderConversationDayBucket[]
  /** 已完成配对结算的按日+会话聚合。 */
  aggregates: QoderConversationBucketAggregate[]
  /** 已完成配对但无法归属到请求的扣减（按日累计）。 */
  unattributed: QoderUnattributedDay[]
}

interface SpendWindow {
  accountId: string
  fromMs: number
  toMs: number
  spent: number
}

export function emptyConversationCreditStore(): QoderConversationCreditStore {
  return { version: 1, accounts: {}, buckets: [], aggregates: [], unattributed: [] }
}

export function conversationKeyOf(sessionId: string | undefined): string {
  return sessionId !== undefined && sessionId.trim() !== '' ? sessionId.trim() : UNASSIGNED_SESSION_KEY
}

export function requestWeightOf(event: QoderConversationRequestEvent): number {
  if (!isNonNegativeFinite(event.priceFactor) || event.priceFactor === 0 || event.probe === true) return 0
  const input = isNonNegativeFinite(event.inputTokens) ? event.inputTokens : 0
  const output = isNonNegativeFinite(event.outputTokens) ? event.outputTokens : 0
  const cached = isNonNegativeFinite(event.cachedTokens) ? Math.min(input, event.cachedTokens) : 0
  const weightedTokens = Math.max(0, input - cached) + cached * CACHE_READ_WEIGHT + output
  return weightedTokens * event.priceFactor
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}
function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function cleanEvent(raw: unknown): QoderConversationRequestEvent | undefined {
  if (!isRecord(raw)) return undefined
  if (!isPositiveFinite(raw['atMs']) || typeof raw['accountId'] !== 'string' || raw['accountId'] === ''
    || typeof raw['modelKey'] !== 'string' || raw['modelKey'] === '') return undefined
  if (!isNonNegativeFinite(raw['inputTokens']) || !isNonNegativeFinite(raw['outputTokens']) || !isNonNegativeFinite(raw['priceFactor'])) return undefined
  const sessionId = typeof raw['sessionId'] === 'string' && raw['sessionId'] !== '' ? raw['sessionId'] : undefined
  const cachedTokens = isNonNegativeFinite(raw['cachedTokens']) ? Math.min(raw['inputTokens'], raw['cachedTokens']) : undefined
  return {
    atMs: raw['atMs'],
    ...(sessionId === undefined ? {} : { sessionId }),
    accountId: raw['accountId'],
    modelKey: raw['modelKey'],
    inputTokens: raw['inputTokens'],
    outputTokens: raw['outputTokens'],
    ...(cachedTokens === undefined ? {} : { cachedTokens }),
    priceFactor: raw['priceFactor'],
    ...(raw['probe'] === true ? { probe: true } : {}),
  }
}

function eventKeyOf(ev: QoderConversationRequestEvent): string {
  return `${ev.accountId}|${ev.atMs}|${ev.modelKey}|${ev.inputTokens}|${ev.outputTokens}`
}

function cleanTurn(raw: unknown): QoderConversationTurnStat | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw['key'] !== 'string' || raw['key'] === '' || !isPositiveFinite(raw['atMs'])
    || typeof raw['accountId'] !== 'string' || raw['accountId'] === ''
    || typeof raw['modelKey'] !== 'string' || raw['modelKey'] === '') return undefined
  for (const k of ['inputTokens', 'outputTokens', 'estimatedCredits', 'weight'] as const) {
    if (!isNonNegativeFinite(raw[k])) return undefined
  }
  const inputTokens = raw['inputTokens'] as number
  const outputTokens = raw['outputTokens'] as number
  const estimatedCredits = raw['estimatedCredits'] as number
  const weight = raw['weight'] as number
  const cached = isNonNegativeFinite(raw['cachedTokens']) ? raw['cachedTokens'] : undefined
  return {
    key: raw['key'],
    atMs: raw['atMs'],
    accountId: raw['accountId'],
    modelKey: raw['modelKey'],
    inputTokens,
    outputTokens,
    ...(cached === undefined ? {} : { cachedTokens: cached }),
    estimatedCredits,
    weight,
    ...(raw['pending'] === true ? { pending: true } : {}),
  }
}

function cleanAggregate(raw: unknown): QoderConversationBucketAggregate | undefined {
  if (!isRecord(raw)) return undefined
  if (!isPositiveFinite(raw['dayStartMs']) || typeof raw['sessionId'] !== 'string' || raw['sessionId'] === ''
    || !Array.isArray(raw['accountIds']) || !isPositiveFinite(raw['firstAtMs']) || !isPositiveFinite(raw['lastAtMs'])) return undefined
  for (const k of ['turns', 'inputTokens', 'outputTokens', 'cachedTokens', 'estimatedCredits'] as const) {
    if (!isNonNegativeFinite(raw[k])) return undefined
  }
  const accountIds = raw['accountIds'].filter((v): v is string => typeof v === 'string' && v !== '')
  const models: Record<string, number> = {}
  if (isRecord(raw['models'])) {
    for (const [k, v] of Object.entries(raw['models'])) if (k !== '' && isNonNegativeFinite(v)) models[k] = v
  }
  const recentTurns: QoderConversationTurnStat[] = []
  if (Array.isArray(raw['recentTurns'])) {
    for (const t of raw['recentTurns']) {
      const turn = cleanTurn(t)
      if (turn !== undefined) recentTurns.push(turn)
    }
  }
  return {
    dayStartMs: raw['dayStartMs'] as number,
    sessionId: raw['sessionId'],
    accountIds: accountIds.length > 0 ? [...new Set(accountIds)] : ['unknown'],
    firstAtMs: raw['firstAtMs'] as number,
    lastAtMs: raw['lastAtMs'] as number,
    turns: raw['turns'] as number,
    inputTokens: raw['inputTokens'] as number,
    outputTokens: raw['outputTokens'] as number,
    cachedTokens: raw['cachedTokens'] as number,
    estimatedCredits: raw['estimatedCredits'] as number,
    models,
    recentTurns: recentTurns.slice(-MAX_TURNS_DETAIL),
  }
}

/** 校验并归一化落盘存储；非法时返回 undefined（调用方按无此数据降级，不阻断读）。 */
export function normalizeConversationCreditStore(raw: unknown): QoderConversationCreditStore | undefined {
  if (!isRecord(raw) || raw['version'] !== 1 || !isRecord(raw['accounts']) || !Array.isArray(raw['buckets'])) return undefined
  if (raw['startedAtMs'] !== undefined && !isPositiveFinite(raw['startedAtMs'])) return undefined

  const accounts: Record<string, QoderConversationAccountLedger> = {}
  for (const [id, value] of Object.entries(raw['accounts'])) {
    if (id === '' || !isRecord(value)) return undefined
    const entry: QoderConversationAccountLedger = {}
    if (value['lastBalanceAtMs'] !== undefined) {
      if (!isPositiveFinite(value['lastBalanceAtMs']) || typeof value['lastBalanceTotal'] !== 'number'
        || !Number.isFinite(value['lastBalanceTotal'])) return undefined
      entry.lastBalanceAtMs = value['lastBalanceAtMs']
      entry.lastBalanceTotal = value['lastBalanceTotal']
    }
    if (value['lastExpiringSoon'] !== undefined) {
      if (!isNonNegativeFinite(value['lastExpiringSoon'])) return undefined
      entry.lastExpiringSoon = value['lastExpiringSoon']
    }
    if (value['lastNearestExpiryMs'] !== undefined) {
      if (typeof value['lastNearestExpiryMs'] !== 'number' || !Number.isFinite(value['lastNearestExpiryMs'])) return undefined
      entry.lastNearestExpiryMs = value['lastNearestExpiryMs']
    }
    if (value['lastAttemptAtMs'] !== undefined) {
      if (!isPositiveFinite(value['lastAttemptAtMs'])) return undefined
      entry.lastAttemptAtMs = value['lastAttemptAtMs']
    }
    accounts[id] = entry
  }

  const buckets: QoderConversationDayBucket[] = []
  for (const rawBucket of raw['buckets']) {
    if (!isRecord(rawBucket) || !isPositiveFinite(rawBucket['dayStartMs']) || !Array.isArray(rawBucket['events'])) return undefined
    const events: QoderConversationRequestEvent[] = []
    for (const item of rawBucket['events']) {
      const ev = cleanEvent(item)
      if (ev === undefined) return undefined
      events.push(ev)
    }
    buckets.push({ dayStartMs: rawBucket['dayStartMs'], events: events.slice(-MAX_EVENTS_PER_BUCKET) })
  }

  const aggregates: QoderConversationBucketAggregate[] = []
  if (raw['aggregates'] !== undefined) {
    if (!Array.isArray(raw['aggregates'])) return undefined
    for (const item of raw['aggregates']) {
      const agg = cleanAggregate(item)
      if (agg === undefined) return undefined
      aggregates.push(agg)
    }
  }

  const unattributed: QoderUnattributedDay[] = []
  if (raw['unattributed'] !== undefined) {
    if (!Array.isArray(raw['unattributed'])) return undefined
    for (const item of raw['unattributed']) {
      if (!isRecord(item) || !isPositiveFinite(item['dayStartMs']) || !isNonNegativeFinite(item['spent'])) return undefined
      unattributed.push({ dayStartMs: item['dayStartMs'], spent: item['spent'] })
    }
  }

  return {
    version: 1,
    ...(raw['startedAtMs'] === undefined ? {} : { startedAtMs: raw['startedAtMs'] }),
    accounts,
    buckets: buckets.slice(-MAX_TRACKED_DAYS),
    aggregates: aggregates.slice(-MAX_TRACKED_DAYS * 30),
    unattributed: unattributed.slice(-MAX_TRACKED_DAYS),
  }
}

/** 合并磁盘副本与内存副本：余额基线取较新者，待配对事件按时间戳合并去重，已结算聚合取并集较大值。 */
export function mergeConversationCreditStores(
  disk: QoderConversationCreditStore,
  memory: QoderConversationCreditStore,
): QoderConversationCreditStore {
  const accounts: Record<string, QoderConversationAccountLedger> = { ...disk.accounts }
  for (const [id, mem] of Object.entries(memory.accounts)) {
    const d = accounts[id]
    if (d === undefined) { accounts[id] = mem; continue }
    const memNewer = (mem.lastBalanceAtMs ?? 0) >= (d.lastBalanceAtMs ?? 0)
    const base = memNewer ? mem : d
    accounts[id] = {
      ...base,
      ...(Math.max(d.lastAttemptAtMs ?? 0, mem.lastAttemptAtMs ?? 0) === 0
        ? {}
        : { lastAttemptAtMs: Math.max(d.lastAttemptAtMs ?? 0, mem.lastAttemptAtMs ?? 0) }),
    }
  }

  // 内存里尚未持久化的今日待配对事件必须保留；已写入 aggregates 的事件不会同时留在 buckets。
  const byDay = new Map<number, Map<string, QoderConversationRequestEvent>>()
  for (const b of [...disk.buckets, ...memory.buckets]) {
    const map = byDay.get(b.dayStartMs) ?? new Map<string, QoderConversationRequestEvent>()
    for (const ev of b.events) map.set(eventKeyOf(ev), ev)
    byDay.set(b.dayStartMs, map)
  }
  const buckets = [...byDay.entries()]
    .map(([dayStartMs, map]) => ({
      dayStartMs,
      events: [...map.values()].sort((a, b) => a.atMs - b.atMs).slice(-MAX_EVENTS_PER_BUCKET),
    }))
    .sort((a, b) => a.dayStartMs - b.dayStartMs)

  const aggMap = new Map<string, QoderConversationBucketAggregate>()
  for (const a of [...disk.aggregates, ...memory.aggregates]) {
    const key = `${a.dayStartMs}|${a.sessionId}`
    const prior = aggMap.get(key)
    // 同一日的聚合单调递增：保留 turns/estimatedCredits 更大的一份（避免旧快照覆盖新结算）。
    if (prior === undefined || a.estimatedCredits > prior.estimatedCredits || (a.estimatedCredits === prior.estimatedCredits && a.turns > prior.turns)) {
      aggMap.set(key, a)
    }
  }

  const unattMap = new Map<number, number>()
  for (const u of [...disk.unattributed, ...memory.unattributed]) {
    unattMap.set(u.dayStartMs, Math.max(unattMap.get(u.dayStartMs) ?? 0, u.spent))
  }

  const startedAtMs = disk.startedAtMs ?? memory.startedAtMs
  return {
    version: 1,
    ...(startedAtMs === undefined ? {} : { startedAtMs }),
    accounts,
    buckets: buckets.slice(-MAX_TRACKED_DAYS),
    aggregates: [...aggMap.values()].sort((a, b) => a.dayStartMs - b.dayStartMs).slice(-MAX_TRACKED_DAYS * 30),
    unattributed: [...unattMap.entries()]
      .map(([dayStartMs, spent]) => ({ dayStartMs, spent }))
      .sort((a, b) => a.dayStartMs - b.dayStartMs)
      .slice(-MAX_TRACKED_DAYS),
  }
}

/** 记录一次完成的模型请求（幂等去重，返回新对象）。 */
export function recordConversationRequestEvent(
  store: QoderConversationCreditStore,
  event: QoderConversationRequestEvent,
): QoderConversationCreditStore {
  const clean = cleanEvent(event)
  if (clean === undefined) return store
  const dayStartMs = localDayStartMs(clean.atMs)
  const buckets = store.buckets.map(b => ({ dayStartMs: b.dayStartMs, events: [...b.events] }))
  let bucket = buckets.find(b => b.dayStartMs === dayStartMs)
  if (bucket === undefined) {
    bucket = { dayStartMs, events: [] }
    buckets.push(bucket)
    buckets.sort((a, b) => a.dayStartMs - b.dayStartMs)
  }
  const key = eventKeyOf(clean)
  if (bucket.events.some(e => eventKeyOf(e) === key)) return store
  bucket.events.push(clean)
  if (bucket.events.length > MAX_EVENTS_PER_BUCKET) bucket.events = bucket.events.slice(-MAX_EVENTS_PER_BUCKET)
  return {
    ...store,
    startedAtMs: store.startedAtMs ?? clean.atMs,
    buckets,
  }
}

function pushTurnToAggregate(agg: QoderConversationBucketAggregate, turn: QoderConversationTurnStat): void {
  agg.turns += 1
  agg.inputTokens += turn.inputTokens
  agg.outputTokens += turn.outputTokens
  agg.cachedTokens += turn.cachedTokens ?? 0
  agg.estimatedCredits += turn.estimatedCredits
  agg.models[turn.modelKey] = (agg.models[turn.modelKey] ?? 0) + 1
  if (!agg.accountIds.includes(turn.accountId)) agg.accountIds.push(turn.accountId)
  if (turn.atMs < agg.firstAtMs) agg.firstAtMs = turn.atMs
  if (turn.atMs > agg.lastAtMs) agg.lastAtMs = turn.atMs
  agg.recentTurns.push(turn)
  if (agg.recentTurns.length > MAX_TURNS_DETAIL) agg.recentTurns.splice(0, agg.recentTurns.length - MAX_TURNS_DETAIL)
}

function addUnattributed(list: QoderUnattributedDay[], dayStartMs: number, amount: number): QoderUnattributedDay[] {
  if (amount <= 0) return list
  const copy = list.map(item => ({ ...item }))
  const existing = copy.find(item => item.dayStartMs === dayStartMs)
  if (existing !== undefined) existing.spent += amount
  else copy.push({ dayStartMs, spent: amount })
  return copy.sort((a, b) => a.dayStartMs - b.dayStartMs).slice(-MAX_TRACKED_DAYS)
}

/**
 * 写入一次余额样本并按「相邻成功读数窗口」结算请求权重到各对话。
 *
 * - 失败读数只更新 `lastAttemptAtMs`，不动余额基线；
 * - 重复/乱序读数（`atMs <= lastBalanceAtMs`）忽略；
 * - 扣减若伴随已知的「积分到期」且不超过临期金额，不计入对话消耗（到期作废不是对话花的）；
 * - 超过 `MAX_PAIR_GAP_MS` 的采样间隔不做归因（无法判断哪些请求属于这段消耗）。
 */
export function applyConversationBalanceSample(
  store: QoderConversationCreditStore,
  atMs: number,
  readings: ReadonlyMap<string, { total: number, expiringSoon?: number | undefined, nearestExpiryMs?: number | undefined }>,
  attemptedAccountIds: readonly string[] = [],
): QoderConversationCreditStore {
  const accounts: Record<string, QoderConversationAccountLedger> = {}
  for (const [id, v] of Object.entries(store.accounts)) accounts[id] = { ...v }

  const newSpends: SpendWindow[] = []
  const touched = new Set<string>([...attemptedAccountIds, ...readings.keys()])
  for (const accountId of touched) {
    if (accountId === '') continue
    const prior = accounts[accountId] ?? {}
    const reading = readings.get(accountId)
    if (reading === undefined || !isNonNegativeFinite(reading.total)) {
      accounts[accountId] = {
        ...prior,
        ...(atMs > (prior.lastAttemptAtMs ?? 0) ? { lastAttemptAtMs: atMs } : {}),
      }
      continue
    }
    const lastAt = prior.lastBalanceAtMs
    const lastTotal = prior.lastBalanceTotal
    if (lastAt !== undefined && atMs <= lastAt) continue
    if (lastAt !== undefined && lastTotal !== undefined) {
      const delta = reading.total - lastTotal
      const isExpiryDrop = prior.lastNearestExpiryMs !== undefined
        && prior.lastNearestExpiryMs > lastAt
        && prior.lastNearestExpiryMs <= atMs + 60_000
        && -delta <= (prior.lastExpiringSoon ?? 0) + 1e-9
      if (delta < 0 && !isExpiryDrop && atMs - lastAt <= MAX_PAIR_GAP_MS) {
        newSpends.push({ accountId, fromMs: lastAt, toMs: atMs, spent: -delta })
      }
    }
    accounts[accountId] = {
      lastBalanceAtMs: atMs,
      lastBalanceTotal: reading.total,
      ...(isNonNegativeFinite(reading.expiringSoon) ? { lastExpiringSoon: reading.expiringSoon } : {}),
      ...(reading.nearestExpiryMs !== undefined && Number.isFinite(reading.nearestExpiryMs)
        ? { lastNearestExpiryMs: reading.nearestExpiryMs } : {}),
      lastAttemptAtMs: atMs,
    }
  }

  const cutoff = atMs - RETENTION_MS
  const keepBuckets = store.buckets
    .filter(b => b.dayStartMs >= cutoff)
    .map(b => ({ dayStartMs: b.dayStartMs, events: [...b.events] }))
  const aggMap = new Map<string, QoderConversationBucketAggregate>()
  for (const a of store.aggregates) {
    if (a.dayStartMs >= cutoff) {
      aggMap.set(`${a.dayStartMs}|${a.sessionId}`, {
        ...a,
        accountIds: [...a.accountIds],
        models: { ...a.models },
        recentTurns: [...a.recentTurns],
      })
    }
  }
  let unattributed = store.unattributed.filter(u => u.dayStartMs >= cutoff)

  const sortedSpends = newSpends.sort((a, b) => a.fromMs - b.fromMs || a.toMs - b.toMs)
  for (const spend of sortedSpends) {
    const picked: QoderConversationRequestEvent[] = []
    for (const b of keepBuckets) {
      b.events = b.events.filter((ev) => {
        if (ev.accountId === spend.accountId && ev.atMs >= spend.fromMs && ev.atMs < spend.toMs) {
          picked.push(ev)
          return false
        }
        return true
      })
    }
    if (picked.length === 0) {
      unattributed = addUnattributed(unattributed, localDayStartMs(spend.toMs), spend.spent)
      continue
    }

    const weights = picked.map(requestWeightOf)
    const totalWeight = weights.reduce((sum, w) => sum + w, 0)
    if (totalWeight <= 0) {
      // 窗口内全是免费/探针请求，但余额确实减少了（可能外部客户端消耗或折扣外扣费）→ 不强行归因。
      unattributed = addUnattributed(unattributed, localDayStartMs(spend.toMs), spend.spent)
      continue
    }

    picked.forEach((ev, i) => {
      const amount = (spend.spent * weights[i]!) / totalWeight
      const sessionKey = conversationKeyOf(ev.sessionId)
      const dayStartMs = localDayStartMs(ev.atMs)
      const key = `${dayStartMs}|${sessionKey}`
      let agg = aggMap.get(key)
      if (agg === undefined) {
        agg = {
          dayStartMs,
          sessionId: sessionKey,
          accountIds: [],
          firstAtMs: ev.atMs,
          lastAtMs: ev.atMs,
          turns: 0,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          estimatedCredits: 0,
          models: {},
          recentTurns: [],
        }
        aggMap.set(key, agg)
      }
      pushTurnToAggregate(agg, {
        key: `${ev.accountId}|${ev.atMs}|${ev.modelKey}`,
        atMs: ev.atMs,
        accountId: ev.accountId,
        modelKey: ev.modelKey,
        inputTokens: ev.inputTokens,
        outputTokens: ev.outputTokens,
        ...(ev.cachedTokens === undefined ? {} : { cachedTokens: ev.cachedTokens }),
        estimatedCredits: amount,
        weight: weights[i]!,
      })
    })
  }

  const keptAggs = [...aggMap.values()]
    .filter(a => a.dayStartMs >= cutoff)
    .sort((a, b) => a.dayStartMs - b.dayStartMs)

  return {
    version: 1,
    startedAtMs: store.startedAtMs ?? atMs,
    accounts,
    buckets: keepBuckets,
    aggregates: keptAggs,
    unattributed,
  }
}

/**
 * 汇总 `[fromMs, toMs)`（按本地日对齐）的对话消耗。
 *
 * 不变量：`totalMeasuredSpent === estimatedCredits + unattributedSpent`，
 * 且每个 `row.estimatedCredits` 之和（含未分组桶）严格等于 `estimatedCredits`。
 */
export function summarizeConversationCredits(
  store: QoderConversationCreditStore,
  fromMs: number,
  toMs: number,
): QoderConversationCreditSummary {
  const fromDay = localDayStartMs(fromMs)
  // 区间是半开 [fromMs, toMs)：结束时刻落在某天内部时，那一天也必须包含在内。
  const toDay = toMs > fromMs ? localDayStartMs(toMs - 1) + DAY_MS : localDayStartMs(toMs)
  const inRange = (ms: number) => ms >= fromMs && ms < toMs

  type MutableRow = QoderConversationStat & { models: Record<string, number> }
  const bySession = new Map<string, MutableRow>()
  let estimatedCredits = 0
  let turns = 0
  let inputTokens = 0
  let outputTokens = 0

  for (const agg of store.aggregates) {
    if (agg.dayStartMs < fromDay || agg.dayStartMs >= toDay) continue
    // 日界对齐的区间完整覆盖该 agg；若调用方传了非日界值，以 agg 内明细过滤保证不超界。
    const dayFullyInside = agg.dayStartMs >= fromMs && agg.dayStartMs + DAY_MS <= toMs
    if (!dayFullyInside) {
      // 非整天边界：仅按可见的 recentTurns 计入（明细级，避免超界）。
      for (const t of agg.recentTurns) if (inRange(t.atMs)) addTurn(t, agg.sessionId, false)
      continue
    }

    let row = bySession.get(agg.sessionId)
    if (row === undefined) {
      row = {
        sessionId: agg.sessionId,
        firstAtMs: agg.firstAtMs,
        lastAtMs: agg.lastAtMs,
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        estimatedCredits: 0,
        accountIds: [],
        primaryModelKey: agg.models[Object.keys(agg.models)[0] ?? ''] !== undefined
          ? (Object.keys(agg.models)[0] ?? '') : '',
        turnsDetail: [],
        models: {},
      }
      bySession.set(agg.sessionId, row)
    }
    row.turns += agg.turns
    row.inputTokens += agg.inputTokens
    row.outputTokens += agg.outputTokens
    row.cachedTokens += agg.cachedTokens
    row.estimatedCredits += agg.estimatedCredits
    if (agg.lastAtMs < row.firstAtMs) row.firstAtMs = agg.lastAtMs
    if (agg.firstAtMs > row.lastAtMs) row.lastAtMs = agg.firstAtMs
    if (agg.firstAtMs < row.firstAtMs) row.firstAtMs = agg.firstAtMs
    if (agg.lastAtMs > row.lastAtMs) row.lastAtMs = agg.lastAtMs
    for (const id of agg.accountIds) if (!row.accountIds.includes(id)) row.accountIds.push(id)
    for (const [m, count] of Object.entries(agg.models)) row.models[m] = (row.models[m] ?? 0) + count
    for (const t of agg.recentTurns) row.turnsDetail.push(t)

    estimatedCredits += agg.estimatedCredits
    turns += agg.turns
    inputTokens += agg.inputTokens
    outputTokens += agg.outputTokens
  }

  let pendingTurns = 0
  for (const b of store.buckets) {
    if (b.dayStartMs < fromDay || b.dayStartMs >= toDay) continue
    for (const ev of b.events) {
      if (!inRange(ev.atMs)) continue
      addTurn({
        key: `${ev.accountId}|${ev.atMs}|${ev.modelKey}`,
        atMs: ev.atMs,
        accountId: ev.accountId,
        modelKey: ev.modelKey,
        inputTokens: ev.inputTokens,
        outputTokens: ev.outputTokens,
        ...(ev.cachedTokens === undefined ? {} : { cachedTokens: ev.cachedTokens }),
        estimatedCredits: 0,
        weight: requestWeightOf(ev),
        pending: true,
      }, conversationKeyOf(ev.sessionId), true)
      pendingTurns += 1
    }
  }

  function addTurn(t: QoderConversationTurnStat, sessionKey: string, isPending: boolean): void {
    let row = bySession.get(sessionKey)
    if (row === undefined) {
      row = {
        sessionId: sessionKey,
        firstAtMs: t.atMs,
        lastAtMs: t.atMs,
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        estimatedCredits: 0,
        accountIds: [],
        primaryModelKey: t.modelKey,
        turnsDetail: [],
        models: {},
      }
      bySession.set(sessionKey, row)
    }
    row.turns += 1
    row.inputTokens += t.inputTokens
    row.outputTokens += t.outputTokens
    row.cachedTokens += t.cachedTokens ?? 0
    row.estimatedCredits += t.estimatedCredits
    if (!row.accountIds.includes(t.accountId)) row.accountIds.push(t.accountId)
    if (t.atMs < row.firstAtMs) row.firstAtMs = t.atMs
    if (t.atMs > row.lastAtMs) row.lastAtMs = t.atMs
    row.models[t.modelKey] = (row.models[t.modelKey] ?? 0) + 1
    row.turnsDetail.push(t)
    turns += 1
    inputTokens += t.inputTokens
    outputTokens += t.outputTokens
    estimatedCredits += t.estimatedCredits
    void isPending
  }

  const rows: QoderConversationStat[] = [...bySession.values()].map((row) => {
    let primaryModelKey = row.primaryModelKey
    let best = -1
    for (const [modelKey, count] of Object.entries(row.models)) {
      if (count > best) { best = count; primaryModelKey = modelKey }
    }
    const turnsDetail = row.turnsDetail
      .sort((a, b) => b.atMs - a.atMs)
      .slice(0, MAX_TURNS_DETAIL)
    const { models: _models, ...rest } = row
    return { ...rest, primaryModelKey, turnsDetail }
  }).sort((a, b) => b.estimatedCredits - a.estimatedCredits || b.lastAtMs - a.lastAtMs)

  const unattributedSpent = store.unattributed
    .filter(u => u.dayStartMs >= fromDay && u.dayStartMs < toDay)
    .reduce((sum, u) => sum + u.spent, 0)

  return {
    estimatedCredits,
    unattributedSpent,
    totalMeasuredSpent: estimatedCredits + unattributedSpent,
    conversations: rows.filter(r => r.sessionId !== UNASSIGNED_SESSION_KEY).length,
    turns,
    pendingTurns,
    inputTokens,
    outputTokens,
    rows,
  }
}
