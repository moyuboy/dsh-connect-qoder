/**
 * 积分消耗估算面板（设置 → Qoder → 账号页底部）。
 *
 * 账本只含余额差估算，不表示账单；本组件不发任何模型请求。展示的「重读余额」
 * 按钮与卡片顶部的只读余额刷新走同一条 `/usage` 路径，不消耗积分。
 */

import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import {
  creditLedgerTotalsInRange,
  localDayStartMs,
  type QoderCreditAlerts,
  type QoderCreditLedger,
  type QoderCreditUsageTotals,
} from '../credit-ledger.ts'
import {
  MAX_TURNS_DETAIL,
  UNASSIGNED_SESSION_KEY,
  primaryModelKeyOf,
  type QoderConversationCreditDaySummary,
  type QoderConversationCreditSummary,
  type QoderConversationStat,
  type QoderConversationTurnStat,
} from '../conversation-credit.ts'
import { QODER_CREDIT_USAGE_PATH, withQoderRegion } from '../status-paths.ts'
import type { QoderWebCreditUsage, QoderWebRegion, QoderWebUsage } from '../status-paths.ts'
import type { Translate } from './locales.ts'

export interface CreditUsagePanelProps {
  t: Translate
  region: QoderWebRegion
  usage: QoderWebUsage | undefined
  canWrite: boolean
  refreshing: boolean
  onRefresh: () => Promise<void> | void
  onSaveAlerts: (alerts: QoderCreditAlerts) => Promise<void>
  /** Tests can pin the clock; production uses the local clock. */
  nowMs?: number
}

type Period = 'today' | '7d' | '30d' | 'custom'

type ConversationData = NonNullable<QoderWebCreditUsage['conversation']>

function readConversationLike(credit: QoderWebCreditUsage | undefined): ConversationData | undefined {
  const conversation = credit?.conversation
  if (conversation === null || typeof conversation !== 'object') return undefined
  const byPeriod = conversation.byPeriod
  if (byPeriod === null || typeof byPeriod !== 'object'
    || byPeriod.today === null || typeof byPeriod.today !== 'object'
    || byPeriod['7d'] === null || typeof byPeriod['7d'] !== 'object'
    || byPeriod['30d'] === null || typeof byPeriod['30d'] !== 'object') return undefined
  return conversation
}

/**
 * Parse the on-demand history answer: new contract `{ conversation }`, with a
 * tolerant fallback for `{ creditUsage: { conversation } }`. Anything else is
 * ignored (the section falls back to its empty state) rather than rendered
 * half-parsed. No sensitive fields are read beyond the shared conversation DTO.
 */
function readHistoryConversation(raw: unknown): ConversationData | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const creditUsage = record['creditUsage']
  const conversation = 'conversation' in record
    ? record['conversation']
    : creditUsage !== null && typeof creditUsage === 'object' && !Array.isArray(creditUsage)
      ? (creditUsage as Record<string, unknown>)['conversation']
      : undefined
  return readConversationLike({ conversation } as QoderWebCreditUsage)
}

interface ConversationView {
  summary: QoderConversationCreditSummary
  isCustomFiltered: boolean
}

function emptyConversationSummary(): QoderConversationCreditSummary {
  return {
    estimatedCredits: 0,
    unattributedSpent: 0,
    totalMeasuredSpent: 0,
    conversations: 0,
    turns: 0,
    pendingTurns: 0,
    unmeasuredTurns: 0,
    inputTokens: 0,
    outputTokens: 0,
    rows: [],
  }
}

/**
 * 读取宿主 DTO 的完整模型计数：旧宿主没有该字段（或值不合法）时返回
 * undefined，让自定义周期整体降级；只接收非空模型键与有限非负计数，不把任意
 * 未知字段带入组合结果。
 */
function readModelCounts(raw: unknown): Record<string, number> | undefined {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const counts: Record<string, number> = {}
  for (const [modelKey, value] of Object.entries(raw as Record<string, unknown>)) {
    if (modelKey === '' || typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
    counts[modelKey] = value
  }
  return counts
}

/** 只相加宿主返回的完整自然日汇总；展示明细最多 50 条，不参与任何合计。 */
function combineDaySummaries(days: readonly QoderConversationCreditDaySummary[]): QoderConversationCreditSummary {
  interface CombinedRow {
    row: QoderConversationStat
    primaryWeight: number
    modelCounts: Record<string, number>
    hasCompleteModelCounts: boolean
  }
  const bySession = new Map<string, CombinedRow>()
  let estimatedCredits = 0
  let unattributedSpent = 0
  let turns = 0
  let pendingTurns = 0
  let unmeasuredTurns = 0
  let inputTokens = 0
  let outputTokens = 0
  for (const day of days) {
    estimatedCredits += day.estimatedCredits
    unattributedSpent += day.unattributedSpent
    turns += day.turns
    pendingTurns += day.pendingTurns
    unmeasuredTurns += day.unmeasuredTurns
    inputTokens += day.inputTokens
    outputTokens += day.outputTokens
    for (const row of day.rows) {
      const rowModelCounts = readModelCounts(row.modelCounts)
      const prior = bySession.get(row.sessionId)
      if (prior === undefined) {
        bySession.set(row.sessionId, {
          row: {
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
            primaryModelKey: row.primaryModelKey,
            turnsDetail: row.turnsDetail.map(turn => ({ ...turn })),
          },
          primaryWeight: row.turns,
          modelCounts: rowModelCounts === undefined ? {} : { ...rowModelCounts },
          hasCompleteModelCounts: rowModelCounts !== undefined,
        })
        continue
      }
      const merged = prior.row
      merged.turns += row.turns
      merged.inputTokens += row.inputTokens
      merged.outputTokens += row.outputTokens
      merged.cachedTokens += row.cachedTokens
      merged.estimatedCredits += row.estimatedCredits
      merged.firstAtMs = Math.min(merged.firstAtMs, row.firstAtMs)
      merged.lastAtMs = Math.max(merged.lastAtMs, row.lastAtMs)
      merged.turnsDetail.push(...row.turnsDetail.map(turn => ({ ...turn })))
      for (const accountId of row.accountIds) if (!merged.accountIds.includes(accountId)) merged.accountIds.push(accountId)
      if (rowModelCounts === undefined) {
        prior.hasCompleteModelCounts = false
      } else if (prior.hasCompleteModelCounts) {
        for (const [modelKey, count] of Object.entries(rowModelCounts)) {
          prior.modelCounts[modelKey] = (prior.modelCounts[modelKey] ?? 0) + count
        }
      }
      // 旧宿主降级路径：任一自然日缺少完整 modelCounts 时，仍按旧版“最大单日
      // turns 的 primaryModelKey”选主模型，绝不拿部分计数或截断明细拼答案。
      if (row.turns > prior.primaryWeight) {
        prior.primaryWeight = row.turns
        merged.primaryModelKey = row.primaryModelKey
      }
    }
  }
  const rows: QoderConversationStat[] = [...bySession.values()].map(({ row, modelCounts, hasCompleteModelCounts }) => {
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
      // 新宿主：用合并后的完整计数重算主模型，与宿主预汇总共用 primaryModelKeyOf
      // 的“最大计数、同票取遍历顺序首个”规则。
      primaryModelKey: hasCompleteModelCounts ? primaryModelKeyOf(modelCounts) : row.primaryModelKey,
      turnsDetail: row.turnsDetail
        .sort((a, b) => b.atMs - a.atMs || a.key.localeCompare(b.key))
        .slice(0, MAX_TURNS_DETAIL),
      ...(hasCompleteModelCounts ? { modelCounts: { ...modelCounts } } : {}),
    }
  }).sort((a, b) => b.estimatedCredits - a.estimatedCredits || b.lastAtMs - a.lastAtMs
    || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0))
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

/**
 * 选择当前周期对应的对话汇总：
 * - `today` / `7d` / `30d` 直接使用宿主对完整聚合的预汇总；
 * - `custom` 只组合宿主给出的自然日完整汇总（含未归属扣减），绝不从截断的
 *   `turnsDetail` 倒推次数、token 或积分。
 */
function conversationViewForPeriod(
  credit: QoderWebCreditUsage | undefined,
  period: Period,
  fromMs: number,
  toMs: number,
): ConversationView | undefined {
  const conv = readConversationLike(credit)
  if (conv === undefined) return undefined
  if (period === 'custom') {
    if (!Array.isArray(conv.days)) return { isCustomFiltered: true, summary: emptyConversationSummary() }
    const days = conv.days
      .filter(day => day.dayStartMs >= fromMs && day.dayStartMs < toMs)
      .sort((a, b) => a.dayStartMs - b.dayStartMs)
    return {
      isCustomFiltered: true,
      summary: combineDaySummaries(days),
    }
  }
  const selected = period === 'today' ? conv.byPeriod.today : period === '7d' ? conv.byPeriod['7d'] : conv.byPeriod['30d']
  return { summary: selected, isCustomFiltered: false }
}

function formatTokenCount(value: number): string {
  return value.toLocaleString('en-US')
}

function formatAllocatedCredits(value: number): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 })
}

function conversationTitleOf(row: QoderConversationStat, t: Translate): string {
  if (row.sessionId === UNASSIGNED_SESSION_KEY) return t('creditUsage.convUnassigned')
  if (row.title !== undefined && row.title.trim() !== '') return row.title
  return row.sessionId.length <= 8 ? row.sessionId : row.sessionId.slice(-8)
}

function ConversationTurnRow({ turn, t }: { turn: QoderConversationTurnStat, t: Translate }): ReactElement {
  return (
    <li className="dsm-qoder-credit-conv-turn">
      <span className="dsm-qoder-credit-conv-turn-time">{formatMoment(turn.atMs, '—')}</span>
      <span className="dsm-qoder-credit-conv-turn-model">{turn.modelKey}</span>
      <span className="dsm-qoder-credit-conv-turn-tokens">
        {t('creditUsage.convTokens', { input: formatTokenCount(turn.inputTokens), output: formatTokenCount(turn.outputTokens) })}
      </span>
      <span className={`dsm-qoder-credit-conv-turn-credits${turn.pending === true || turn.unmeasured === true ? ' dsm-qoder-credit-conv-pending' : ''}`}>
        {turn.pending === true
          ? t('creditUsage.convPending')
          : turn.unmeasured === true ? t('creditUsage.convUnmeasured') : formatAllocatedCredits(turn.estimatedCredits)}
      </span>
    </li>
  )
}

function addLocalDays(startMs: number, days: number): number {
  const date = new Date(startMs)
  date.setDate(date.getDate() + days)
  return date.getTime()
}

function formatDayInput(ms: number): string {
  const date = new Date(ms)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${ date.getFullYear() }-${month}-${day}`
}

function parseDayInput(value: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (match === null) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return undefined
  return date.getTime()
}

function formatMoment(ms: number | undefined, fallback: string): string {
  if (ms === undefined || !Number.isFinite(ms)) return fallback
  return new Date(ms).toLocaleString()
}

function formatCredits(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 1 })
}

function zeroTotals(): QoderCreditUsageTotals {
  return { spent: 0, granted: 0, expired: 0, unknown: 0, samples: 0 }
}

export function CreditUsagePanel({
  t,
  region,
  usage,
  canWrite,
  refreshing,
  onRefresh,
  onSaveAlerts,
  nowMs,
}: CreditUsagePanelProps): ReactElement {
  const [liveNow, setLiveNow] = useState(() => Date.now())
  useEffect(() => {
    if (nowMs !== undefined) return
    const timer = window.setInterval(() => setLiveNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [nowMs])
  const now = nowMs ?? liveNow

  const credit = usage !== undefined && usage.status !== 'error' ? usage.creditUsage : undefined
  const ledger: QoderCreditLedger | undefined = credit?.ledger
  const alertConfig: QoderCreditAlerts | undefined = credit?.alerts
  const inlineConversation = readConversationLike(credit)

  const todayStart = localDayStartMs(now)
  const [period, setPeriod] = useState<Period>('today')
  const [fromDate, setFromDate] = useState(() => formatDayInput(addLocalDays(todayStart, -6)))
  const [toDate, setToDate] = useState(() => formatDayInput(todayStart))
  const [lowDraft, setLowDraft] = useState(() => String(alertConfig?.lowBalanceThreshold ?? 0))
  const [expiryDraft, setExpiryDraft] = useState(() => alertConfig?.expiryReminder !== false)
  const [savingAlerts, setSavingAlerts] = useState(false)
  const [alertSaveError, setAlertSaveError] = useState<string | undefined>(undefined)
  const [alertSaved, setAlertSaved] = useState(false)
  /** On-demand history fetched from the Host; tagged with the region it belongs to. */
  const [history, setHistory] = useState<{ region: QoderWebRegion, conversation: ConversationData } | undefined>(undefined)
  const [historyReloadTick, setHistoryReloadTick] = useState(0)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // Only reset the form when the persisted values in this region change; a
  // parent refresh that returns the same config must not wipe an in-progress edit.
  useEffect(() => {
    setLowDraft(String(alertConfig?.lowBalanceThreshold ?? 0))
    setExpiryDraft(alertConfig?.expiryReminder !== false)
    setAlertSaveError(undefined)
    setAlertSaved(false)
  }, [region, alertConfig?.lowBalanceThreshold, alertConfig?.expiryReminder])

  // Hooks above this line must stay unconditional: loading history is an extra
  // request the panel makes after mount, never a reason to skip hook slots.
  useEffect(() => {
    if (inlineConversation !== undefined) return undefined
    if (usage === undefined || usage.status === 'error' || credit === undefined) return undefined
    const targetRegion = region
    const controller = new AbortController()
    let active = true
    void (async () => {
      try {
        const response = await fetch(withQoderRegion(QODER_CREDIT_USAGE_PATH, targetRegion), {
          headers: { accept: 'application/json' },
          credentials: 'same-origin',
          signal: controller.signal,
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const value = await response.json() as unknown
        if (!active || controller.signal.aborted) return
        const conversation = readHistoryConversation(value)
        if (conversation === undefined) throw new Error('unexpected credit history payload')
        setHistory({ region: targetRegion, conversation })
      } catch {
        // Never disturb the lightweight balance/ledger view: on failure keep
        // the previous history only if it belongs to this same region.
        if (!active || controller.signal.aborted) return
        setHistory(previous => previous?.region === targetRegion ? previous : undefined)
      }
    })()
    return () => {
      active = false
      controller.abort()
    }
  }, [region, usage, credit, inlineConversation, historyReloadTick])

  const fetchedConversation = history !== undefined && history.region === region ? history.conversation : undefined
  const resolvedConversation = inlineConversation ?? fetchedConversation
  const convCredit: QoderWebCreditUsage | undefined = credit === undefined || resolvedConversation === undefined
    ? undefined
    : { ...credit, conversation: resolvedConversation }

  if (usage === undefined || usage.status === 'error' || credit === undefined || ledger === undefined || alertConfig === undefined) {
    return <span />
  }

  const poolAccounts = usage.pool?.accounts ?? []
  const liveAccounts = usage.accounts
  const accountNameOf = (accountId: string): string => {
    const live = liveAccounts.find(account => account.id === accountId)
    if (live !== undefined && live.accountName !== '') return live.accountName
    const pool = poolAccounts.find(account => account.accountId === accountId)
    return pool?.accountName !== undefined && pool.accountName !== '' ? pool.accountName : t('creditUsage.unknownAccount')
  }
  const ledgerAccountIds = Object.keys(ledger.accounts)
  // 当前仍存在的账号只认宿主这次列出的 live/pool 账号。账本里的账号 id 会
  // 在删号后永久保留（历史消费不能抹），所以它只能进入下方历史统计表，
  // 绝不能参与当前余额合计、低余额/临期提醒或“当前余额”列。
  const currentAccountIds = [...new Set([
    ...liveAccounts.map(account => account.id),
    ...poolAccounts.map(account => account.accountId),
  ])]
  const currentAccountIdSet = new Set(currentAccountIds)
  const historicalAccountIds = [...new Set([...currentAccountIds, ...ledgerAccountIds])]
  const baselineOf = (accountId: string) => ledger.accounts[accountId]?.baseline
  const poolOf = (accountId: string) => poolAccounts.find(account => account.accountId === accountId)
  const currentOf = (accountId: string): number | undefined =>
    currentAccountIdSet.has(accountId) ? baselineOf(accountId)?.total ?? poolOf(accountId)?.credits : undefined
  const lastSuccessOf = (accountId: string): number | undefined =>
    ledger.accounts[accountId]?.lastSuccessAtMs ?? baselineOf(accountId)?.atMs

  // 账本与对话统计都只保留最近 30 个本地自然日。自定义日期必须落在这个
  // 可查询窗口内：更早的日期不能被当作“合法但无数据”的周期，同时逐日
  // 明细的循环上界也因此锁在 30 天，避免超大范围在渲染时逐日空转。
  const earliestQueryableDay = addLocalDays(todayStart, -29)
  const earliestInput = formatDayInput(earliestQueryableDay)
  const latestInput = formatDayInput(todayStart)
  const fromMaxInput = toDate !== '' && toDate >= earliestInput && toDate <= latestInput ? toDate : latestInput
  const toMinInput = fromDate !== '' && fromDate >= earliestInput && fromDate <= latestInput ? fromDate : earliestInput
  const customFrom = parseDayInput(fromDate)
  const customTo = parseDayInput(toDate)
  const customEnd = customTo === undefined ? undefined : addLocalDays(customTo, 1)
  let periodRange: { fromMs: number, toMs: number } | undefined
  if (period === 'today') {
    periodRange = { fromMs: todayStart, toMs: addLocalDays(todayStart, 1) }
  } else if (period === '7d') {
    periodRange = { fromMs: addLocalDays(todayStart, -6), toMs: addLocalDays(todayStart, 1) }
  } else if (period === '30d') {
    periodRange = { fromMs: earliestQueryableDay, toMs: addLocalDays(todayStart, 1) }
  } else if (customFrom !== undefined && customTo !== undefined && customEnd !== undefined
    && customEnd > customFrom && customFrom >= earliestQueryableDay && customTo <= todayStart) {
    periodRange = { fromMs: customFrom, toMs: customEnd }
  }

  // 无效范围不能回退成 today：否则当天数据会被当成这个无效范围的结果。
  // 周期相关的合计、消费分解、账号表格、每日明细、空状态与对话统计一律
  // 不计算/不渲染，只保留当前余额、最近成功读数与预警等非周期信息。
  const customInvalid = period === 'custom' && periodRange === undefined
  const range = periodRange
  const summary = range === undefined ? undefined : creditLedgerTotalsInRange(ledger, range.fromMs, range.toMs)
  const totals = summary?.total ?? zeroTotals()
  const filteredBuckets = range === undefined
    ? []
    : ledger.buckets.filter(bucket => bucket.dayStartMs >= range.fromMs && bucket.dayStartMs < range.toMs)
  const currentValues = currentAccountIds.map(currentOf).filter((value): value is number => value !== undefined)
  const currentTotal = currentValues.length > 0
    ? currentValues.reduce((sum, value) => sum + value, 0)
    : usage.status === 'signed-in' ? usage.credits?.total : undefined
  const lastSuccessAtMs = ledger.lastSuccessAtMs
    ?? (usage.status === 'signed-in' ? usage.creditsAtMs : undefined)
  const readError = ledger.lastError ?? (usage.status === 'signed-in' ? usage.creditsError : undefined)
  const probeOverlap = filteredBuckets.some(bucket => bucket.probeOverlap === true)
  const hasPeriodSamples = totals.samples > 0
  const expiryLimitMs = now + 3 * 86_400_000
  const alerts: Array<{ key: string, text: string }> = []
  if (alertConfig.expiryReminder) {
    for (const accountId of currentAccountIds) {
      const expiringSoon = baselineOf(accountId)?.expiringSoon ?? poolOf(accountId)?.expiringSoon
      const nearestExpiryMs = baselineOf(accountId)?.nearestExpiryMs ?? poolOf(accountId)?.nearestExpiryMs
      if (expiringSoon !== undefined && expiringSoon > 0
        && nearestExpiryMs !== undefined && nearestExpiryMs > now && nearestExpiryMs <= expiryLimitMs) {
        alerts.push({
          key: `expiry:${accountId}`,
          text: t('creditUsage.alertExpiry', {
            account: accountNameOf(accountId),
            amount: formatCredits(expiringSoon),
            at: new Date(nearestExpiryMs).toLocaleString(),
          }),
        })
      }
    }
  }
  if (alertConfig.lowBalanceThreshold > 0) {
    for (const accountId of currentAccountIds) {
      const current = currentOf(accountId)
      if (current === undefined || current >= alertConfig.lowBalanceThreshold) continue
      alerts.push({
        key: `low:${accountId}`,
        text: t('creditUsage.alertLow', {
          account: accountNameOf(accountId),
          balance: formatCredits(current),
          threshold: formatCredits(alertConfig.lowBalanceThreshold),
        }),
      })
    }
  }

  const dayStarts: number[] = []
  if (range !== undefined) {
    for (let day = range.fromMs; day < range.toMs; day = addLocalDays(day, 1)) dayStarts.push(day)
  }
  const dayRows = dayStarts
    .map(dayStartMs => {
      const row = filteredBuckets
        .filter(bucket => bucket.dayStartMs === dayStartMs)
        .reduce((sum, bucket) => ({
          spent: sum.spent + bucket.spent,
          granted: sum.granted + bucket.granted,
          expired: sum.expired + bucket.expired,
          unknown: sum.unknown + bucket.unknown,
          samples: sum.samples + bucket.samples,
        }), zeroTotals())
      return { dayStartMs, ...row }
    })
    .filter(row => row.samples > 0)

  const saveAlerts = async (): Promise<void> => {
    const parsed = Number(lowDraft)
    if (!Number.isFinite(parsed) || parsed < 0 || !Number.isInteger(parsed)) {
      setAlertSaveError(t('creditUsage.invalidThreshold'))
      return
    }
    setSavingAlerts(true)
    setAlertSaveError(undefined)
    setAlertSaved(false)
    try {
      await onSaveAlerts({
        lowBalanceThreshold: Math.floor(parsed),
        expiryReminder: expiryDraft,
      })
      setAlertSaved(true)
    } catch (error: unknown) {
      setAlertSaveError(t('creditUsage.saveAlertsFailed', { message: String((error as Error)?.message ?? error) }))
    } finally {
      setSavingAlerts(false)
    }
  }

  const convView = convCredit === undefined || range === undefined
    ? undefined
    : conversationViewForPeriod(convCredit, period, range.fromMs, range.toMs)

  return (
    <section className="dsm-qoder-credit-usage" aria-label={t('creditUsage.title')}>
      <div className="dsm-qoder-credit-usage-head">
        <div>
          <h3 className="dsm-qoder-credit-usage-title">{t('creditUsage.title')}</h3>
          <p className="dsm-qoder-credit-usage-hint">{t('creditUsage.hint')}</p>
        </div>
        <button
          type="button"
          className="dsm-btn dsm-btn-outline dsm-qoder-credit-usage-reload"
          disabled={refreshing}
          onClick={() => {
            void (async () => {
              try {
                await onRefresh()
              } catch {
                // The parent owns refresh-error display; history retry still runs
                // below so a failed refresh does not freeze an old conversation report.
              } finally {
                if (mountedRef.current) setHistoryReloadTick(tick => tick + 1)
              }
            })()
          }}
        >
          {refreshing ? t('creditUsage.reading') : t('creditUsage.readOnlyReload')}
        </button>
      </div>

      {alerts.length > 0
        ? (
            <ul className="dsm-qoder-credit-alerts" aria-label={t('creditUsage.alertsTitle')}>
              {alerts.map(alert => <li key={alert.key}>{alert.text}</li>)}
            </ul>
          )
        : null}

      <div className="dsm-qoder-credit-summary">
        <div>
          <span>{t('creditUsage.currentBalance')}</span>
          <b>{currentTotal === undefined ? '—' : formatCredits(currentTotal)}</b>
          {currentValues.length > 0
            ? <small>{t('creditUsage.knownAccounts', { count: currentValues.length })}</small>
            : null}
        </div>
        <div>
          <span>{t('creditUsage.lastGood')}</span>
          <b>{formatMoment(lastSuccessAtMs, '—')}</b>
          {readError !== undefined ? <small className="dsm-qoder-credit-usage-error">{t('creditUsage.readFailed')}</small> : null}
        </div>
        <div>
          <span>{t('creditUsage.periodSpent')}</span>
          <b>{customInvalid || !hasPeriodSamples ? '—' : formatCredits(totals.spent)}</b>
          {customInvalid
            ? null
            : hasPeriodSamples
              ? <small>{t('creditUsage.estimateNote')}</small>
              : <small>{t('creditUsage.noSamplesInRange')}</small>}
        </div>
      </div>

      <div className="dsm-qoder-credit-period" role="group" aria-label={t('creditUsage.periodAria')}>
        {(['today', '7d', '30d', 'custom'] as const).map(option => (
          <button
            key={option}
            type="button"
            className={`dsm-qoder-credit-period-btn${period === option ? ' dsm-qoder-credit-period-btn-active' : ''}`}
            aria-pressed={period === option}
            onClick={() => setPeriod(option)}
          >
            {t(`creditUsage.period_${option}` as const)}
          </button>
        ))}
      </div>
      {period === 'custom'
        ? (
            <div className="dsm-qoder-credit-custom">
              <label>
                <span>{t('creditUsage.fromDate')}</span>
                <input type="date" value={fromDate} min={earliestInput} max={fromMaxInput} onChange={event => setFromDate(event.target.value)} />
              </label>
              <label>
                <span>{t('creditUsage.toDate')}</span>
                <input type="date" value={toDate} min={toMinInput} max={latestInput} onChange={event => setToDate(event.target.value)} />
              </label>
            </div>
          )
        : null}
      {customInvalid ? <p className="dsm-qoder-credit-usage-error" role="alert">{t('creditUsage.invalidRange')}</p> : null}

      {!customInvalid && (totals.spent > 0 || totals.granted > 0 || totals.expired > 0 || totals.unknown > 0)
        ? (
            <p className="dsm-qoder-credit-breakdown">
              {t('creditUsage.breakdown', {
                spent: formatCredits(totals.spent),
                granted: formatCredits(totals.granted),
                expired: formatCredits(totals.expired),
                unknown: formatCredits(totals.unknown),
              })}
            </p>
          )
        : null}

      {ledger.gaps !== undefined && ledger.gaps.length > 0
        ? <p className="dsm-qoder-credit-gap-note">{t('creditUsage.gapsNote', { count: ledger.gaps.length })}</p>
        : null}
      {probeOverlap
        ? <p className="dsm-qoder-credit-probe-note">{t('creditUsage.probeOverlap')}</p>
        : null}

      {customInvalid
        ? null
        : !hasPeriodSamples
          ? (
              <p className="dsm-qoder-credit-empty" role="status">
                {ledger.startedAtMs === undefined
                  ? t('creditUsage.emptyFirst')
                  : t('creditUsage.emptyPeriod')}
              </p>
            )
          : (
              <>
                <table className="dsm-qoder-credit-table">
                  <thead>
                    <tr>
                      <th>{t('creditUsage.colAccount')}</th>
                      <th>{t('creditUsage.colCurrent')}</th>
                      <th>{t('creditUsage.colSpent')}</th>
                      <th>{t('creditUsage.colLastRead')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {historicalAccountIds.map(accountId => {
                      const row = summary?.accounts[accountId] ?? zeroTotals()
                      const current = currentOf(accountId)
                      const removed = !currentAccountIdSet.has(accountId)
                      return (
                        <tr key={accountId} className={removed ? 'dsm-qoder-credit-row-removed' : undefined}>
                          <td>{accountNameOf(accountId)}</td>
                          <td>{current === undefined ? '—' : formatCredits(current)}</td>
                          <td>
                            {row.samples === 0 ? '—' : row.spent === 0 ? '0' : formatCredits(row.spent)}
                            {row.unknown > 0
                              ? <span className="dsm-qoder-credit-row-unknown"> {t('creditUsage.rowUnknown', { amount: formatCredits(row.unknown) })}</span>
                              : null}
                          </td>
                          <td>
                            {formatMoment(lastSuccessOf(accountId), '—')}
                            {ledger.accounts[accountId]?.lastError !== undefined
                              ? <span className="dsm-qoder-credit-row-unknown"> · {t('creditUsage.rowReadFailed')}</span>
                              : null}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                {dayRows.length > 0
                  ? (
                      <details className="dsm-qoder-credit-days">
                        <summary>{t('creditUsage.dailyDetails')}</summary>
                        <table className="dsm-qoder-credit-table">
                          <thead>
                            <tr>
                              <th>{t('creditUsage.colDay')}</th>
                              <th>{t('creditUsage.colSpent')}</th>
                              <th>{t('creditUsage.colSamples')}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {dayRows.map(row => (
                              <tr key={row.dayStartMs}>
                                <td>{formatDayInput(row.dayStartMs)}</td>
                                <td>{formatCredits(row.spent)}</td>
                                <td>{row.samples}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </details>
                    )
                  : null}
              </>
            )}

      <div className="dsm-qoder-credit-conv" aria-label={t('creditUsage.convTitle')}>
        <h4 className="dsm-qoder-credit-conv-title">{t('creditUsage.convTitle')}</h4>
        <p className="dsm-qoder-credit-conv-hint">{t('creditUsage.convHint')}</p>
        {customInvalid
          ? <p className="dsm-qoder-credit-conv-empty" role="alert">{t('creditUsage.invalidRange')}</p>
          : convView === undefined
          ? <p className="dsm-qoder-credit-conv-empty" role="status">{t('creditUsage.convEmpty')}</p>
          : (
              <>
                <div className="dsm-qoder-credit-conv-summary">
                  <div className="dsm-qoder-credit-conv-card">
                    <span>{t('creditUsage.convConversations')}</span>
                    <b>{formatTokenCount(convView.summary.conversations)}</b>
                  </div>
                  <div className="dsm-qoder-credit-conv-card">
                    <span>{t('creditUsage.convTurns')}</span>
                    <b>{formatTokenCount(convView.summary.turns)}</b>
                    <small>{t('creditUsage.convTokens', { input: formatTokenCount(convView.summary.inputTokens), output: formatTokenCount(convView.summary.outputTokens) })}</small>
                  </div>
                  <div className="dsm-qoder-credit-conv-card">
                    <span>{t('creditUsage.convSettledCredits')}</span>
                    <b className="dsm-qoder-credit-conv-accent">{formatAllocatedCredits(convView.summary.estimatedCredits)}</b>
                  </div>
                  {convView.summary.unattributedSpent > 0
                    ? (
                        <div className="dsm-qoder-credit-conv-card">
                          <span>{t('creditUsage.convUnattributed')}</span>
                          <b>{formatAllocatedCredits(convView.summary.unattributedSpent)}</b>
                          <small>{t('creditUsage.convUnattributedHint')}</small>
                        </div>
                      )
                    : null}
                </div>
                {convView.summary.pendingTurns > 0
                  ? <p className="dsm-qoder-credit-conv-pending-note">{t('creditUsage.convPendingSummary', { count: convView.summary.pendingTurns })}</p>
                  : null}
                {convView.summary.unmeasuredTurns > 0
                  ? <p className="dsm-qoder-credit-conv-pending-note">{t('creditUsage.convUnmeasuredSummary', { count: convView.summary.unmeasuredTurns })}</p>
                  : null}
                {convView.isCustomFiltered
                  ? <p className="dsm-qoder-credit-conv-subnote">{t('creditUsage.convCustomNote')}</p>
                  : null}
                {convView.summary.rows.length === 0
                  ? <p className="dsm-qoder-credit-conv-empty" role="status">{t('creditUsage.convEmpty')}</p>
                  : (
                      <div className="dsm-qoder-credit-conv-list">
                        {convView.summary.rows.map((row) => {
                          const detailTurns = row.turnsDetail
                          return (
                            <details key={row.sessionId} className="dsm-qoder-credit-conv-row">
                              <summary className="dsm-qoder-credit-conv-row-summary">
                                <span className="dsm-qoder-credit-conv-main">
                                  <span className="dsm-qoder-credit-conv-name">{conversationTitleOf(row, t)}</span>
                                  <span className="dsm-qoder-credit-conv-meta">
                                    {row.primaryModelKey !== '' ? `${row.primaryModelKey} · ` : ''}
                                    {t('creditUsage.convRecentAt', { time: formatMoment(row.lastAtMs, '—') })}
                                  </span>
                                </span>
                                <span className="dsm-qoder-credit-conv-stats">
                                  <span>{t('creditUsage.convTurnsCount', { count: formatTokenCount(row.turns) })}</span>
                                  <span className="dsm-qoder-credit-conv-tokens">
                                    {t('creditUsage.convTokens', { input: formatTokenCount(row.inputTokens), output: formatTokenCount(row.outputTokens) })}
                                  </span>
                                </span>
                                <span className="dsm-qoder-credit-conv-credits" title={t('creditUsage.convCreditsLabel')}>
                                  {formatAllocatedCredits(row.estimatedCredits)}
                                </span>
                              </summary>
                              <div className="dsm-qoder-credit-conv-turns">
                                {detailTurns.length === 0
                                  ? <p className="dsm-qoder-credit-conv-subnote">{t('creditUsage.convEmpty')}</p>
                                  : (
                                      <ul>
                                        {detailTurns.map(turn => <ConversationTurnRow key={turn.key} turn={turn} t={t} />)}
                                      </ul>
                                    )}
                                {row.turns > row.turnsDetail.length
                                  ? <p className="dsm-qoder-credit-conv-subnote">{t('creditUsage.convTurnsTruncated', { shown: formatTokenCount(row.turnsDetail.length), total: formatTokenCount(row.turns) })}</p>
                                  : null}
                              </div>
                            </details>
                          )
                        })}
                      </div>
                    )}
              </>
            )}
      </div>

      <div className="dsm-qoder-credit-alerts-config">
        <h4>{t('creditUsage.alertsConfigTitle')}</h4>
        <label>
          <span>{t('creditUsage.lowBalanceLabel')}</span>
          <input
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={lowDraft}
            disabled={!canWrite || savingAlerts}
            onChange={event => setLowDraft(event.target.value)}
            aria-describedby={`qoder-credit-alerts-hint-${region}`}
          />
        </label>
        <label className="dsm-qoder-credit-alert-toggle">
          <input
            type="checkbox"
            checked={expiryDraft}
            disabled={!canWrite || savingAlerts}
            onChange={event => setExpiryDraft(event.target.checked)}
          />
          <span>{t('creditUsage.expiryReminderLabel')}</span>
        </label>
        <p id={`qoder-credit-alerts-hint-${region}`} className="dsm-qoder-credit-usage-hint">
          {t('creditUsage.alertsConfigHint')}
        </p>
        <div className="dsm-qoder-credit-alerts-actions">
          <button
            type="button"
            className="dsm-btn dsm-btn-primary"
            disabled={!canWrite || savingAlerts}
            onClick={() => { void saveAlerts() }}
          >
            {savingAlerts ? t('creditUsage.savingAlerts') : t('creditUsage.saveAlerts')}
          </button>
          {alertSaved ? <span role="status">{t('creditUsage.alertsSaved')}</span> : null}
          {alertSaveError !== undefined ? <span role="alert">{alertSaveError}</span> : null}
        </div>
      </div>
    </section>
  )
}
