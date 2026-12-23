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
import type { QoderWebRegion, QoderWebUsage } from '../status-paths.ts'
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
