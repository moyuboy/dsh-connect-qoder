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
 *    每个请求归属积分 = `真实扣减 × (该请求权重 / 窗口总权重)`。倍率由宿主按
 *    「明确免费固定 0；付费用原始精度基准倍率（活动折扣不舍入）；未知为 null」
 *    给出，这里不默认成 1，也不复用展示层的两位小数舍入。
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

import {
  DEFAULT_MAX_GAP_MS,
  applyCreditLedgerSample,
  classifyCreditBalanceChange,
  emptyCreditLedger,
  localDayStartMs,
  type QoderCreditLedger,
  type QoderCreditLedgerSample,
} from './credit-ledger.ts'

const DAY_MS = 86_400_000
/**
 * 单次配对窗口上限与总账的默认 `maxGapMs` 保持一致；调用方（index）还会传入
 * 当次采样实际使用的动态阈值，确保同一个样本在两本账上不会一边算消费一边算缺口。
 */
export const MAX_PAIR_GAP_MS = DEFAULT_MAX_GAP_MS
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
  /**
   * 适配器为一次对话请求生成的稳定引用；只用于把回复页脚关联回这条事件。
   * 旧数据与外部直连请求没有该字段，不影响按会话统计。
   */
  ref?: string | undefined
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
   * 对话统计权重倍率（不是上游真实扣费）：明确免费（`isFree`）为 0；付费模型取
   * 可信原始基准倍率的原始精度（不采用展示两位小数舍入），活动此刻生效且折扣可信
   * 时乘未舍入的 discountFactor。`null` 表示找不到可靠倍率：绝不默认成 1 倍，
   * 对应扣费窗口记未计量/未归属，不向对话分摊。
   */
  priceFactor: number | null
  /** 插件内部探针/模型测试（不参与积分权重分摊）。 */
  probe?: boolean
}

export interface QoderConversationTurnStat {
  key: string
  /** 请求引用（仅内部查询用，面板 DTO 不暴露）。 */
  ref?: string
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

/** 单次模型请求在余额账本中的当前状态。 */
export type QoderConversationRefState =
  | { state: 'pending', accountId: string }
  | { state: 'settled', credits: number }
  | { state: 'unmeasured' }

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
  /** 主模型：按 `modelCounts` 在整个选中范围内的完整调用计数选最大；同票取遍历顺序首个。 */
  primaryModelKey: string
  /**
   * 选中范围内的完整模型调用次数（含未计量与待结算调用，不受 turnsDetail 的
   * 50 条展示上限影响），按「日升序、同日聚合先于待结算事件」的遍历顺序累积。
   * 客户端自定义周期必须合并这份计数后再选主模型，不能从截断明细推断；旧宿主
   * 可能缺席该字段，客户端需降级。
   */
  modelCounts?: Record<string, number>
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

const ACCOUNT_LEDGER_KEYS = [
  'lastBalanceAtMs',
  'lastBalanceTotal',
  'lastExpiringSoon',
  'lastNearestExpiryMs',
  'lastAttemptAtMs',
] as const

/**
 * 替换账号账本已知字段时保留未知扩展字段。成功读数会清掉旧到期字段，
 * 但未来版本写入的扩展字段必须原样跟随，不能在正常采样中被抹掉。
 */
function withAccountLedgerFields(
  prior: QoderConversationAccountLedger,
  known: QoderConversationAccountLedger,
): QoderConversationAccountLedger {
  const out: RawRecord = { ...(prior as unknown as RawRecord) }
  for (const key of ACCOUNT_LEDGER_KEYS) delete out[key]
  return { ...out, ...known } as unknown as QoderConversationAccountLedger
}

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
  if (raw['ref'] !== undefined && (typeof raw['ref'] !== 'string' || raw['ref'] === '' || raw['ref'].length > 128)) {
    if (strict) return undefined
  }
  const price = raw['priceFactor']
  let normalizedPrice: number | null
  if (price === null || price === undefined) {
    // v2 的新写入恒显式写 null；缺席只来自旧/损坏数据，按未知处理，绝不默认 1。
    if (strict && version === 2) return undefined
    normalizedPrice = null
  } else if (isNonNegativeFinite(price)) {
    normalizedPrice = price
  } else {
    // 负数 / NaN / Infinity 等非法值：宽松读取与实时事件归一为未知 null；
    // 严格写前校验仍拒绝损坏的 v2 存档，不把坏值悄悄洗白后写回。
    if (strict && version === 2) return undefined
    normalizedPrice = null
  }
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
    priceFactor: normalizedPrice,
  }
  if (cached === undefined) delete out['cachedTokens']
  else out['cachedTokens'] = cached
  if (raw['sessionId'] === undefined || typeof raw['sessionId'] !== 'string' || raw['sessionId'] === '') delete out['sessionId']
  if (typeof raw['ref'] === 'string' && raw['ref'] !== '' && raw['ref'].length <= 128) out['ref'] = raw['ref']
  else delete out['ref']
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
  if (typeof raw['ref'] !== 'string' || raw['ref'] === '' || raw['ref'].length > 128) delete out['ref']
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
  // 先用磁盘基线起步（含从总账补基线），再把基线之前的遗留待结算事件收口。
  // 旧版本「只有对话写盘、总账写盘先落地」的崩溃快照会让这些事件永远落在
  // 配对窗口之外；没有余额证据时只能记为 unmeasured，不能伪造消费。
  const seeded = seedConversationCreditFromLedger(stored ?? emptyConversationCreditStore(), persistedLedger)
  let next = settleOrphanedPendingEvents(seeded)
  for (const operation of operations) next = operation(next)
  return next
}

/** 一次余额采样之后两本账的完整状态。 */
export interface QoderCreditState {
  ledger: QoderCreditLedger
  conversation: QoderConversationCreditStore
}

/** 两本账一起推进的原子操作：启动恢复前排队，恢复后按原始顺序应用。 */
export type QoderCreditStateOperation = (state: QoderCreditState) => QoderCreditState

/**
 * 用同一份采样同时推进总账与对话账本。两边共享
 * {@link classifyCreditBalanceChange} 的同一个分类、同一个 `maxGapMs` 与同一套
 * 到期容差，因此不会出现「总账记 unknown/gap、对话却拿去分摊」的漂移。
 */
export function applyCreditStateBalanceSample(
  state: QoderCreditState,
  sample: QoderCreditLedgerSample,
): QoderCreditState {
  return {
    ledger: applyCreditLedgerSample(state.ledger, sample),
    conversation: applyConversationBalanceSample(
      state.conversation,
      sample.atMs,
      sample.readings,
      sample.attemptedAccountIds,
      sample.maxGapMs,
    ),
  }
}

/**
 * 恢复两本账的启动状态：先以**磁盘上的持久化账本**初始化（对话账本同时完成
 * 旧快照遗留事件收口），再按原始到达顺序回放磁盘读完成前排队的操作。
 *
 * 不能用 `mergeCreditLedgers` 合并「空账本上先算出的内存结果」：那样内存基线
 * 已推进到最新读数，磁盘基线到该读数之间的差额（如 100 -> 90 的 10）会永久
 * 丢失。这里内存样本必须对着持久基线重放，才会被正确分类。
 */
export function hydrateCreditState(
  storedLedger: QoderCreditLedger | undefined,
  storedConversation: QoderConversationCreditStore | undefined,
  operations: readonly QoderCreditStateOperation[],
): QoderCreditState {
  let state: QoderCreditState = {
    ledger: storedLedger ?? emptyCreditLedger(),
    conversation: hydrateConversationCreditStore(storedConversation, storedLedger, []),
  }
  for (const operation of operations) state = operation(state)
  return state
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
    ...(event.ref === undefined ? {} : { ref: event.ref }),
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
 * 按适配器引用查询请求状态：待结算事件在 buckets，已结算/未计量事件在
 * aggregates.recentTurns。只扫描本次请求点名的引用；未知引用不出现在结果中，
 * 由调用方区分“记录已过期/不存在”与“仍在账本里”。
 */
export function conversationCreditRefStates(
  store: QoderConversationCreditStore,
  refs: readonly string[],
): Map<string, QoderConversationRefState> {
  const wanted = new Set(refs)
  const out = new Map<string, QoderConversationRefState>()
  if (wanted.size === 0) return out
  for (const bucket of store.buckets) {
    for (const event of bucket.events) {
      if (event.ref === undefined || !wanted.has(event.ref)) continue
      out.set(event.ref, { state: 'pending', accountId: event.accountId })
    }
  }
  for (const agg of store.aggregates) {
    for (const turn of agg.recentTurns) {
      if (turn.ref === undefined || !wanted.has(turn.ref)) continue
      if (turn.unmeasured === true) out.set(turn.ref, { state: 'unmeasured' })
      else out.set(turn.ref, { state: 'settled', credits: turn.estimatedCredits })
    }
  }
  return out
}

/**
 * 某个账号在 `atMs` 之前 `graceMs` 内是否还有待结算请求。
 *
 * 回复页脚按需触发余额采样时，上游若还在异步落账，立刻读到「余额未变」
 * 会把这一轮错误地永久记成 0，并把稍后到达的扣减摊给下一轮。WorkBuddy 面对
 * 同类问题会 await 上游的结算 promise；Qoder 没有这个字段，所以页脚采样对
 * 刚完成请求后的零差额保持克制，交给后续有限重试再确认；正差额仍立即结算。
 */
export function hasRecentPendingConversationEvent(
  store: QoderConversationCreditStore,
  accountId: string,
  atMs: number,
  graceMs: number,
): boolean {
  for (const bucket of store.buckets) {
    for (const event of bucket.events) {
      if (event.accountId !== accountId) continue
      const age = atMs - event.atMs
      if (age >= 0 && age < graceMs) return true
    }
  }
  return false
}

function emptyAggregateForEvent(event: QoderConversationRequestEvent): QoderConversationBucketAggregate {
  return {
    dayStartMs: localDayStartMs(event.atMs),
    sessionId: conversationKeyOf(event.sessionId),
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
}

/**
 * 结算基线之前的孤立待结算事件。
 *
 * 配对窗口总是从账号当前的 `lastBalanceAtMs` 开始；早于它的事件不可能再被
 * 任何未来样本选中。它们要么来自旧版两个账本分开落盘的崩溃快照，要么来自
 * 已经推进过基线的旧版恢复。这里把它们移入已结算聚合并标 `unmeasured`：
 * 次数与 token 保留，积分记 0 且不冒充免费或消费。
 */
function settleOrphanedPendingEvents(store: QoderConversationCreditStore): QoderConversationCreditStore {
  const baselines = new Map<string, number>()
  for (const [accountId, account] of Object.entries(store.accounts)) {
    if (accountId !== '' && account.lastBalanceAtMs !== undefined) baselines.set(accountId, account.lastBalanceAtMs)
  }
  if (baselines.size === 0) return store
  const orphaned: QoderConversationRequestEvent[] = []
  const buckets: QoderConversationDayBucket[] = []
  for (const bucket of store.buckets) {
    const kept: QoderConversationRequestEvent[] = []
    for (const event of bucket.events) {
      const baseline = baselines.get(event.accountId)
      if (baseline !== undefined && event.atMs < baseline) orphaned.push(event)
      else kept.push(event)
    }
    if (kept.length === bucket.events.length) buckets.push(bucket)
    else if (kept.length > 0) buckets.push({ ...bucket, events: kept })
  }
  if (orphaned.length === 0) return store

  const aggMap = new Map<string, QoderConversationBucketAggregate>()
  for (const agg of store.aggregates) aggMap.set(`${agg.dayStartMs}|${agg.sessionId}`, cloneAggregate(agg))
  for (const event of orphaned) {
    const key = `${localDayStartMs(event.atMs)}|${conversationKeyOf(event.sessionId)}`
    let agg = aggMap.get(key)
    if (agg === undefined) {
      agg = emptyAggregateForEvent(event)
      aggMap.set(key, agg)
    }
    pushTurnToAggregate(agg, turnForEvent(event, 0, { unmeasured: true }))
  }
  return {
    ...store,
    buckets,
    aggregates: [...aggMap.values()].sort((a, b) => a.dayStartMs - b.dayStartMs || a.sessionId.localeCompare(b.sessionId)),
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
  maxGapMs: number = DEFAULT_MAX_GAP_MS,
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
      const change = classifyCreditBalanceChange(
        {
          atMs: lastAt,
          total: lastTotal,
          expiringSoon: prior.lastExpiringSoon ?? 0,
          ...(prior.lastNearestExpiryMs === undefined ? {} : { nearestExpiryMs: prior.lastNearestExpiryMs }),
        },
        reading,
        atMs,
        maxGapMs,
      )
      if (change.kind === 'spend') {
        plans.push({ kind: 'spend', accountId, fromMs: lastAt, toMs: atMs, spent: change.amount })
      } else if (change.kind === 'zero') {
        plans.push({ kind: 'zero', accountId, fromMs: lastAt, toMs: atMs })
      } else {
        plans.push({ kind: 'unmeasured', accountId, fromMs: lastAt, toMs: atMs })
      }
    } else {
      plans.push({ kind: 'unmeasured', accountId, fromMs: undefined, toMs: atMs })
    }
    accounts[accountId] = withAccountLedgerFields(prior, {
      lastBalanceAtMs: atMs,
      lastBalanceTotal: reading.total,
      ...(isNonNegativeFinite(reading.expiringSoon) ? { lastExpiringSoon: reading.expiringSoon } : {}),
      ...(reading.nearestExpiryMs !== undefined && Number.isFinite(reading.nearestExpiryMs)
        ? { lastNearestExpiryMs: reading.nearestExpiryMs }
        : {}),
      lastAttemptAtMs: atMs,
    })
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
    const unknownMultiplier = picked.some(event => event.priceFactor === null || !isNonNegativeFinite(event.priceFactor))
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
    ...store,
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
/** 客户端 DTO 只暴露已知字段，磁盘里的未来扩展字段不能随对象透传。 */
function conversationTurnDtoOf(turn: QoderConversationTurnStat): QoderConversationTurnStat {
  return {
    key: turn.key,
    atMs: turn.atMs,
    accountId: turn.accountId,
    modelKey: turn.modelKey,
    inputTokens: turn.inputTokens,
    outputTokens: turn.outputTokens,
    ...(turn.cachedTokens === undefined ? {} : { cachedTokens: turn.cachedTokens }),
    estimatedCredits: turn.estimatedCredits,
    weight: turn.weight,
    ...(turn.pending === true ? { pending: true } : {}),
    ...(turn.unmeasured === true ? { unmeasured: true } : {}),
  }
}

/**
 * 从完整模型调用计数选出主模型：计数最大者胜；同票沿传入对象的键遍历顺序取
 * 首个最大计数。宿主预汇总与客户端自定义周期共用本函数，且两侧的 modelCounts
 * 都按「日升序、同日聚合先于待结算事件」的同一顺序累积，避免跨日合并时因
 * 「单日 turns 最大」或键顺序不同选出不同主模型；无正计数时返回空串。
 */
export function primaryModelKeyOf(modelCounts: Readonly<Record<string, number>>): string {
  let primaryModelKey = ''
  let best = 0
  for (const [modelKey, count] of Object.entries(modelCounts)) {
    if (typeof count === 'number' && Number.isFinite(count) && count > best) {
      best = count
      primaryModelKey = modelKey
    }
  }
  return primaryModelKey
}

/** 只把合法模型键与有限非负计数写进面板 DTO，不把磁盘里的扩展字段带出。 */
function conversationModelCountsDtoOf(models: Readonly<Record<string, number>>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [modelKey, count] of Object.entries(models)) {
    if (modelKey !== '' && isNonNegativeFinite(count)) out[modelKey] = count
  }
  return out
}

/** A local-day aligned query window for {@link summarizeConversationCreditWindows}. */
export interface QoderConversationCreditWindow {
  fromMs: number
  toMs: number
}

/** The complete on-demand conversation report (titles are attached per request). */
export interface QoderConversationCreditReport {
  byPeriod: {
    today: QoderConversationCreditSummary
    '7d': QoderConversationCreditSummary
    '30d': QoderConversationCreditSummary
  }
  days: QoderConversationCreditDaySummary[]
}

interface MutableConversationRow {
  sessionId: string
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
  models: Record<string, number>
  turnsDetail: QoderConversationTurnStat[]
}

interface WindowAccumulator {
  fromDay: number
  toDay: number
  hasRange: boolean
  bySession: Map<string, MutableConversationRow>
  estimatedCredits: number
  turns: number
  pendingTurns: number
  unmeasuredTurns: number
  inputTokens: number
  outputTokens: number
  unattributedSpent: number
}

function createWindowAccumulator(fromMs: number, toMs: number): WindowAccumulator {
  const fromDay = localDayStartMs(fromMs)
  const hasRange = toMs > fromMs
  const toDay = hasRange ? nextLocalDayStartMs(toMs - 1) : fromDay
  return {
    fromDay,
    toDay,
    hasRange,
    bySession: new Map(),
    estimatedCredits: 0,
    turns: 0,
    pendingTurns: 0,
    unmeasuredTurns: 0,
    inputTokens: 0,
    outputTokens: 0,
    unattributedSpent: 0,
  }
}

function windowContainsDay(acc: WindowAccumulator, dayStartMs: number): boolean {
  return acc.hasRange && dayStartMs >= acc.fromDay && dayStartMs < acc.toDay
}

function createWindowRow(
  sessionId: string,
  firstAtMs: number,
  lastAtMs: number,
  primaryModelKey: string,
): MutableConversationRow {
  return {
    sessionId,
    firstAtMs,
    lastAtMs,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    estimatedCredits: 0,
    accountIds: [],
    primaryModelKey,
    models: {},
    turnsDetail: [],
  }
}

function addClosedTurnToWindow(
  acc: WindowAccumulator,
  turn: QoderConversationTurnStat,
  sessionId: string,
): void {
  let row = acc.bySession.get(sessionId)
  if (row === undefined) {
    row = createWindowRow(sessionId, turn.atMs, turn.atMs, turn.modelKey)
    acc.bySession.set(sessionId, row)
  }
  row.turns += 1
  row.inputTokens += turn.inputTokens
  row.outputTokens += turn.outputTokens
  row.cachedTokens += turn.cachedTokens ?? 0
  row.estimatedCredits += turn.estimatedCredits
  if (!row.accountIds.includes(turn.accountId)) row.accountIds.push(turn.accountId)
  if (turn.atMs < row.firstAtMs) row.firstAtMs = turn.atMs
  if (turn.atMs > row.lastAtMs) row.lastAtMs = turn.atMs
  row.models[turn.modelKey] = (row.models[turn.modelKey] ?? 0) + 1
  row.turnsDetail.push(conversationTurnDtoOf(turn))
}

function addAggregateToWindow(acc: WindowAccumulator, agg: QoderConversationBucketAggregate): void {
  let row = acc.bySession.get(agg.sessionId)
  if (row === undefined) {
    row = createWindowRow(
      agg.sessionId,
      agg.firstAtMs,
      agg.lastAtMs,
      Object.keys(agg.models)[0] ?? '',
    )
    acc.bySession.set(agg.sessionId, row)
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
    row.turnsDetail.push(conversationTurnDtoOf(turn))
    if (turn.atMs < row.firstAtMs) row.firstAtMs = turn.atMs
    if (turn.atMs > row.lastAtMs) row.lastAtMs = turn.atMs
    if (!row.accountIds.includes(turn.accountId)) row.accountIds.push(turn.accountId)
  }
  acc.estimatedCredits += agg.estimatedCredits
  acc.turns += agg.turns
  acc.unmeasuredTurns += agg.unmeasuredTurns
  acc.inputTokens += agg.inputTokens
  acc.outputTokens += agg.outputTokens
}

function addPendingBucketToWindow(acc: WindowAccumulator, bucket: QoderConversationDayBucket): void {
  for (const event of bucket.events) {
    addClosedTurnToWindow(acc, turnForEvent(event, 0, { pending: true }), conversationKeyOf(event.sessionId))
    acc.pendingTurns += 1
    acc.turns += 1
    acc.inputTokens += event.inputTokens
    acc.outputTokens += event.outputTokens
  }
}

function finalizeWindow(acc: WindowAccumulator): QoderConversationCreditSummary {
  const rows: QoderConversationStat[] = [...acc.bySession.values()].map((row) => {
    const modelCounts = conversationModelCountsDtoOf(row.models)
    const turnsDetail = row.turnsDetail
      .map(conversationTurnDtoOf)
      .sort((a, b) => b.atMs - a.atMs || a.key.localeCompare(b.key))
      .slice(0, MAX_TURNS_DETAIL)
    return {
      sessionId: row.sessionId,
      ...(row.title === undefined ? {} : { title: row.title }),
      firstAtMs: row.firstAtMs,
      lastAtMs: row.lastAtMs,
      turns: row.turns,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cachedTokens: row.cachedTokens,
      estimatedCredits: row.estimatedCredits,
      accountIds: [...row.accountIds],
      primaryModelKey: primaryModelKeyOf(modelCounts),
      modelCounts,
      turnsDetail,
    }
  }).sort((a, b) => b.estimatedCredits - a.estimatedCredits || b.lastAtMs - a.lastAtMs
    || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0))

  return {
    estimatedCredits: acc.estimatedCredits,
    unattributedSpent: acc.unattributedSpent,
    totalMeasuredSpent: acc.estimatedCredits + acc.unattributedSpent,
    conversations: rows.filter(row => row.sessionId !== UNASSIGNED_SESSION_KEY).length,
    turns: acc.turns,
    pendingTurns: acc.pendingTurns,
    unmeasuredTurns: acc.unmeasuredTurns,
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    rows,
  }
}

/**
 * 一次遍历为多个本地日窗汇总（宿主一次算出 today / 7d / 30d 与 30 个日桶）。
 *
 * 旧实现每个周期/每天各调用一次 summarize，每次都要 filter+sort 整份账本并
 * 重建按会话 Map；33 个窗口就是 33 次全量遍历。这里只读一次
 * `store.aggregates / buckets / unattributed`，排序一次，再按「日升序、同日
 * 聚合先于待结算事件」的统一时间线同时喂给覆盖该日的窗口。每个窗口收到的
 * 元素顺序与旧实现逐字一致，因此合计、主模型 modelCounts 的键插入顺序（同票
 * 取首个）与截断明细都保持一致。
 */
export function summarizeConversationCreditWindows(
  store: QoderConversationCreditStore,
  windows: readonly QoderConversationCreditWindow[],
): QoderConversationCreditSummary[] {
  if (windows.length === 0) return []
  const accumulators = windows.map(window => createWindowAccumulator(window.fromMs, window.toMs))
  const sourceAggregates = store.aggregates
  const sourceBuckets = store.buckets
  const sourceUnattributed = store.unattributed
  const aggregates = [...sourceAggregates]
    .sort((a, b) => a.dayStartMs - b.dayStartMs || a.sessionId.localeCompare(b.sessionId))
  const buckets = [...sourceBuckets].sort((a, b) => a.dayStartMs - b.dayStartMs)

  let aggregateIndex = 0
  let bucketIndex = 0
  while (aggregateIndex < aggregates.length || bucketIndex < buckets.length) {
    const nextAggregateDay = aggregates[aggregateIndex]?.dayStartMs ?? Number.POSITIVE_INFINITY
    const nextBucketDay = buckets[bucketIndex]?.dayStartMs ?? Number.POSITIVE_INFINITY
    const dayStartMs = Math.min(nextAggregateDay, nextBucketDay)
    while (aggregateIndex < aggregates.length && aggregates[aggregateIndex]!.dayStartMs === dayStartMs) {
      const agg = aggregates[aggregateIndex]!
      for (const acc of accumulators) {
        if (windowContainsDay(acc, dayStartMs)) addAggregateToWindow(acc, agg)
      }
      aggregateIndex += 1
    }
    while (bucketIndex < buckets.length && buckets[bucketIndex]!.dayStartMs === dayStartMs) {
      const bucket = buckets[bucketIndex]!
      for (const acc of accumulators) {
        if (windowContainsDay(acc, dayStartMs)) addPendingBucketToWindow(acc, bucket)
      }
      bucketIndex += 1
    }
  }
  for (const entry of sourceUnattributed) {
    for (const acc of accumulators) {
      if (windowContainsDay(acc, entry.dayStartMs)) acc.unattributedSpent += entry.spent
    }
  }
  return accumulators.map(finalizeWindow)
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
  return summarizeConversationCreditWindows(store, [{ fromMs, toMs }])[0]!
}

/** 按本地自然日分别汇总，供前端自定义日期直接相加完整日聚合（不读截断明细）。 */
export function summarizeConversationCreditDays(
  store: QoderConversationCreditStore,
  fromMs: number,
  toMs: number,
): QoderConversationCreditDaySummary[] {
  const fromDay = localDayStartMs(fromMs)
  const toDay = toMs > fromMs ? nextLocalDayStartMs(toMs - 1) : fromDay
  const dayStarts: number[] = []
  const windows: QoderConversationCreditWindow[] = []
  for (let day = fromDay; day < toDay; day = nextLocalDayStartMs(day)) {
    dayStarts.push(day)
    windows.push({ fromMs: day, toMs: nextLocalDayStartMs(day) })
  }
  const summaries = summarizeConversationCreditWindows(store, windows)
  return dayStarts.map((dayStartMs, index) => ({ dayStartMs, ...summaries[index]! }))
}

/**
 * 宿主一次请求所需的完整纯汇总报告：today / 7d / 30d + 最近 30 个本地自然日。
 *
 * 不含标题、不读写磁盘；标题属于易变的展示层，由请求方拿到副本后再附加。
 */
export function buildConversationCreditReport(
  store: QoderConversationCreditStore,
  nowMs: number,
): QoderConversationCreditReport {
  const todayStart = localDayStartMs(nowMs)
  const today = new Date(todayStart)
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime()
  const daysEnd = nextLocalDayStartMs(tomorrow - 1)
  const sevenDayStart = localDayStartMs(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6).getTime())
  const thirtyDayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29).getTime()
  const dayStarts: number[] = []
  for (let day = localDayStartMs(thirtyDayStart); day < daysEnd; day = nextLocalDayStartMs(day)) {
    dayStarts.push(day)
  }
  const windows: QoderConversationCreditWindow[] = [
    { fromMs: todayStart, toMs: tomorrow },
    { fromMs: sevenDayStart, toMs: tomorrow },
    { fromMs: thirtyDayStart, toMs: tomorrow },
    ...dayStarts.map(day => ({ fromMs: day, toMs: nextLocalDayStartMs(day) })),
  ]
  const summaries = summarizeConversationCreditWindows(store, windows)
  return {
    byPeriod: {
      today: summaries[0]!,
      '7d': summaries[1]!,
      '30d': summaries[2]!,
    },
    days: dayStarts.map((dayStartMs, index) => ({ dayStartMs, ...summaries[3 + index]! })),
  }
}

function cloneConversationCreditSummary(
  summary: QoderConversationCreditSummary,
): QoderConversationCreditSummary {
  return {
    ...summary,
    rows: summary.rows.map(row => ({
      ...row,
      accountIds: [...row.accountIds],
      ...(row.modelCounts === undefined ? {} : { modelCounts: { ...row.modelCounts } }),
      turnsDetail: row.turnsDetail.map(turn => ({ ...turn })),
    })),
  }
}

function cloneConversationCreditReport(
  report: QoderConversationCreditReport,
): QoderConversationCreditReport {
  return {
    byPeriod: {
      today: cloneConversationCreditSummary(report.byPeriod.today),
      '7d': cloneConversationCreditSummary(report.byPeriod['7d']),
      '30d': cloneConversationCreditSummary(report.byPeriod['30d']),
    },
    days: report.days.map(day => ({
      dayStartMs: day.dayStartMs,
      ...cloneConversationCreditSummary(day),
    })),
  }
}

function attachConversationTitlesInPlace(
  report: QoderConversationCreditReport,
  titleOf: (sessionId: string) => string | undefined,
): void {
  // 同一次响应里同 sessionId 会出现在多个周期与多个日桶；标题只查一次。
  // Map 存在即代表查过（值可以是 undefined），不会对缺失标题的会话重复查询。
  const titles = new Map<string, string | undefined>()
  const titleFor = (sessionId: string): string | undefined => {
    if (titles.has(sessionId)) return titles.get(sessionId)
    const title = titleOf(sessionId)
    titles.set(sessionId, title)
    return title
  }
  const apply = (summary: QoderConversationCreditSummary): void => {
    for (const row of summary.rows) {
      const title = titleFor(row.sessionId)
      if (title !== undefined) row.title = title
    }
  }
  apply(report.byPeriod.today)
  apply(report.byPeriod['7d'])
  apply(report.byPeriod['30d'])
  for (const day of report.days) apply(day)
}

/**
 * 复制一份纯报告并附加标题；源报告不被修改，标题不写回缓存。
 * 同一次调用内同 sessionId 只调用一次 `titleOf`。
 */
export function withConversationCreditTitles(
  report: QoderConversationCreditReport,
  titleOf: (sessionId: string) => string | undefined,
): QoderConversationCreditReport {
  const copy = cloneConversationCreditReport(report)
  attachConversationTitlesInPlace(copy, titleOf)
  return copy
}

export interface QoderConversationCreditReportRequest {
  /** 区域键：缓存按区域隔离。 */
  region: string
  /** 每次有效账本更新/恢复递增的版本号。 */
  revision: number
  nowMs: number
  store: QoderConversationCreditStore
}

export interface QoderConversationCreditReportCache {
  /** Return a fresh copy of the cached pure report (no titles). */
  report(request: QoderConversationCreditReportRequest): QoderConversationCreditReport
  /** Return a fresh copy with titles attached once per unique sessionId. */
  titledReport(
    request: QoderConversationCreditReportRequest & {
      titleOf: (sessionId: string) => string | undefined
    },
  ): QoderConversationCreditReport
  clear(): void
}

/**
 * 按区域缓存「纯汇总报告」。缓存键 = 账本版本（revision）+ 当前本地日边界；
 * 任一变化（账本有效更新/恢复、跨日）都重新汇总。每次返回都是深拷贝，
 * 调用方附加标题或修改响应不会污染缓存；标题不进入缓存，每次请求重新附加。
 */
export function createConversationCreditReportCache(
  build: (
    store: QoderConversationCreditStore,
    nowMs: number,
  ) => QoderConversationCreditReport = buildConversationCreditReport,
): QoderConversationCreditReportCache {
  const entries = new Map<string, { key: string, report: QoderConversationCreditReport }>()
  const report = (request: QoderConversationCreditReportRequest): QoderConversationCreditReport => {
    const todayStart = localDayStartMs(request.nowMs)
    const key = `${String(request.revision)}\u0000${String(todayStart)}`
    const existing = entries.get(request.region)
    if (existing !== undefined && existing.key === key) return cloneConversationCreditReport(existing.report)
    const built = build(request.store, request.nowMs)
    entries.set(request.region, { key, report: cloneConversationCreditReport(built) })
    return built
  }
  return {
    report,
    titledReport: (request) => {
      const copy = report(request)
      attachConversationTitlesInPlace(copy, request.titleOf)
      return copy
    },
    clear: () => { entries.clear() },
  }
}
