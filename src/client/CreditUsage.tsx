/**
 * 积分消耗估算面板（设置 → Qoder → 账号页底部）。
 *
 * 账本只含余额差估算，不表示账单；本组件不发任何模型请求。展示的「重读余额」
 * 按钮与卡片顶部的只读余额刷新走同一条 `/usage` 路径，不消耗积分。
 */

import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import {
  creditLedgerTotalsInRange,
  localDayStartMs,
  type QoderCreditAlerts,
  type QoderCreditLedger,
  type QoderCreditUsageTotals,
} from '../credit-ledger.ts'
import type { QoderConversationCreditSummary, QoderConversationStat, QoderConversationTurnStat } from '../conversation-credit.ts'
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

interface ConversationByPeriod {
  today: QoderConversationCreditSummary
  '7d': QoderConversationCreditSummary
  '30d': QoderConversationCreditSummary
}

/** 运行时宽容视图：宿主可能只给 `byPeriod`，也可能同时给顶层汇总字段。 */
interface ConversationLike {
  byPeriod?: ConversationByPeriod | undefined
  rows?: QoderConversationStat[] | undefined
  estimatedCredits?: number | undefined
  unattributedSpent?: number | undefined
  totalMeasuredSpent?: number | undefined
  conversations?: number | undefined
  turns?: number | undefined
  pendingTurns?: number | undefined
  inputTokens?: number | undefined
  outputTokens?: number | undefined
}

function readConversationLike(credit: QoderWebCreditUsage | undefined): ConversationLike | undefined {
  const raw = (credit as { conversation?: unknown } | undefined)?.conversation
  if (raw === null || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  const byPeriod = record['byPeriod']
  const hasByPeriod = byPeriod !== null && typeof byPeriod === 'object'
    && (byPeriod as Record<string, unknown>)['today'] !== undefined
    && (byPeriod as Record<string, unknown>)['7d'] !== undefined
    && (byPeriod as Record<string, unknown>)['30d'] !== undefined
  const hasRows = Array.isArray(record['rows'])
  if (!hasByPeriod && !hasRows) return undefined
  return raw as ConversationLike
}

function summaryFromLike(conv: ConversationLike): QoderConversationCreditSummary | undefined {
  if (!Array.isArray(conv.rows)) return undefined
  return {
    estimatedCredits: conv.estimatedCredits ?? 0,
    unattributedSpent: conv.unattributedSpent ?? 0,
    totalMeasuredSpent: conv.totalMeasuredSpent ?? (conv.estimatedCredits ?? 0) + (conv.unattributedSpent ?? 0),
    conversations: conv.conversations ?? conv.rows.filter(row => row.sessionId !== UNASSIGNED_SESSION_ID).length,
    turns: conv.turns ?? 0,
    pendingTurns: conv.pendingTurns ?? 0,
    inputTokens: conv.inputTokens ?? 0,
    outputTokens: conv.outputTokens ?? 0,
    rows: conv.rows,
  }
}

const UNASSIGNED_SESSION_ID = '__unassigned__'

interface ConversationView {
  summary: QoderConversationCreditSummary
  isCustomFiltered: boolean
}

/**
 * 选择当前周期对应的对话汇总：
 * - `today` / `7d` / `30d` 在 `byPeriod` 存在时直接用宿主预汇总；`byPeriod` 缺失时 `7d` 直接用顶层 `conversation`，其余档按本地 `[fromMs, toMs)` 过滤明细；
 * - `custom` 从可用的最宽汇总里按本地 `[fromMs, toMs)` 过滤 `turnsDetail` 重算，避免把 7 天总量冒充自定义区间（此时不展示未归属扣减）。
 */
function conversationViewForPeriod(
  credit: QoderWebCreditUsage | undefined,
  period: Period,
  fromMs: number,
  toMs: number,
): ConversationView | undefined {
  const conv = readConversationLike(credit)
  if (conv === undefined) return undefined
  const topSummary = summaryFromLike(conv)
  const byPeriod = conv.byPeriod !== undefined && conv.byPeriod.today !== undefined ? conv.byPeriod : undefined

  const filterSummary = (base: QoderConversationCreditSummary, unattributedSpent: number): QoderConversationCreditSummary => {
    const rows: QoderConversationStat[] = []
    let turns = 0
    let pendingTurns = 0
    let inputTokens = 0
    let outputTokens = 0
    let estimatedCredits = 0
    for (const row of base.rows) {
      const turnsDetail = row.turnsDetail.filter(turn => turn.atMs >= fromMs && turn.atMs < toMs)
      if (turnsDetail.length === 0) continue
      const rowInput = turnsDetail.reduce((sum, turn) => sum + turn.inputTokens, 0)
      const rowOutput = turnsDetail.reduce((sum, turn) => sum + turn.outputTokens, 0)
      const rowPending = turnsDetail.filter(turn => turn.pending === true).length
      const rowCredits = turnsDetail.reduce((sum, turn) => sum + (turn.pending === true ? 0 : turn.estimatedCredits), 0)
      rows.push({
        ...row,
        firstAtMs: Math.min(...turnsDetail.map(turn => turn.atMs)),
        lastAtMs: Math.max(...turnsDetail.map(turn => turn.atMs)),
        turns: turnsDetail.length,
        inputTokens: rowInput,
        outputTokens: rowOutput,
        estimatedCredits: rowCredits,
        turnsDetail,
      })
      turns += turnsDetail.length
      pendingTurns += rowPending
      inputTokens += rowInput
      outputTokens += rowOutput
      estimatedCredits += rowCredits
    }
    rows.sort((a, b) => b.estimatedCredits - a.estimatedCredits || b.lastAtMs - a.lastAtMs)
    return {
      estimatedCredits,
      unattributedSpent,
      totalMeasuredSpent: estimatedCredits + unattributedSpent,
      conversations: rows.filter(row => row.sessionId !== UNASSIGNED_SESSION_ID).length,
      turns,
      pendingTurns,
      inputTokens,
      outputTokens,
      rows,
    }
  }

  if (period === 'custom') {
    const sources: Array<QoderConversationCreditSummary | undefined> = [byPeriod?.['30d'], byPeriod?.['7d'], byPeriod?.today, topSummary]
    const base = sources.find((source): source is QoderConversationCreditSummary => source !== undefined && source.rows.length > 0)
      ?? topSummary
      ?? { estimatedCredits: 0, unattributedSpent: 0, totalMeasuredSpent: 0, conversations: 0, turns: 0, pendingTurns: 0, inputTokens: 0, outputTokens: 0, rows: [] }
    return { isCustomFiltered: true, summary: filterSummary(base, 0) }
  }
  if (byPeriod !== undefined) {
    const selected = period === 'today' ? byPeriod.today : period === '7d' ? byPeriod['7d'] : byPeriod['30d']
    return { summary: selected, isCustomFiltered: false }
  }
  if (topSummary === undefined) return undefined
  if (period === '7d') return { summary: topSummary, isCustomFiltered: false }
  return { summary: filterSummary(topSummary, 0), isCustomFiltered: false }
}

function formatTokenCount(value: number): string {
  return value.toLocaleString('en-US')
}

function formatAllocatedCredits(value: number): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 })
}

function conversationTitleOf(row: QoderConversationStat, t: Translate): string {
  if (row.sessionId === UNASSIGNED_SESSION_ID) return t('creditUsage.convUnassigned')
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
      <span className={`dsm-qoder-credit-conv-turn-credits${turn.pending === true ? ' dsm-qoder-credit-conv-pending' : ''}`}>
        {turn.pending === true ? t('creditUsage.convPending') : formatAllocatedCredits(turn.estimatedCredits)}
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
  const convCredit: QoderWebCreditUsage | undefined = credit

  const todayStart = localDayStartMs(now)
  const [period, setPeriod] = useState<Period>('today')
  const [fromDate, setFromDate] = useState(() => formatDayInput(addLocalDays(todayStart, -6)))
  const [toDate, setToDate] = useState(() => formatDayInput(todayStart))
  const [lowDraft, setLowDraft] = useState(() => String(alertConfig?.lowBalanceThreshold ?? 0))
  const [expiryDraft, setExpiryDraft] = useState(() => alertConfig?.expiryReminder !== false)
  const [savingAlerts, setSavingAlerts] = useState(false)
  const [alertSaveError, setAlertSaveError] = useState<string | undefined>(undefined)
  const [alertSaved, setAlertSaved] = useState(false)

  // Only reset the form when the persisted values in this region change; a
  // parent refresh that returns the same config must not wipe an in-progress edit.
  useEffect(() => {
    setLowDraft(String(alertConfig?.lowBalanceThreshold ?? 0))
    setExpiryDraft(alertConfig?.expiryReminder !== false)
    setAlertSaveError(undefined)
    setAlertSaved(false)
  }, [region, alertConfig?.lowBalanceThreshold, alertConfig?.expiryReminder])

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
  const accountIds = [...new Set([
    ...liveAccounts.map(account => account.id),
    ...poolAccounts.map(account => account.accountId),
    ...ledgerAccountIds,
  ])]
  const baselineOf = (accountId: string) => ledger.accounts[accountId]?.baseline
  const poolOf = (accountId: string) => poolAccounts.find(account => account.accountId === accountId)
  const currentOf = (accountId: string): number | undefined =>
    baselineOf(accountId)?.total ?? poolOf(accountId)?.credits
  const lastSuccessOf = (accountId: string): number | undefined =>
    ledger.accounts[accountId]?.lastSuccessAtMs ?? baselineOf(accountId)?.atMs

  const customFrom = parseDayInput(fromDate)
  const customTo = parseDayInput(toDate)
  const customEnd = customTo === undefined ? undefined : addLocalDays(customTo, 1)
  let fromMs: number
  let toMs: number
  let customInvalid = false
  if (period === 'today') {
    fromMs = todayStart
    toMs = addLocalDays(todayStart, 1)
  } else if (period === '7d') {
    fromMs = addLocalDays(todayStart, -6)
    toMs = addLocalDays(todayStart, 1)
  } else if (period === '30d') {
    fromMs = addLocalDays(todayStart, -29)
    toMs = addLocalDays(todayStart, 1)
  } else if (customFrom === undefined || customEnd === undefined || customEnd <= customFrom) {
    customInvalid = true
    fromMs = todayStart
    toMs = addLocalDays(todayStart, 1)
  } else {
    fromMs = customFrom
    toMs = customEnd
  }

  const summary = creditLedgerTotalsInRange(ledger, fromMs, toMs)
  const totals = summary.total
  const filteredBuckets = ledger.buckets.filter(bucket => bucket.dayStartMs >= fromMs && bucket.dayStartMs < toMs)
  const currentValues = accountIds.map(currentOf).filter((value): value is number => value !== undefined)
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
    for (const accountId of accountIds) {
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
    for (const accountId of accountIds) {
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
  for (let day = fromMs; day < toMs; day = addLocalDays(day, 1)) dayStarts.push(day)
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

  const convView = convCredit === undefined ? undefined : conversationViewForPeriod(convCredit, period, fromMs, toMs)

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
          onClick={() => { void onRefresh() }}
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
          {hasPeriodSamples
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
                <input type="date" value={fromDate} max={toDate} onChange={event => setFromDate(event.target.value)} />
              </label>
              <label>
                <span>{t('creditUsage.toDate')}</span>
                <input type="date" value={toDate} min={fromDate} onChange={event => setToDate(event.target.value)} />
              </label>
            </div>
          )
        : null}
      {customInvalid ? <p className="dsm-qoder-credit-usage-error" role="alert">{t('creditUsage.invalidRange')}</p> : null}

      {totals.spent > 0 || totals.granted > 0 || totals.expired > 0 || totals.unknown > 0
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

      {!hasPeriodSamples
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
                  {accountIds.map(accountId => {
                    const row = summary.accounts[accountId] ?? zeroTotals()
                    const current = currentOf(accountId)
                    return (
                      <tr key={accountId}>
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
        {convView === undefined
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
                {convView.isCustomFiltered
                  ? <p className="dsm-qoder-credit-conv-subnote">{t('creditUsage.convCustomNote')}</p>
                  : null}
                {convView.summary.rows.length === 0
                  ? <p className="dsm-qoder-credit-conv-empty" role="status">{t('creditUsage.convEmpty')}</p>
                  : (
                      <div className="dsm-qoder-credit-conv-list">
                        {convView.summary.rows.map((row) => {
                          const detailTurns = row.turnsDetail.filter(turn => turn.atMs >= (period === 'custom' ? fromMs : Number.NEGATIVE_INFINITY) && (period !== 'custom' || turn.atMs < toMs))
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
