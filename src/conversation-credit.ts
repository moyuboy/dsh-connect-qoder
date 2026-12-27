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
 * 2. **归属权重**：落在窗口内完成的模型请求，按
 *    `(非缓存输入 + 输出 + 0.1 × 缓存命中输入) × 模型参考倍率` 算相对权重；
 *    每个请求归属积分 = `真实扣减 × (该请求权重 / 窗口总权重)`。
 *
 * 每个成功余额读数都会关闭上一窗口：没有扣减的免费调用记 0 分并保留次数/token；
 * 到期、长缺口、余额上升或倍率未知时，调用记 `unmeasured`（未计量），不冒充免费，
 * 也不留给不相关的未来窗口。只有还没等到下一次成功读数的请求留在 `buckets`（待结算）。
 *
 * 隐私：落盘只存不透明的 id、sessionId、accountId、模型 key 与数值，不存 PAT、
 * 账号名或对话正文；会话标题只在生成面板 DTO 时由宿主只读附加。
 *
 * @module dsh-connect-qoder/conversation-credit
 */

import { localDayStartMs, type QoderCreditLedger } from './credit-ledger.ts'

const DAY_MS = 86_400_000
/** 单次配对窗口最长 1 小时（更长的间隔无法判断哪些请求对应这段扣费）。 */
export const MAX_PAIR_GAP_MS = 60 * 60_000
/** 缓存命中 token 在分摊权重上按 1/10 折算（只影响相对比例，不产生金额）。 */
const CACHE_READ_WEIGHT = 0.1
/** 返回给面板的最近调用条数。它只是展示上限，绝不用于计算周期合计。 */
export const MAX_TURNS_DETAIL = 50
/** v2：稳定请求 id、未计量终态与可合并的聚合身份。 */
export const CONVERSATION_CREDIT_VERSION = 2 as const
const STORE_VERSION = CONVERSATION_CREDIT_VERSION

/** 非 DSH 直连、无会话头的请求归入的展示桶键。 */
export const UNASSIGNED_SESSION_KEY = '__unassigned__'

/** 一次成功完成并已交给调用方的模型请求。 */
export interface QoderConversationRequestEvent {
  /** 每次 HTTP 请求唯一的 id（shim 的 `requestId`），也是去重与 React key。 */
  id: string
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
  /**
   * 生效的模型积分参考倍率（活动折扣后）。`null` 表示该请求找不到可靠倍率：
   * 不默认成 1 倍，对应扣费窗口不向对话分摊。
   */
  priceFactor: number | null
  /** 插件内部探针/模型测试（不参与积分权重分摊）。 */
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
  pending?: true
  /** true 表示窗口已关闭，但余额变化/倍率不足以计量；不是“免费”。 */
  unmeasured?: true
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
  /** 最近调用明细（新→旧，最多 50 条）；不是周期合计的数据源。 */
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
  /** 已关闭但无法计量的调用数（不是待结算，也不是免费）。 */
  unmeasuredTurns: number
  inputTokens: number
  outputTokens: number
  rows: QoderConversationStat[]
}

/** 供自定义日期组合使用的单日汇总；每个本地自然日的总额都来自完整聚合。 */
export interface QoderConversationCreditDaySummary extends QoderConversationCreditSummary {
  dayStartMs: number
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
  unmeasuredTurns: number
  models: Record<string, number>
  /** 完整的已结算事件 id 集（不受最近 50 条展示明细限制），供幂等合并。 */
  eventIds: string[]
  recentTurns: QoderConversationTurnStat[]
}

export interface QoderUnattributedEntry {
  /** 一次真实扣减窗口的唯一 id；合并/重放时按它去重。 */
  id: string
  dayStartMs: number
  spent: number
}

export interface QoderConversationCreditStore {
  version: typeof STORE_VERSION
  startedAtMs?: number
  accounts: Record<string, QoderConversationAccountLedger>
  /** 待与下一次成功余额读数配对的事件。 */
  buckets: QoderConversationDayBucket[]
  /** 已完成配对结算的按日+会话聚合。 */
  aggregates: QoderConversationBucketAggregate[]
  /** 已完成配对但无法归属到请求的扣减。 */
  unattributed: QoderUnattributedEntry[]
}

interface SpendWindow {
  accountId: string
  fromMs: number
  toMs: number
  spent: number
}

type WindowPlan =
  | { kind: 'spend'; accountId: string; fromMs: number; toMs: number; spent: number }
  | { kind: 'zero'; accountId: string; fromMs: number | undefined; toMs: number }
  | { kind: 'unmeasured'; accountId: string; fromMs: number | undefined; toMs: number }

export function emptyConversationCreditStore(): QoderConversationCreditStore {
  return { version: STORE_VERSION, accounts: {}, buckets: [], aggregates: [], unattributed: [] }
}

export function conversationKeyOf(sessionId: string | undefined): string {
  return sessionId !== undefined && sessionId.trim() !== '' ? sessionId.trim() : UNASSIGNED_SESSION_KEY
}

export function requestWeightOf(event: QoderConversationRequestEvent): number {
  if (event.priceFactor === null || !isNonNegativeFinite(event.priceFactor)
    || event.priceFactor === 0 || event.probe === true) return 0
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
function nextLocalDayStartMs(atMs: number): number {
  const d = new Date(atMs)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime()
}
function retentionCutoffMs(atMs: number): number {
  const d = new Date(atMs)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 29).getTime()
}

type RawRecord = Record<string, unknown>

/** 校验一个已落盘事件；v1 没有稳定 id，按位置补一个持久的迁移 id。 */
function cleanEvent(raw: unknown, strict: boolean, version: 1 | 2, fallbackId: string): QoderConversationRequestEvent | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw['id'] === 'string' ? raw['id'] === '' : version === 2 && strict) return undefined
  const id = typeof raw['id'] === 'string' && raw['id'] !== '' ? raw['id'] : version === 1 ? fallbackId : undefined
  if (id === undefined) return undefined
  const atMs = raw['atMs']
  const accountId = raw['accountId']
  const modelKey = raw['modelKey']
  const inputTokens = raw['inputTokens'] as number
  const outputTokens = raw['outputTokens'] as number
  if (!isPositiveFinite(atMs) || typeof accountId !== 'string' || accountId === ''
    || typeof modelKey !== 'string' || modelKey === ''
    || !isNonNegativeFinite(inputTokens) || !isNonNegativeFinite(outputTokens)) return undefined
  if (raw['sessionId'] !== undefined && (typeof raw['sessionId'] !== 'string' || raw['sessionId'] === '')) {
    if (strict) return undefined
  }
  const price = raw['priceFactor']
  const priceOk = version === 1
    ? isNonNegativeFinite(price)
    : price === null || isNonNegativeFinite(price)
  if (!priceOk) return undefined
  const rawCached = raw['cachedTokens']
  let cached: number | undefined
  if (rawCached !== undefined) {
    if (!isNonNegativeFinite(rawCached) || rawCached > inputTokens) {
      if (strict) return undefined
    } else {
      cached = rawCached
    }
  }
  if (raw['probe'] !== undefined && typeof raw['probe'] !== 'boolean') {
    if (strict) return undefined
  }
  const out: RawRecord = {
    ...raw,
    id,
    atMs,
    accountId,
    modelKey,
    inputTokens,
    outputTokens,
    priceFactor: price as number | null,
  }
  if (cached === undefined) delete out['cachedTokens']
  else out['cachedTokens'] = cached
  if (raw['sessionId'] === undefined || typeof raw['sessionId'] !== 'string' || raw['sessionId'] === '') delete out['sessionId']
  if (typeof raw['probe'] === 'boolean') out['probe'] = raw['probe']
  else delete out['probe']
  return out as unknown as QoderConversationRequestEvent
}

/** 校验一条结算/未计量/待结算的调用。 */
function cleanTurn(raw: unknown, strict: boolean): QoderConversationTurnStat | undefined {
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
  let cached: number | undefined
  if (raw['cachedTokens'] !== undefined) {
    if (!isNonNegativeFinite(raw['cachedTokens']) || raw['cachedTokens'] > inputTokens) {
      if (strict) return undefined
    } else cached = raw['cachedTokens']
  }
  for (const k of ['pending', 'unmeasured'] as const) {
    if (raw[k] !== undefined && raw[k] !== true && strict) return undefined
  }
  if (raw['pending'] === true && raw['unmeasured'] === true) return undefined
  const out: RawRecord = {
    ...raw,
    key: raw['key'],
    atMs: raw['atMs'],
    accountId: raw['accountId'],
    modelKey: raw['modelKey'],
    inputTokens,
    outputTokens,
    estimatedCredits,
    weight,
  }
  if (cached === undefined) delete out['cachedTokens']
  else out['cachedTokens'] = cached
  if (raw['pending'] !== true) delete out['pending']
  if (raw['unmeasured'] !== true) delete out['unmeasured']
  return out as unknown as QoderConversationTurnStat
}

function cleanAccountLedger(raw: unknown, strict: boolean): QoderConversationAccountLedger | undefined {
  void strict
  if (!isRecord(raw)) return undefined
  const hasAt = raw['lastBalanceAtMs'] !== undefined
  const hasTotal = raw['lastBalanceTotal'] !== undefined
  if (hasAt !== hasTotal) return undefined
  if (hasAt && (!isPositiveFinite(raw['lastBalanceAtMs']) || !isNonNegativeFinite(raw['lastBalanceTotal']))) return undefined
  for (const k of ['lastExpiringSoon'] as const) {
    if (raw[k] !== undefined && !isNonNegativeFinite(raw[k])) return undefined
  }
  for (const k of ['lastNearestExpiryMs'] as const) {
    if (raw[k] !== undefined && (typeof raw[k] !== 'number' || !Number.isFinite(raw[k]))) return undefined
  }
  if (raw['lastAttemptAtMs'] !== undefined && !isPositiveFinite(raw['lastAttemptAtMs'])) return undefined
  const out: RawRecord = { ...raw }
  for (const k of ['lastBalanceAtMs', 'lastBalanceTotal', 'lastExpiringSoon', 'lastNearestExpiryMs', 'lastAttemptAtMs'] as const) {
    if (raw[k] === undefined) delete out[k]
  }
  return out as unknown as QoderConversationAccountLedger
}

function cleanAggregate(raw: unknown, strict: boolean, fallbackPrefix: string): QoderConversationBucketAggregate | undefined {
  if (!isRecord(raw)) return undefined
  if (!isPositiveFinite(raw['dayStartMs']) || typeof raw['sessionId'] !== 'string' || raw['sessionId'] === ''
    || !isPositiveFinite(raw['firstAtMs']) || !isPositiveFinite(raw['lastAtMs'])) return undefined
  for (const k of ['turns', 'inputTokens', 'outputTokens', 'cachedTokens', 'estimatedCredits'] as const) {
    if (!isNonNegativeFinite(raw[k])) return undefined
  }
  if (raw['unmeasuredTurns'] !== undefined && !isNonNegativeFinite(raw['unmeasuredTurns'])) return undefined
  const rawAccounts = raw['accountIds']
  if (!Array.isArray(rawAccounts)) return undefined
  const accountIds: string[] = []
  for (const value of rawAccounts) {
    if (typeof value === 'string' && value !== '') accountIds.push(value)
    else if (strict) return undefined
  }
  if (accountIds.length === 0) {
    if (strict) return undefined
    accountIds.push('unknown')
  }
  const rawModels = raw['models']
  if (rawModels !== undefined && !isRecord(rawModels)) return undefined
  const models: Record<string, number> = {}
  for (const [key, value] of Object.entries(isRecord(rawModels) ? rawModels : {})) {
    if (key !== '' && isNonNegativeFinite(value)) models[key] = value
    else if (strict) return undefined
  }
  const rawTurns = raw['recentTurns']
  if (rawTurns !== undefined && !Array.isArray(rawTurns)) return undefined
  const recentTurns: QoderConversationTurnStat[] = []
  for (const [index, value] of (Array.isArray(rawTurns) ? rawTurns : []).entries()) {
    const turn = cleanTurn(value, strict)
    if (turn === undefined) {
      if (strict) return undefined
      continue
    }
    recentTurns.push(turn)
  }
  const rawIds = raw['eventIds']
  if (rawIds !== undefined && !(Array.isArray(rawIds) && rawIds.every(value => typeof value === 'string' && value !== ''))) return undefined
  const eventIds = Array.isArray(rawIds)
    ? [...new Set(rawIds as string[])]
    : [...new Set(recentTurns.map(turn => turn.key))]
  if (strict && rawIds !== undefined && new Set(rawIds).size !== rawIds.length) return undefined
  if (strict && (raw['unmeasuredTurns'] === undefined || rawIds === undefined)) return undefined
  const out: RawRecord = {
    ...raw,
    dayStartMs: raw['dayStartMs'],
    sessionId: raw['sessionId'],
    accountIds: [...new Set(accountIds)],
    firstAtMs: raw['firstAtMs'],
    lastAtMs: raw['lastAtMs'],
    turns: raw['turns'],
    inputTokens: raw['inputTokens'],
    outputTokens: raw['outputTokens'],
    cachedTokens: raw['cachedTokens'],
    estimatedCredits: raw['estimatedCredits'],
    unmeasuredTurns: isNonNegativeFinite(raw['unmeasuredTurns']) ? raw['unmeasuredTurns'] : 0,
    models,
    eventIds,
    recentTurns,
  }
  void fallbackPrefix
  return out as unknown as QoderConversationBucketAggregate
}

function parseConversationCreditStore(raw: unknown, forWrite: boolean): QoderConversationCreditStore | undefined {
  if (!isRecord(raw) || !isRecord(raw['accounts']) || !Array.isArray(raw['buckets'])) return undefined
  const version = raw['version']
  if (version !== 1 && version !== 2) return undefined
  const strict = forWrite && version === 2
  if (raw['startedAtMs'] !== undefined && !isPositiveFinite(raw['startedAtMs'])) return undefined

  const accounts: Record<string, QoderConversationAccountLedger> = {}
  for (const [id, value] of Object.entries(raw['accounts'])) {
    if (id === '' || !isRecord(value)) return undefined
    const account = cleanAccountLedger(value, strict)
    if (account === undefined) return undefined
    accounts[id] = account
  }

  const buckets: QoderConversationDayBucket[] = []
  for (const [bucketIndex, rawBucket] of raw['buckets'].entries()) {
    if (!isRecord(rawBucket) || !isPositiveFinite(rawBucket['dayStartMs']) || !Array.isArray(rawBucket['events'])) return undefined
    const events: QoderConversationRequestEvent[] = []
    for (const [eventIndex, item] of rawBucket['events'].entries()) {
      const fallbackId = `legacy-event:${rawBucket['dayStartMs']}:${bucketIndex}:${eventIndex}`
      const event = cleanEvent(item, strict, version, fallbackId)
      if (event === undefined) return undefined
      events.push(event)
    }
    buckets.push({ ...rawBucket, dayStartMs: rawBucket['dayStartMs'], events } as QoderConversationDayBucket)
  }

  const aggregates: QoderConversationBucketAggregate[] = []
  if (raw['aggregates'] !== undefined) {
    if (!Array.isArray(raw['aggregates'])) return undefined
    for (const [index, item] of raw['aggregates'].entries()) {
      const agg = cleanAggregate(item, strict, `aggregate:${index}`)
      if (agg === undefined) return undefined
      aggregates.push(agg)
    }
  }

  const unattributed: QoderUnattributedEntry[] = []
  if (raw['unattributed'] !== undefined) {
    if (!Array.isArray(raw['unattributed'])) return undefined
    for (const [index, item] of raw['unattributed'].entries()) {
      if (!isRecord(item) || !isPositiveFinite(item['dayStartMs']) || !isNonNegativeFinite(item['spent'])) return undefined
      if (version === 1) {
        unattributed.push({ ...item, id: `legacy-unattributed:${item['dayStartMs']}:${index}`, dayStartMs: item['dayStartMs'], spent: item['spent'] } as QoderUnattributedEntry)
      } else if (typeof item['id'] === 'string' && item['id'] !== '') {
        unattributed.push({ ...item, id: item['id'], dayStartMs: item['dayStartMs'], spent: item['spent'] } as QoderUnattributedEntry)
      } else if (strict) return undefined
      else unattributed.push({ ...item, id: `legacy-unattributed:${item['dayStartMs']}:${index}`, dayStartMs: item['dayStartMs'], spent: item['spent'] } as QoderUnattributedEntry)
    }
  }

  const seen = new Set<string>()
  for (const event of buckets.flatMap(bucket => bucket.events)) {
    if (seen.has(event.id)) return undefined
    seen.add(event.id)
  }
  for (const agg of aggregates) {
    for (const id of agg.eventIds) {
      if (seen.has(id)) return undefined
      seen.add(id)
    }
  }
  const out: RawRecord = { ...raw, version: STORE_VERSION, accounts, buckets, aggregates, unattributed }
  if (raw['startedAtMs'] === undefined) delete out['startedAtMs']
  return out as unknown as QoderConversationCreditStore
}

/** 展示用宽松读取：兼容 v1，并把可恢复的旧条目迁到当前版本。 */
export function normalizeConversationCreditStore(raw: unknown): QoderConversationCreditStore | undefined {
  return parseConversationCreditStore(raw, false)
}

/**
 * 严格写前读取：v2 的每个已知值必须原样可用，不 clamp、不 slice、不滤掉条目；
 * 未知字段通过对象展开保留。v1 允许一次显式迁移到 v2。
 */
export function validateConversationCreditStoreForWrite(raw: unknown): QoderConversationCreditStore | undefined {
  return parseConversationCreditStore(raw, true)
}

function mergedAccountLedger(
  a: QoderConversationAccountLedger,
  b: QoderConversationAccountLedger,
): QoderConversationAccountLedger {
  const base = (b.lastBalanceAtMs ?? 0) >= (a.lastBalanceAtMs ?? 0) ? b : a
  const lastAttemptAtMs = Math.max(a.lastAttemptAtMs ?? 0, b.lastAttemptAtMs ?? 0)
  return {
    ...base,
    ...(lastAttemptAtMs === 0 ? {} : { lastAttemptAtMs }),
  }
}

function combinedAggregate(
  left: QoderConversationBucketAggregate,
  right: QoderConversationBucketAggregate,
): QoderConversationBucketAggregate {
  const rightIds = new Set(right.eventIds)
  const overlap = left.eventIds.filter(id => rightIds.has(id)).length
  if (overlap === left.eventIds.length && left.eventIds.length <= right.eventIds.length) return right
  if (overlap === right.eventIds.length && right.eventIds.length <= left.eventIds.length) return left
  if (overlap > 0) throw new Error('cannot merge diverging conversation credit aggregates with a partial id overlap')
  const models = { ...left.models }
  for (const [key, count] of Object.entries(right.models)) models[key] = (models[key] ?? 0) + count
  const recent = [...left.recentTurns, ...right.recentTurns]
    .sort((a, b) => b.atMs - a.atMs || a.key.localeCompare(b.key))
    .slice(0, MAX_TURNS_DETAIL)
  return {
    ...left,
    accountIds: [...new Set([...left.accountIds, ...right.accountIds])],
    firstAtMs: Math.min(left.firstAtMs, right.firstAtMs),
    lastAtMs: Math.max(left.lastAtMs, right.lastAtMs),
    turns: left.turns + right.turns,
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cachedTokens: left.cachedTokens + right.cachedTokens,
    estimatedCredits: left.estimatedCredits + right.estimatedCredits,
    unmeasuredTurns: left.unmeasuredTurns + right.unmeasuredTurns,
    models,
    eventIds: [...left.eventIds, ...right.eventIds],
    recentTurns: recent,
  }
}

/**
 * 合并两个来自同一宿主的快照：待结算事件与已结算聚合都按稳定 id 合并，
 * 互不重叠的增量相加，重复快照幂等；部分重叠的分叉无法无损相加，直接报错，
 * 不再静默取较大值丢掉一边。
 */
export function mergeConversationCreditStores(
  disk: QoderConversationCreditStore,
  memory: QoderConversationCreditStore,
): QoderConversationCreditStore {
  const accounts: Record<string, QoderConversationAccountLedger> = { ...disk.accounts }
  for (const [id, entry] of Object.entries(memory.accounts)) {
    const prior = accounts[id]
    accounts[id] = prior === undefined ? entry : mergedAccountLedger(prior, entry)
  }
  const eventById = new Map<string, QoderConversationRequestEvent>()
  for (const bucket of [...disk.buckets, ...memory.buckets]) {
    for (const event of bucket.events) {
      if (!eventById.has(event.id)) eventById.set(event.id, event)
    }
  }
  const byDay = new Map<number, QoderConversationRequestEvent[]>()
  for (const event of eventById.values()) {
    const day = localDayStartMs(event.atMs)
    const events = byDay.get(day) ?? []
    events.push(event)
    byDay.set(day, events)
  }
  const buckets = [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([dayStartMs, events]) => ({
    dayStartMs,
    events: events.sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id)),
  }))

  const aggMap = new Map<string, QoderConversationBucketAggregate>()
  for (const agg of [...disk.aggregates, ...memory.aggregates]) {
    const key = `${agg.dayStartMs}|${agg.sessionId}`
    const prior = aggMap.get(key)
    aggMap.set(key, prior === undefined ? agg : combinedAggregate(prior, agg))
  }

  const unattributedById = new Map<string, QoderUnattributedEntry>()
  for (const item of [...disk.unattributed, ...memory.unattributed]) {
    const prior = unattributedById.get(item.id)
    if (prior === undefined || item.spent > prior.spent) unattributedById.set(item.id, item)
  }
  const startedAtCandidates = [disk.startedAtMs, memory.startedAtMs].filter((v): v is number => v !== undefined)
  return {
    version: STORE_VERSION,
    ...(startedAtCandidates.length === 0 ? {} : { startedAtMs: Math.min(...startedAtCandidates) }),
    accounts,
    buckets,
    aggregates: [...aggMap.values()].sort((a, b) => a.dayStartMs - b.dayStartMs || a.sessionId.localeCompare(b.sessionId)),
    unattributed: [...unattributedById.values()].sort((a, b) => a.dayStartMs - b.dayStartMs || a.id.localeCompare(b.id)),
  }
}

/**
 * 升级时用已有积分总账的真实余额基线补上对话账本的起点。
 * 只用同一账号且更新的读数，不猜测未知账号或未来读数。
 */
export function seedConversationCreditFromLedger(
  store: QoderConversationCreditStore,
  ledger: QoderCreditLedger | undefined,
): QoderConversationCreditStore {
  if (ledger === undefined) return store
  let changed = false
  const accounts: Record<string, QoderConversationAccountLedger> = { ...store.accounts }
  for (const [accountId, account] of Object.entries(ledger.accounts)) {
    const baseline = account.baseline
    if (accountId === '' || baseline === undefined) continue
    const prior = accounts[accountId]
    if (prior?.lastBalanceAtMs !== undefined && prior.lastBalanceAtMs >= baseline.atMs) continue
    changed = true
    const attempt = Math.max(prior?.lastAttemptAtMs ?? 0, account.lastAttemptAtMs ?? 0, baseline.atMs)
    const nextAccount: QoderConversationAccountLedger = {
      ...prior,
      lastBalanceAtMs: baseline.atMs,
      lastBalanceTotal: baseline.total,
      lastAttemptAtMs: attempt,
    }
    delete nextAccount.lastExpiringSoon
    delete nextAccount.lastNearestExpiryMs
    if (baseline.expiringSoon !== undefined) nextAccount.lastExpiringSoon = baseline.expiringSoon
    if (baseline.nearestExpiryMs !== undefined) nextAccount.lastNearestExpiryMs = baseline.nearestExpiryMs
    accounts[accountId] = nextAccount
  }
  return changed ? { ...store, accounts } : store
}

export type QoderConversationCreditOperation = (
  store: QoderConversationCreditStore,
) => QoderConversationCreditStore

/** 恢复磁盘快照后按原顺序回放启动期间排队的操作；内存里的新样本绝不当作旧基线。 */
export function hydrateConversationCreditStore(
  stored: QoderConversationCreditStore | undefined,
  persistedLedger: QoderCreditLedger | undefined,
  operations: readonly QoderConversationCreditOperation[],
): QoderConversationCreditStore {
  let next = seedConversationCreditFromLedger(stored ?? emptyConversationCreditStore(), persistedLedger)
  for (const operation of operations) next = operation(next)
  return next
}

/** 记录一次完成的模型请求（按稳定 id 幂等，返回新对象）。 */
export function recordConversationRequestEvent(
  store: QoderConversationCreditStore,
  event: QoderConversationRequestEvent,
): QoderConversationCreditStore {
  // 这是宿主传来的当次实测事件，不是写盘读取：上游偶尔报的 cachedTokens 若略高于
  // prompt_tokens，旧实现按 input 封顶后仍记入 token；别因为内部严格校验把整条请求丢掉。
  const clean = cleanEvent(event, false, 2, '')
  if (clean === undefined) return store
  if (store.aggregates.some(agg => agg.eventIds.includes(clean.id))) return store
  if (store.buckets.some(bucket => bucket.events.some(existing => existing.id === clean.id))) return store
  const dayStartMs = localDayStartMs(clean.atMs)
  const buckets = store.buckets.map(bucket => ({ ...bucket, events: [...bucket.events] }))
  let bucket = buckets.find(entry => entry.dayStartMs === dayStartMs)
  if (bucket === undefined) {
    bucket = { dayStartMs, events: [] }
    buckets.push(bucket)
    buckets.sort((a, b) => a.dayStartMs - b.dayStartMs)
  }
  bucket.events.push(clean)
  bucket.events.sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id))
  return { ...store, startedAtMs: store.startedAtMs ?? clean.atMs, buckets }
}

function cloneAggregate(agg: QoderConversationBucketAggregate): QoderConversationBucketAggregate {
  return {
    ...agg,
    accountIds: [...agg.accountIds],
    models: { ...agg.models },
    eventIds: [...agg.eventIds],
    recentTurns: [...agg.recentTurns],
  }
}

function pushTurnToAggregate(agg: QoderConversationBucketAggregate, turn: QoderConversationTurnStat): void {
  if (agg.eventIds.includes(turn.key)) return
  agg.turns += 1
  agg.inputTokens += turn.inputTokens
  agg.outputTokens += turn.outputTokens
  agg.cachedTokens += turn.cachedTokens ?? 0
  agg.estimatedCredits += turn.estimatedCredits
  if (turn.unmeasured === true) agg.unmeasuredTurns += 1
  agg.models[turn.modelKey] = (agg.models[turn.modelKey] ?? 0) + 1
  if (!agg.accountIds.includes(turn.accountId)) agg.accountIds.push(turn.accountId)
  if (turn.atMs < agg.firstAtMs) agg.firstAtMs = turn.atMs
  if (turn.atMs > agg.lastAtMs) agg.lastAtMs = turn.atMs
  agg.eventIds.push(turn.key)
  agg.recentTurns.push(turn)
  agg.recentTurns.sort((a, b) => b.atMs - a.atMs || a.key.localeCompare(b.key))
  if (agg.recentTurns.length > MAX_TURNS_DETAIL) agg.recentTurns.length = MAX_TURNS_DETAIL
}

function addUnattributed(
  entries: QoderUnattributedEntry[],
  window: SpendWindow,
): void {
  if (window.spent <= 0 || entries.some(entry => entry.id === unattributedIdOf(window))) return
  entries.push({
    id: unattributedIdOf(window),
    dayStartMs: localDayStartMs(window.toMs),
    spent: window.spent,
  })
}
function unattributedIdOf(window: SpendWindow): string {
  return `spend:${window.accountId}:${window.fromMs}:${window.toMs}`
}

function turnForEvent(
  event: QoderConversationRequestEvent,
  estimatedCredits: number,
  flags: { pending?: true; unmeasured?: true } = {},
): QoderConversationTurnStat {
  return {
    key: event.id,
    atMs: event.atMs,
    accountId: event.accountId,
    modelKey: event.modelKey,
    inputTokens: event.inputTokens,
    outputTokens: event.outputTokens,
    ...(event.cachedTokens === undefined ? {} : { cachedTokens: event.cachedTokens }),
    estimatedCredits,
    weight: requestWeightOf(event),
    ...(flags.pending === true ? { pending: true } : {}),
    ...(flags.unmeasured === true ? { unmeasured: true } : {}),
  }
}

/**
 * 写入一次余额样本并关闭上一窗口。
 *
 * - 失败读数只更新 `lastAttemptAtMs`，不动余额基线，也不关闭待结算请求；
 * - 重复/乱序读数忽略；
 * - 每个成功且推进基线的读数都会关闭窗口内事件：有真实净扣减且权重可用则分摊；
 *   没有扣减记 0 分并保留次数/token；到期、缺口过长、余额上升、缺少基线或倍率未知
 *   记 `unmeasured`，不冒充免费，也不跨基线等待未来扣减。
 */
export function applyConversationBalanceSample(
  store: QoderConversationCreditStore,
  atMs: number,
  readings: ReadonlyMap<string, { total: number, expiringSoon?: number | undefined, nearestExpiryMs?: number | undefined }>,
  attemptedAccountIds: readonly string[] = [],
): QoderConversationCreditStore {
  const accounts: Record<string, QoderConversationAccountLedger> = {}
  for (const [id, value] of Object.entries(store.accounts)) accounts[id] = { ...value }

  const plans: WindowPlan[] = []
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
      const gapMs = atMs - lastAt
      const expiryDrop = delta < 0 && prior.lastNearestExpiryMs !== undefined
        && prior.lastNearestExpiryMs > lastAt
        && prior.lastNearestExpiryMs <= atMs + 60_000
        && -delta <= (prior.lastExpiringSoon ?? 0) + 1e-9
      if (delta < 0 && !expiryDrop && gapMs <= MAX_PAIR_GAP_MS) {
        plans.push({ kind: 'spend', accountId, fromMs: lastAt, toMs: atMs, spent: -delta })
      } else if (delta === 0) {
        plans.push({ kind: 'zero', accountId, fromMs: lastAt, toMs: atMs })
      } else {
        plans.push({ kind: 'unmeasured', accountId, fromMs: lastAt, toMs: atMs })
      }
    } else {
      plans.push({ kind: 'unmeasured', accountId, fromMs: undefined, toMs: atMs })
    }
    accounts[accountId] = {
      lastBalanceAtMs: atMs,
      lastBalanceTotal: reading.total,
      ...(isNonNegativeFinite(reading.expiringSoon) ? { lastExpiringSoon: reading.expiringSoon } : {}),
      ...(reading.nearestExpiryMs !== undefined && Number.isFinite(reading.nearestExpiryMs)
        ? { lastNearestExpiryMs: reading.nearestExpiryMs }
        : {}),
      lastAttemptAtMs: atMs,
    }
  }

  const cutoff = retentionCutoffMs(atMs)
  let buckets = store.buckets
    .filter(bucket => bucket.dayStartMs >= cutoff)
    .map(bucket => ({ ...bucket, events: [...bucket.events] }))
  const aggMap = new Map<string, QoderConversationBucketAggregate>()
  for (const agg of store.aggregates) {
    if (agg.dayStartMs >= cutoff) aggMap.set(`${agg.dayStartMs}|${agg.sessionId}`, cloneAggregate(agg))
  }
  const unattributed = store.unattributed
    .filter(entry => entry.dayStartMs >= cutoff)
    .map(entry => ({ ...entry }))

  const ensureAggregate = (event: QoderConversationRequestEvent): QoderConversationBucketAggregate => {
    const dayStartMs = localDayStartMs(event.atMs)
    const sessionId = conversationKeyOf(event.sessionId)
    const key = `${dayStartMs}|${sessionId}`
    let agg = aggMap.get(key)
    if (agg === undefined) {
      agg = {
        dayStartMs,
        sessionId,
        accountIds: [],
        firstAtMs: event.atMs,
        lastAtMs: event.atMs,
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        estimatedCredits: 0,
        unmeasuredTurns: 0,
        models: {},
        eventIds: [],
        recentTurns: [],
      }
      aggMap.set(key, agg)
    }
    return agg
  }
  const settle = (
    events: QoderConversationRequestEvent[],
    amounts: readonly number[] | undefined,
    flags?: { unmeasured?: true },
  ): void => {
    events.forEach((event, index) => {
      const amount = amounts?.[index] ?? 0
      pushTurnToAggregate(ensureAggregate(event), turnForEvent(event, amount, flags))
    })
  }

  for (const plan of plans) {
    const picked: QoderConversationRequestEvent[] = []
    for (const bucket of buckets) {
      bucket.events = bucket.events.filter((event) => {
        if (event.accountId !== plan.accountId) return true
        const inWindow = plan.fromMs === undefined
          ? event.atMs < plan.toMs
          : event.atMs >= plan.fromMs && event.atMs < plan.toMs
        if (inWindow) {
          picked.push(event)
          return false
        }
        return true
      })
    }
    if (picked.length === 0) {
      if (plan.kind === 'spend') addUnattributed(unattributed, plan)
      continue
    }
    if (plan.kind !== 'spend') {
      settle(picked, undefined, plan.kind === 'unmeasured' ? { unmeasured: true } : undefined)
      continue
    }
    const unknownMultiplier = picked.some(event => event.priceFactor === null)
    const weights = picked.map(requestWeightOf)
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0)
    if (unknownMultiplier) {
      addUnattributed(unattributed, plan)
      settle(picked, undefined, { unmeasured: true })
    } else if (totalWeight <= 0) {
      // 全是免费/探针且确有扣减（例如外部客户端花了积分）：扣减不摊给对话，
      // 但这些调用的次数与 token 是已知事实，仍作为已结算的 0 分调用保留。
      addUnattributed(unattributed, plan)
      settle(picked, undefined)
    } else {
      settle(picked, weights.map(weight => (plan.spent * weight) / totalWeight))
    }
  }

  buckets = buckets.filter(bucket => bucket.events.length > 0)
  const aggregates = [...aggMap.values()]
    .filter(agg => agg.dayStartMs >= cutoff)
    .sort((a, b) => a.dayStartMs - b.dayStartMs || a.sessionId.localeCompare(b.sessionId))
  return {
    version: STORE_VERSION,
    startedAtMs: store.startedAtMs ?? atMs,
    accounts,
    buckets,
    aggregates,
    unattributed,
  }
}

/**
 * 汇总覆盖到的本地自然日的所有已结算调用与待结算调用。
 * 周期边界按本地日历日取整；每行 `turnsDetail` 最多保留最近 50 条，仅作展示，
 * 所有权威合计来自完整聚合，不再从明细倒推。
 */
export function summarizeConversationCredits(
  store: QoderConversationCreditStore,
  fromMs: number,
  toMs: number,
): QoderConversationCreditSummary {
  const fromDay = localDayStartMs(fromMs)
  const hasRange = toMs > fromMs
  const toDay = hasRange ? nextLocalDayStartMs(toMs - 1) : fromDay
  const inRange = (dayStartMs: number): boolean => hasRange && dayStartMs >= fromDay && dayStartMs < toDay

  type MutableRow = QoderConversationStat & { models: Record<string, number> }
  const bySession = new Map<string, MutableRow>()
  let estimatedCredits = 0
  let turns = 0
  let unmeasuredTurns = 0
  let inputTokens = 0
  let outputTokens = 0

  const addClosedTurn = (t: QoderConversationTurnStat, sessionId: string): void => {
    let row = bySession.get(sessionId)
    if (row === undefined) {
      row = {
        sessionId,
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
      bySession.set(sessionId, row)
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
  }

  for (const agg of store.aggregates) {
    if (!inRange(agg.dayStartMs)) continue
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
        primaryModelKey: Object.keys(agg.models)[0] ?? '',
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
    row.firstAtMs = Math.min(row.firstAtMs, agg.firstAtMs)
    row.lastAtMs = Math.max(row.lastAtMs, agg.lastAtMs)
    for (const id of agg.accountIds) if (!row.accountIds.includes(id)) row.accountIds.push(id)
    for (const [model, count] of Object.entries(agg.models)) row.models[model] = (row.models[model] ?? 0) + count
    for (const turn of agg.recentTurns) {
      row.turnsDetail.push(turn)
      if (turn.atMs < row.firstAtMs) row.firstAtMs = turn.atMs
      if (turn.atMs > row.lastAtMs) row.lastAtMs = turn.atMs
      if (!row.accountIds.includes(turn.accountId)) row.accountIds.push(turn.accountId)
    }
    estimatedCredits += agg.estimatedCredits
    turns += agg.turns
    unmeasuredTurns += agg.unmeasuredTurns
    inputTokens += agg.inputTokens
    outputTokens += agg.outputTokens
  }

  let pendingTurns = 0
  for (const bucket of store.buckets) {
    if (!inRange(bucket.dayStartMs)) continue
    for (const event of bucket.events) {
      addClosedTurn(turnForEvent(event, 0, { pending: true }), conversationKeyOf(event.sessionId))
      pendingTurns += 1
      turns += 1
      inputTokens += event.inputTokens
      outputTokens += event.outputTokens
    }
  }

  const rows: QoderConversationStat[] = [...bySession.values()].map((row) => {
    let primaryModelKey = row.primaryModelKey
    let best = -1
    for (const [modelKey, count] of Object.entries(row.models)) {
      if (count > best) {
        best = count
        primaryModelKey = modelKey
      }
    }
    const turnsDetail = row.turnsDetail
      .sort((a, b) => b.atMs - a.atMs || a.key.localeCompare(b.key))
      .slice(0, MAX_TURNS_DETAIL)
    const { models: _models, ...rest } = row
    void _models
    return { ...rest, primaryModelKey, turnsDetail }
  }).sort((a, b) => b.estimatedCredits - a.estimatedCredits || b.lastAtMs - a.lastAtMs)

  const unattributedSpent = store.unattributed
    .filter(entry => inRange(entry.dayStartMs))
    .reduce((sum, entry) => sum + entry.spent, 0)

  return {
    estimatedCredits,
    unattributedSpent,
    totalMeasuredSpent: estimatedCredits + unattributedSpent,
    conversations: rows.filter(row => row.sessionId !== UNASSIGNED_SESSION_KEY).length,
    turns,
    pendingTurns,
    unmeasuredTurns,
    inputTokens,
    outputTokens,
    rows,
  }
}

/** 按本地自然日分别汇总，供前端自定义日期直接相加完整日聚合（不读截断明细）。 */
export function summarizeConversationCreditDays(
  store: QoderConversationCreditStore,
  fromMs: number,
  toMs: number,
): QoderConversationCreditDaySummary[] {
  const fromDay = localDayStartMs(fromMs)
  const toDay = toMs > fromMs ? nextLocalDayStartMs(toMs - 1) : fromDay
  const days: QoderConversationCreditDaySummary[] = []
  for (let day = fromDay; day < toDay; day = nextLocalDayStartMs(day)) {
    days.push({ dayStartMs: day, ...summarizeConversationCredits(store, day, nextLocalDayStartMs(day)) })
  }
  return days
}
