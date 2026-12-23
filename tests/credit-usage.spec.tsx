// @vitest-environment jsdom
import React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CreditUsagePanel } from '../src/client/CreditUsage.tsx'
import { zh } from '../src/client/locales.ts'
import { localDayStartMs, type QoderCreditAlerts, type QoderCreditLedger } from '../src/credit-ledger.ts'
import type { QoderWebUsage } from '../src/status-paths.ts'

const t = ((key: string, params?: Record<string, unknown>): string => {
  const raw = (zh as Record<string, string>)[key] ?? key
  return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}) as never

const at = (day: number, hour = 12, minute = 0): number => new Date(2026, 11, day, hour, minute, 0, 0).getTime()
const today = localDayStartMs(at(23))

const EMPTY_LEDGER: QoderCreditLedger = { version: 1, accounts: {}, buckets: [] }

function ledgerWith(): QoderCreditLedger {
  return {
    version: 1,
    startedAtMs: at(20),
    lastAttemptAtMs: at(23, 11),
    lastSuccessAtMs: at(23, 11),
    accounts: {
      a: {
        baseline: { atMs: at(23, 11), total: 120, expiringSoon: 40, nearestExpiryMs: at(24, 12) },
        lastAttemptAtMs: at(23, 11),
        lastSuccessAtMs: at(23, 11),
      },
      b: {
        baseline: { atMs: at(23, 11), total: 900, expiringSoon: 0 },
        lastAttemptAtMs: at(23, 11),
        lastSuccessAtMs: at(23, 11),
      },
    },
    buckets: [
      { dayStartMs: today, accountId: 'a', spent: 40, granted: 0, expired: 0, unknown: 5, samples: 2, probeOverlap: true },
      { dayStartMs: today, accountId: 'b', spent: 10, granted: 0, expired: 0, unknown: 0, samples: 1 },
      { dayStartMs: today - 86_400_000, accountId: 'a', spent: 30, granted: 0, expired: 0, unknown: 0, samples: 2 },
      { dayStartMs: today - 86_400_000, accountId: 'b', spent: 70, granted: 0, expired: 0, unknown: 0, samples: 1 },
    ],
  }
}

function usageOf(ledger: QoderCreditLedger, alerts: Partial<QoderCreditAlerts> = {}): QoderWebUsage {
  return {
    status: 'signed-in',
    accountId: 'a',
    accountName: '账号甲',
    region: 'cn',
    enabled: true,
    selectionExplicit: true,
    accounts: [
      { id: 'a', accountName: '账号甲', source: 'vault', selected: true },
      { id: 'b', accountName: '账号乙', source: 'vault', selected: false },
    ],
    models: [],
    enabledModelKeys: [],
    offModelKeys: [],
    imageModelKeys: [],
    imageSelectionSaved: false,
    credits: { total: 120, expiringSoon: 40, nearestExpiryMs: at(24, 12), packages: [] },
    creditsAtMs: at(23, 11),
    pool: {
      accounts: [
        { accountId: 'a', accountName: '账号甲', current: true, member: true, credits: 120, expiringSoon: 40, nearestExpiryMs: at(24, 12) },
        { accountId: 'b', accountName: '账号乙', current: false, member: true, credits: 900 },
      ],
    },
    creditUsage: {
      ledger,
      alerts: { lowBalanceThreshold: 0, expiryReminder: true, ...alerts },
    },
  } as unknown as QoderWebUsage
}

const baseProps = {
  t,
  region: 'cn' as const,
  canWrite: true,
  refreshing: false,
  onRefresh: async () => {},
  onSaveAlerts: async () => {},
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
})

async function render(usage: QoderWebUsage, overrides: Record<string, unknown> = {}): Promise<void> {
  await act(async () => {
    root.render(React.createElement(CreditUsagePanel, {
      ...baseProps,
      usage,
      nowMs: at(23, 12),
      ...overrides,
    } as never))
  })
}

const summaryTexts = (): string[] =>
  Array.from(container.querySelectorAll('.dsm-qoder-credit-summary > div')).map(node => node.textContent ?? '')

describe('CreditUsagePanel', () => {
  it('shows today’s estimated spend, per-account rows and current balance', async () => {
    await render(usageOf(ledgerWith()))
    expect(summaryTexts()[0]).toContain('1,020')
    expect(summaryTexts()[1]).toContain('最近成功读数')
    expect(summaryTexts()[2]).toContain('50')
    expect(container.textContent).toContain('按余额差估算')
    const rows = Array.from(container.querySelectorAll('.dsm-qoder-credit-table tbody tr'))
    expect(rows.some(row => (row.textContent ?? '').includes('账号甲') && (row.textContent ?? '').includes('40'))).toBe(true)
    expect(rows.some(row => (row.textContent ?? '').includes('账号乙') && (row.textContent ?? '').includes('10'))).toBe(true)
    expect(container.querySelector('.dsm-qoder-credit-probe-note')).not.toBeNull()
  })

  it('switches periods and keeps yesterday’s spend out of today', async () => {
    await render(usageOf(ledgerWith()))
    expect(summaryTexts()[2]).toContain('50')
    const sevenDays = Array.from(container.querySelectorAll('.dsm-qoder-credit-period-btn'))
      .find(button => button.textContent === '近 7 天')
    expect(sevenDays).toBeDefined()
    await act(async () => { sevenDays!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    // 今日 50 + 昨日 100 = 150
    expect(summaryTexts()[2]).toContain('150')
  })

  it('shows low-balance and expiry alerts from configured thresholds', async () => {
    await render(usageOf(ledgerWith(), { lowBalanceThreshold: 200 }))
    const alerts = container.querySelector('.dsm-qoder-credit-alerts')?.textContent ?? ''
    expect(alerts).toContain('账号甲')
    expect(alerts).toContain('低于阈值 200')
    expect(alerts).toContain('前到期')
    expect(alerts).toContain('40')
  })

  it('renders an explicit empty state instead of a misleading zero and retries read-only', async () => {
    const refresh = vi.fn(async () => {})
    await render(usageOf(EMPTY_LEDGER), { onRefresh: refresh })
    expect(container.textContent).toContain('尚无消耗记录')
    expect(summaryTexts()[2]).toContain('—')
    const reload = container.querySelector<HTMLButtonElement>('.dsm-qoder-credit-usage-reload')
    expect(reload?.textContent).toContain('重读余额（只读）')
    await act(async () => { reload!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('shows the last-read failure while retaining the last good numbers', async () => {
    const ledger = ledgerWith()
    ledger.lastError = 'unknown'
    await render(usageOf(ledger))
    expect(container.textContent).toContain('有账号读取失败')
    expect(summaryTexts()[2]).toContain('50')
  })

  it('saves warning settings with a normalized threshold', async () => {
    const save = vi.fn(async () => {})
    await render(usageOf(ledgerWith()), { onSaveAlerts: save })
    const input = container.querySelector<HTMLInputElement>('.dsm-qoder-credit-alerts-config input[type="number"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(input, '250')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const toggle = container.querySelector<HTMLInputElement>('.dsm-qoder-credit-alert-toggle input')!
    await act(async () => { toggle.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    const button = Array.from(container.querySelectorAll<HTMLButtonElement>('.dsm-qoder-credit-alerts-actions button'))
      .find(node => node.textContent === '保存预警设置')
    await act(async () => { button!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(save).toHaveBeenCalledWith({ lowBalanceThreshold: 250, expiryReminder: false })
  })
})
