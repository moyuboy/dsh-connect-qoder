// @vitest-environment jsdom
import React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CreditUsagePanel } from '../src/client/CreditUsage.tsx'
import { en, zh } from '../src/client/locales.ts'
import { localDayStartMs, type QoderCreditAlerts, type QoderCreditLedger } from '../src/credit-ledger.ts'
import {
  applyConversationBalanceSample,
  emptyConversationCreditStore,
  recordConversationRequestEvent,
  summarizeConversationCreditDays,
  summarizeConversationCredits,
  type QoderConversationCreditDaySummary,
  type QoderConversationCreditSummary,
  type QoderConversationStat,
} from '../src/conversation-credit.ts'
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

function dayInputOf(offsetDays: number): string {
  const date = new Date(today)
  date.setDate(date.getDate() + offsetDays)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function addTestDays(ms: number, days: number): number {
  const date = new Date(ms)
  date.setDate(date.getDate() + days)
  return date.getTime()
}

function customDateInputs(): [HTMLInputElement, HTMLInputElement] {
  const inputs = container.querySelectorAll<HTMLInputElement>('.dsm-qoder-credit-custom input[type="date"]')
  expect(inputs).toHaveLength(2)
  return [inputs[0]!, inputs[1]!]
}

async function clickPeriod(label: string): Promise<void> {
  const button = Array.from(container.querySelectorAll<HTMLButtonElement>('.dsm-qoder-credit-period-btn'))
    .find(node => node.textContent === label)
  expect(button).toBeDefined()
  await act(async () => { button!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}

async function setCustomRange(from: string, to: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  for (const [index, value] of [[0, from], [1, to]] as const) {
    const input = customDateInputs()[index]
    await act(async () => {
      setter?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
}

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

  it('keeps removed ledger-only accounts out of the current balance and live alerts while retaining their history', async () => {
    const ledger: QoderCreditLedger = {
      version: 1,
      startedAtMs: at(20),
      lastSuccessAtMs: at(23, 11),
      accounts: {
        a: {
          baseline: { atMs: at(23, 11), total: 10, expiringSoon: 0 },
          lastAttemptAtMs: at(23, 11),
          lastSuccessAtMs: at(23, 11),
        },
        removed: {
          baseline: { atMs: at(23, 11), total: 5, expiringSoon: 3, nearestExpiryMs: at(24, 12) },
          lastAttemptAtMs: at(23, 11),
          lastSuccessAtMs: at(23, 11),
        },
      },
      buckets: [
        { dayStartMs: today, accountId: 'a', spent: 2, granted: 0, expired: 0, unknown: 0, samples: 1 },
        { dayStartMs: today, accountId: 'removed', spent: 7, granted: 0, expired: 0, unknown: 0, samples: 1 },
      ],
    }
    const base = usageOf(ledger, { lowBalanceThreshold: 8, expiryReminder: true })
    const usage = {
      ...base,
      accounts: [{ id: 'a', accountName: '账号甲', source: 'vault', selected: true }],
      pool: {
        accounts: [
          { accountId: 'a', accountName: '账号甲', current: true, member: true, credits: 10 },
        ],
      },
      credits: { total: 10, packages: [] },
    } as unknown as QoderWebUsage
    await render(usage)

    // Only the existing account counts: the removed baseline's 5 must not be added.
    expect(summaryTexts()[0]).toContain('10')
    expect(summaryTexts()[0]).not.toContain('15')
    // Its low balance / expiry baseline must not fire live alerts.
    expect(container.querySelector('.dsm-qoder-credit-alerts')).toBeNull()
    // The removed account's history stays in the table, with no current balance.
    const rows = Array.from(container.querySelectorAll('.dsm-qoder-credit-table tbody tr'))
    const removedRow = rows.find(row => (row.textContent ?? '').includes('未知账号'))
    expect(removedRow).toBeDefined()
    const cells = Array.from(removedRow!.querySelectorAll('td')).map(cell => cell.textContent ?? '')
    expect(cells[0]).toContain('未知账号')
    expect(cells[1]).toBe('—')
    expect(cells[2]).toContain('7')
    expect(removedRow!.className).toContain('dsm-qoder-credit-row-removed')
    // The current account's balance and history are intact.
    const liveRow = rows.find(row => (row.textContent ?? '').includes('账号甲'))
    expect(liveRow?.textContent).toContain('10')
    expect(liveRow?.textContent).toContain('2')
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

describe('CreditUsagePanel · 自定义日期范围', () => {
  function usageWithConversation(ledger: QoderCreditLedger = ledgerWith(), alerts: Partial<QoderCreditAlerts> = {}): QoderWebUsage {
    const base = usageOf(ledger, alerts)
    if (base.status !== 'signed-in') throw new Error('expected signed-in')
    const summary: QoderConversationCreditSummary = {
      estimatedCredits: 12,
      unattributedSpent: 0,
      totalMeasuredSpent: 12,
      conversations: 1,
      turns: 1,
      pendingTurns: 0,
      unmeasuredTurns: 0,
      inputTokens: 100,
      outputTokens: 20,
      rows: [{
        sessionId: 'sess-custom-range-1234',
        title: '自定义范围对话',
        firstAtMs: at(23, 9),
        lastAtMs: at(23, 9),
        turns: 1,
        inputTokens: 100,
        outputTokens: 20,
        cachedTokens: 0,
        estimatedCredits: 12,
        accountIds: ['a'],
        primaryModelKey: 'qoder-model-pro',
        turnsDetail: [],
      }],
    }
    return {
      ...base,
      creditUsage: {
        ...base.creditUsage!,
        conversation: {
          byPeriod: { today: summary, '7d': summary, '30d': summary },
          days: [{ ...summary, dayStartMs: today }],
        },
      },
    } as unknown as QoderWebUsage
  }

  it('accepts the full 30-local-day window and maps date inputs to local natural days', async () => {
    const earliestDay = addTestDays(today, -29)
    const ledger: QoderCreditLedger = {
      version: 1,
      accounts: { a: { baseline: { atMs: at(23, 11), total: 120, expiringSoon: 0 }, lastSuccessAtMs: at(23, 11) } },
      buckets: [
        { dayStartMs: earliestDay, accountId: 'a', spent: 42, granted: 0, expired: 0, unknown: 0, samples: 1 },
        { dayStartMs: today, accountId: 'a', spent: 8, granted: 0, expired: 0, unknown: 0, samples: 1 },
        { dayStartMs: addTestDays(today, -30), accountId: 'a', spent: 99, granted: 0, expired: 0, unknown: 0, samples: 1 },
        { dayStartMs: addTestDays(today, -1), accountId: 'a', spent: 23, granted: 0, expired: 0, unknown: 0, samples: 1 },
      ],
    }
    await render(usageWithConversation(ledger))
    await clickPeriod('自定义')
    const [fromInput, toInput] = customDateInputs()
    expect(fromInput.min).toBe(dayInputOf(-29))
    expect(fromInput.max).toBe(dayInputOf(0))
    expect(toInput.min).toBe(dayInputOf(-6))
    expect(toInput.max).toBe(dayInputOf(0))

    await setCustomRange(dayInputOf(-29), dayInputOf(0))
    expect(container.textContent).not.toContain('请选择有效的起止日期')
    // 42 + 8 + 23（昨日）；今日之前第 30 天的 99 不在可查询窗口内。
    expect(summaryTexts()[2]).toContain('73')
    expect(container.querySelectorAll('.dsm-qoder-credit-table tbody tr').length).toBeGreaterThan(0)
    expect(container.querySelector('.dsm-qoder-credit-days')).not.toBeNull()

    // 页面右侧/左侧的日期字符串按本地自然日解析，而不是 UTC 零点。
    await setCustomRange(dayInputOf(-1), dayInputOf(-1))
    expect(container.textContent).not.toContain('请选择有效的起止日期')
    expect(summaryTexts()[2]).toContain('23')

    // 再早一天就超出 30 个本地自然日的可查询范围。
    await setCustomRange(dayInputOf(-30), dayInputOf(0))
    expect(container.textContent).toContain('请选择有效的起止日期')
    expect(summaryTexts()[2]).toContain('—')
    expect(container.querySelector('.dsm-qoder-credit-breakdown')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-table')).toBeNull()
  })

  it('hides every period-dependent section for an invalid range while keeping balance, last-good and alerts', async () => {
    await render(usageWithConversation(ledgerWith(), { lowBalanceThreshold: 500, expiryReminder: true }))
    await clickPeriod('自定义')
    expect(container.querySelector('.dsm-qoder-credit-breakdown')).not.toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-table')).not.toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-days')).not.toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-conv-list')).not.toBeNull()

    await setCustomRange('', '')
    expect(container.textContent).toContain('请选择有效的起止日期')
    expect(container.querySelector('.dsm-qoder-credit-breakdown')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-table')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-days')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-empty')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-conv-card')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-conv-list')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-conv')?.textContent).toContain('请选择有效的起止日期')

    // 非周期信息保留。
    expect(summaryTexts()[0]).toContain('1,020')
    expect(summaryTexts()[1]).toContain('最近成功读数')
    expect(summaryTexts()[2]).toContain('—')
    expect(summaryTexts()[2]).not.toContain('按余额差估算')
    expect(summaryTexts()[2]).not.toContain('该周期无采样记录')
    expect(container.querySelector('.dsm-qoder-credit-alerts')?.textContent).toContain('账号甲')
  })

  it('does not show the empty state for an invalid range when there is no history', async () => {
    await render(usageWithConversation(EMPTY_LEDGER))
    await clickPeriod('自定义')
    await setCustomRange(dayInputOf(0), dayInputOf(-1))
    expect(container.textContent).toContain('请选择有效的起止日期')
    expect(container.querySelector('.dsm-qoder-credit-empty')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-table')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-conv-list')).toBeNull()
    expect(summaryTexts()[2]).toContain('—')
  })

  it.each([
    ['reversed', 'dayOffset:0', 'dayOffset:-1'],
    ['empty start', '', 'dayOffset:0'],
    ['empty end', 'dayOffset:-6', ''],
    ['impossible calendar date', '2026-02-30', 'dayOffset:0'],
    ['malformed date', '2026-13-40', 'dayOffset:0'],
    ['before the retention window', 'dayOffset:-30', 'dayOffset:0'],
    ['future end date', 'dayOffset:0', 'dayOffset:1'],
    ['oversized multi-decade range', '2000-01-01', '2099-12-31'],
  ])('rejects invalid custom range (%s) without rendering period data', async (_name, fromSpec, toSpec) => {
    const resolve = (spec: string): string => spec.startsWith('dayOffset:') ? dayInputOf(Number(spec.slice('dayOffset:'.length))) : spec
    await render(usageWithConversation(ledgerWith()))
    await clickPeriod('自定义')
    expect(container.querySelector('.dsm-qoder-credit-breakdown')).not.toBeNull()

    await setCustomRange(resolve(fromSpec), resolve(toSpec))
    expect(container.textContent).toContain('请选择有效的起止日期')
    expect(container.querySelector('.dsm-qoder-credit-breakdown')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-table')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-days')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-empty')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-conv-card')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-conv-list')).toBeNull()
    expect(container.querySelector('.dsm-qoder-credit-conv')?.textContent).toContain('请选择有效的起止日期')
    expect(summaryTexts()[2]).toContain('—')
    expect(summaryTexts()[2]).not.toContain('按余额差估算')
  })
})

describe('CreditUsagePanel · 按对话统计', () => {
  function convSummary(rows: QoderConversationCreditSummary['rows'], overrides: Partial<QoderConversationCreditSummary> = {}): QoderConversationCreditSummary {
    const estimatedCredits = rows.reduce((sum, row) => sum + row.estimatedCredits, 0)
    return {
      estimatedCredits,
      unattributedSpent: 0,
      totalMeasuredSpent: estimatedCredits,
      conversations: rows.filter(row => row.sessionId !== '__unassigned__').length,
      turns: rows.reduce((sum, row) => sum + row.turns, 0),
      pendingTurns: 0,
      unmeasuredTurns: 0,
      inputTokens: rows.reduce((sum, row) => sum + row.inputTokens, 0),
      outputTokens: rows.reduce((sum, row) => sum + row.outputTokens, 0),
      rows,
      ...overrides,
    }
  }

  function usageWithConversation(conversation: unknown): QoderWebUsage {
    const base = usageOf(ledgerWith())
    if (base.status !== 'signed-in') throw new Error('expected signed-in')
    return {
      ...base,
      creditUsage: {
        ...base.creditUsage!,
        ...(conversation === undefined ? {} : { conversation }),
      },
    } as unknown as QoderWebUsage
  }

  const rows: QoderConversationStat[] = [
    {
      sessionId: 'sess-abcdef1234567890',
      title: '重构积分面板',
      firstAtMs: at(23, 9),
      lastAtMs: at(23, 11),
      turns: 2,
      inputTokens: 1200,
      outputTokens: 300,
      cachedTokens: 200,
      estimatedCredits: 12.34,
      accountIds: ['a'],
      primaryModelKey: 'qoder-model-pro',
      turnsDetail: [
        { key: 't2', atMs: at(23, 11), accountId: 'a', modelKey: 'qoder-model-pro', inputTokens: 700, outputTokens: 200, estimatedCredits: 0, weight: 10, pending: true },
        { key: 't1', atMs: at(23, 9), accountId: 'a', modelKey: 'qoder-model-pro', inputTokens: 500, outputTokens: 100, estimatedCredits: 12.34, weight: 20 },
      ],
    },
    {
      sessionId: 'untitle-session-98765432',
      firstAtMs: at(23, 8),
      lastAtMs: at(23, 10),
      turns: 1,
      inputTokens: 400,
      outputTokens: 100,
      cachedTokens: 0,
      estimatedCredits: 5.67,
      accountIds: ['a'],
      primaryModelKey: 'qoder-model-lite',
      turnsDetail: [
        { key: 't3', atMs: at(23, 10), accountId: 'a', modelKey: 'qoder-model-lite', inputTokens: 400, outputTokens: 100, estimatedCredits: 5.67, weight: 8 },
      ],
    },
    {
      sessionId: '__unassigned__',
      firstAtMs: at(23, 7),
      lastAtMs: at(23, 7),
      turns: 1,
      inputTokens: 100,
      outputTokens: 20,
      cachedTokens: 0,
      estimatedCredits: 1.25,
      accountIds: ['b'],
      primaryModelKey: 'qoder-model-lite',
      turnsDetail: [
        { key: 't4', atMs: at(23, 7), accountId: 'b', modelKey: 'qoder-model-lite', inputTokens: 100, outputTokens: 20, estimatedCredits: 1.25, weight: 3 },
      ],
    },
  ]

  it('renders conversation rows, titles, id suffix for untitled rows and byPeriod totals', async () => {
    const todaySummary = convSummary(rows, { unattributedSpent: 2.5, totalMeasuredSpent: 22.26, pendingTurns: 1 })
    const sevenDaySummary = convSummary([rows[1]!], { estimatedCredits: 88.8, totalMeasuredSpent: 88.8 })
    await render(usageWithConversation({
      ...todaySummary,
      byPeriod: { today: todaySummary, '7d': sevenDaySummary, '30d': convSummary([]) },
    }))

    const section = container.querySelector('.dsm-qoder-credit-conv')!
    expect(section).not.toBeNull()
    expect(section.textContent).toContain('按对话统计')
    expect(section.textContent).toContain('真实余额减少')
    expect(section.textContent).toContain('重构积分面板')
    expect(section.textContent).toContain('98765432')
    expect(section.textContent).not.toContain('untitle-session-98765432')
    expect(section.textContent).toContain('非对话直连请求')
    expect(section.textContent).toContain('12.34')
    expect(section.textContent).toContain('未归属扣减')
    expect(section.textContent).toContain('1 次最新调用待余额刷新后结算')

    // 切到近 7 天：联动使用 byPeriod['7d']
    const sevenDays = Array.from(container.querySelectorAll('.dsm-qoder-credit-period-btn'))
      .find(button => button.textContent === '近 7 天')!
    await act(async () => { sevenDays.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(section.textContent).not.toContain('重构积分面板')
    expect(section.textContent).toContain('88.8')
  })

  it('expands a conversation to show turnsDetail and marks pending turns as 待结算', async () => {
    const todaySummary = convSummary(rows, { pendingTurns: 1 })
    await render(usageWithConversation({ ...todaySummary, byPeriod: { today: todaySummary, '7d': todaySummary, '30d': todaySummary } }))
    const detail = container.querySelector('.dsm-qoder-credit-conv-row') as HTMLDetailsElement
    expect(detail.open).toBe(false)
    expect(detail.textContent).toContain('待结算')
    const summaryEl = detail.querySelector('summary')!
    await act(async () => { summaryEl.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(detail.open).toBe(true)
    const turns = Array.from(detail.querySelectorAll('.dsm-qoder-credit-conv-turn'))
    expect(turns).toHaveLength(2)
    expect(turns[0]!.textContent).toContain('待结算')
    expect(turns[0]!.textContent).toContain('qoder-model-pro')
    expect(turns[1]!.textContent).toContain('12.34')
  })

  it('shows a friendly empty state for missing data or empty rows', async () => {
    await render(usageWithConversation(undefined))
    expect(container.querySelector('.dsm-qoder-credit-conv')?.textContent).toContain('当前周期内暂无模型调用记录')

    const emptySummary = convSummary([])
    await render(usageWithConversation({ byPeriod: { today: emptySummary, '7d': emptySummary, '30d': emptySummary }, days: [] }))
    expect(container.querySelector('.dsm-qoder-credit-conv')?.textContent).toContain('当前周期内暂无模型调用记录')
  })

  it('sums complete day summaries for custom dates instead of recomputing from capped detail', async () => {
    const detail = Array.from({ length: 50 }, (_, i) => ({
      key: `detail-${i}`, atMs: at(23, 11) - i * 1000, accountId: 'a', modelKey: 'qoder-model-pro',
      inputTokens: 1000, outputTokens: 50, cachedTokens: 0, estimatedCredits: 10, weight: 100,
    }))
    const many: QoderConversationStat = {
      sessionId: 's-many', title: '密集对话', firstAtMs: at(23, 0), lastAtMs: at(23, 11), turns: 51,
      inputTokens: 51_000, outputTokens: 2550, cachedTokens: 0, estimatedCredits: 510,
      accountIds: ['a'], primaryModelKey: 'qoder-model-pro', turnsDetail: detail,
    }
    const todaySummary = convSummary([many], { estimatedCredits: 510, totalMeasuredSpent: 510, turns: 51 })
    const todayDay: QoderConversationCreditDaySummary = { ...todaySummary, dayStartMs: today }
    await render(usageWithConversation({
      byPeriod: { today: todaySummary, '7d': convSummary([...rows, many]), '30d': convSummary([...rows, many]) },
      days: [todayDay],
    }))
    const cards = (): string[] => Array.from(container.querySelectorAll('.dsm-qoder-credit-conv-card b')).map(node => node.textContent ?? '')
    expect(cards()).toEqual(['1', '51', '510.0'])
    const custom = Array.from(container.querySelectorAll('.dsm-qoder-credit-period-btn'))
      .find(button => button.textContent === '自定义')!
    await act(async () => { custom.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    // 今日仍显示 51 次 / 510 分；明细只有最近 50 条，并明确说明截断。
    expect(cards()).toEqual(['1', '51', '510.0'])
    expect(container.querySelectorAll('.dsm-qoder-credit-conv-turn')).toHaveLength(50)
    expect(container.querySelector('.dsm-qoder-credit-conv')?.textContent).toContain('仅显示最近 50 条，共 51 次调用')
    expect(container.querySelector('.dsm-qoder-credit-conv')?.textContent).toContain('自定义周期累加完整的本地日汇总')
  })

  it('shows unmeasured turns explicitly instead of calling them pending or free', async () => {
    const turn = {
      key: 'unmeasured-1', atMs: at(23, 9), accountId: 'a', modelKey: 'qoder-model-pro',
      inputTokens: 1000, outputTokens: 50, estimatedCredits: 0, weight: 100, unmeasured: true as const,
    }
    const row: QoderConversationStat = { ...rows[0]!, turns: 1, estimatedCredits: 0, turnsDetail: [turn] }
    const summary = convSummary([row], { pendingTurns: 0, unmeasuredTurns: 1 })
    await render(usageWithConversation({ byPeriod: { today: summary, '7d': summary, '30d': summary }, days: [{ ...summary, dayStartMs: today }] }))
    const section = container.querySelector('.dsm-qoder-credit-conv')!
    expect(section.textContent).toContain('1 次调用的窗口无法可靠计量')
    expect(section.textContent).toContain('未计量')
    expect(section.querySelector('.dsm-qoder-credit-conv-list')?.textContent).not.toContain('待结算')
  })

  it('hides conversation statistics when the custom date range is invalid', async () => {
    const summary = convSummary(rows)
    await render(usageWithConversation({
      byPeriod: { today: summary, '7d': summary, '30d': summary },
      days: [{ ...summary, dayStartMs: today }],
    }))
    const custom = Array.from(container.querySelectorAll('.dsm-qoder-credit-period-btn'))
      .find(button => button.textContent === '自定义')!
    await act(async () => { custom.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    const input = container.querySelector<HTMLInputElement>('.dsm-qoder-credit-custom input[type="date"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const section = container.querySelector('.dsm-qoder-credit-conv')!
    expect(section.textContent).toContain('请选择有效的起止日期')
    expect(section.querySelector('.dsm-qoder-credit-conv-list')).toBeNull()
    expect(section.textContent).not.toContain('重构积分面板')
  })

  it('keeps en and zh creditUsage.conv* keys symmetric with identical placeholders', () => {
    const enKeys = Object.keys(en).filter(key => key.startsWith('creditUsage.conv')).sort()
    const zhKeys = Object.keys(zh).filter(key => key.startsWith('creditUsage.conv')).sort()
    expect(enKeys.length).toBeGreaterThan(0)
    expect(enKeys).toEqual(zhKeys)
    const placeholders = (text: string): string[] => (text.match(/\{\w+\}/g) ?? []).sort()
    for (const key of enKeys) {
      expect(placeholders(en[key as keyof typeof en])).toEqual(placeholders(zh[key as keyof typeof zh]))
    }
  })
})

describe('CreditUsagePanel · 周期主模型一致性', () => {
  function makeRow(overrides: Partial<QoderConversationStat> & Pick<QoderConversationStat, 'turns' | 'estimatedCredits' | 'primaryModelKey'>): QoderConversationStat {
    return {
      sessionId: 'sess-period-mix',
      firstAtMs: today,
      lastAtMs: today,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      accountIds: ['a'],
      turnsDetail: [],
      ...overrides,
    }
  }

  function summaryFromRows(rows: QoderConversationStat[]): QoderConversationCreditSummary {
    const estimatedCredits = rows.reduce((sum, row) => sum + row.estimatedCredits, 0)
    return {
      estimatedCredits,
      unattributedSpent: 0,
      totalMeasuredSpent: estimatedCredits,
      conversations: rows.filter(row => row.sessionId !== '__unassigned__').length,
      turns: rows.reduce((sum, row) => sum + row.turns, 0),
      pendingTurns: 0,
      unmeasuredTurns: 0,
      inputTokens: rows.reduce((sum, row) => sum + row.inputTokens, 0),
      outputTokens: rows.reduce((sum, row) => sum + row.outputTokens, 0),
      rows,
    }
  }

  function usageWithConversationData(
    byPeriod: { today: QoderConversationCreditSummary, '7d': QoderConversationCreditSummary, '30d': QoderConversationCreditSummary },
    days: QoderConversationCreditDaySummary[],
  ): QoderWebUsage {
    const base = usageOf(ledgerWith())
    if (base.status !== 'signed-in') throw new Error('expected signed-in')
    return {
      ...base,
      creditUsage: { ...base.creditUsage!, conversation: { byPeriod, days } },
    } as unknown as QoderWebUsage
  }

  function detailTurns(modelKey: string, count: number, startMs: number): QoderConversationStat['turnsDetail'] {
    return Array.from({ length: count }, (_, index) => ({
      key: `${modelKey}-${startMs}-${index}`,
      atMs: startMs + index * 1000,
      accountId: 'a',
      modelKey,
      inputTokens: 100,
      outputTokens: 10,
      cachedTokens: 0,
      estimatedCredits: 1,
      weight: 10,
    }))
  }

  function convMetaText(): string {
    return container.querySelector('.dsm-qoder-credit-conv-list .dsm-qoder-credit-conv-meta')?.textContent ?? ''
  }

  function convCardValues(): string[] {
    return Array.from(container.querySelectorAll('.dsm-qoder-credit-conv-card b')).map(node => node.textContent ?? '')
  }

  it('uses range-wide model counts for custom dates, matching today/7d/30d presets across days', async () => {
    const yesterday = addTestDays(today, -1)
    const firstDayRow = makeRow({
      firstAtMs: at(22, 9),
      lastAtMs: at(22, 10),
      turns: 10,
      inputTokens: 1000,
      outputTokens: 100,
      estimatedCredits: 10,
      primaryModelKey: 'qoder-model-a',
      modelCounts: { 'qoder-model-a': 6, 'qoder-model-b': 4 },
      turnsDetail: detailTurns('qoder-model-a', 10, at(22, 9)),
    })
    const secondDayRow = makeRow({
      firstAtMs: at(23, 9),
      lastAtMs: at(23, 10),
      turns: 5,
      inputTokens: 500,
      outputTokens: 50,
      estimatedCredits: 5,
      primaryModelKey: 'qoder-model-b',
      modelCounts: { 'qoder-model-b': 5 },
      turnsDetail: detailTurns('qoder-model-b', 5, at(23, 9)),
    })
    const combinedRow = makeRow({
      firstAtMs: at(22, 9),
      lastAtMs: at(23, 10),
      turns: 15,
      inputTokens: 1500,
      outputTokens: 150,
      estimatedCredits: 15,
      primaryModelKey: 'qoder-model-b',
      modelCounts: { 'qoder-model-a': 6, 'qoder-model-b': 9 },
      turnsDetail: [...firstDayRow.turnsDetail, ...secondDayRow.turnsDetail],
    })
    const firstDaySummary = summaryFromRows([firstDayRow])
    const secondDaySummary = summaryFromRows([secondDayRow])
    const weekSummary = summaryFromRows([combinedRow])
    await render(usageWithConversationData(
      { today: secondDaySummary, '7d': weekSummary, '30d': weekSummary },
      [
        { ...firstDaySummary, dayStartMs: yesterday },
        { ...secondDaySummary, dayStartMs: today },
      ],
    ))

    expect(convMetaText()).toContain('qoder-model-b')
    expect(convCardValues()).toEqual(['1', '5', '5.0'])
    await clickPeriod('近 7 天')
    expect(convMetaText()).toContain('qoder-model-b')
    expect(convMetaText()).not.toContain('qoder-model-a')
    expect(convCardValues()).toEqual(['1', '15', '15.0'])
    await clickPeriod('近 30 天')
    expect(convMetaText()).toContain('qoder-model-b')
    expect(convCardValues()).toEqual(['1', '15', '15.0'])
    await clickPeriod('自定义')
    expect(container.textContent).not.toContain('请选择有效的起止日期')
    expect(convMetaText()).toContain('qoder-model-b')
    expect(convMetaText()).not.toContain('qoder-model-a')
    expect(convCardValues()).toEqual(['1', '15', '15.0'])
    expect(container.querySelector('.dsm-qoder-credit-conv')?.textContent).toContain('自定义周期累加完整的本地日汇总')
  })

  it('matches the host 7-day summary exactly when fed real host DTOs', async () => {
    const previousDay = addTestDays(today, -1)
    const openFirst = previousDay + 10 * 3_600_000
    const closeFirst = openFirst + 20 * 60_000
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, openFirst, new Map([['a', { total: 1000 }]]))
    let offset = 0
    for (const [modelKey, count] of [['qoder-model-a', 6], ['qoder-model-b', 4]] as const) {
      for (let index = 0; index < count; index++) {
        store = recordConversationRequestEvent(store, {
          id: `period-real-${offset++}`,
          atMs: openFirst + 60_000 + index * 1000,
          sessionId: 'sess-period-real',
          accountId: 'a',
          modelKey,
          inputTokens: 1000,
          outputTokens: 100,
          priceFactor: 1,
        })
      }
    }
    store = applyConversationBalanceSample(store, closeFirst, new Map([['a', { total: 990 }]]))
    const openSecond = today + 9 * 3_600_000
    const closeSecond = openSecond + 20 * 60_000
    store = applyConversationBalanceSample(store, openSecond, new Map([['a', { total: 990 }]]))
    for (let index = 0; index < 5; index++) {
      store = recordConversationRequestEvent(store, {
        id: `period-real-${offset++}`,
        atMs: openSecond + 60_000 + index * 1000,
        sessionId: 'sess-period-real',
        accountId: 'a',
        modelKey: 'qoder-model-b',
        inputTokens: 1000,
        outputTokens: 100,
        priceFactor: 1,
      })
    }
    store = applyConversationBalanceSample(store, closeSecond, new Map([['a', { total: 985 }]]))

    const rangeFrom = addTestDays(today, -6)
    const rangeTo = addTestDays(today, 1)
    const sevenDaySummary = summarizeConversationCredits(store, rangeFrom, rangeTo)
    const todaySummary = summarizeConversationCredits(store, today, rangeTo)
    const days = summarizeConversationCreditDays(store, rangeFrom, rangeTo)
    const base = usageOf(ledgerWith())
    if (base.status !== 'signed-in') throw new Error('expected signed-in')
    const usage = {
      ...base,
      creditUsage: {
        ...base.creditUsage!,
        conversation: {
          byPeriod: { today: todaySummary, '7d': sevenDaySummary, '30d': sevenDaySummary },
          days,
        },
      },
    } as unknown as QoderWebUsage

    await render(usage)
    await clickPeriod('近 7 天')
    const presetMeta = convMetaText()
    const presetCards = convCardValues()
    expect(presetMeta).toContain('qoder-model-b')
    expect(presetCards).toEqual(['1', '15', '15.0'])
    await clickPeriod('自定义')
    expect(convMetaText()).toBe(presetMeta)
    expect(convCardValues()).toEqual(presetCards)
  })

  it('keeps the host first-maximum tie rule when combining equal model counts across days', async () => {
    const yesterday = addTestDays(today, -1)
    const firstDayRow = makeRow({
      firstAtMs: at(22, 9),
      lastAtMs: at(22, 10),
      turns: 4,
      estimatedCredits: 4,
      primaryModelKey: 'qoder-model-a',
      modelCounts: { 'qoder-model-b': 1, 'qoder-model-a': 3 },
    })
    const secondDayRow = makeRow({
      firstAtMs: at(23, 9),
      lastAtMs: at(23, 10),
      turns: 4,
      estimatedCredits: 4,
      primaryModelKey: 'qoder-model-b',
      modelCounts: { 'qoder-model-b': 3, 'qoder-model-a': 1 },
    })
    const combinedRow = makeRow({
      firstAtMs: at(22, 9),
      lastAtMs: at(23, 10),
      turns: 8,
      estimatedCredits: 8,
      primaryModelKey: 'qoder-model-b',
      modelCounts: { 'qoder-model-b': 4, 'qoder-model-a': 4 },
    })
    const firstDaySummary = summaryFromRows([firstDayRow])
    const secondDaySummary = summaryFromRows([secondDayRow])
    const weekSummary = summaryFromRows([combinedRow])
    await render(usageWithConversationData(
      { today: secondDaySummary, '7d': weekSummary, '30d': weekSummary },
      [
        { ...firstDaySummary, dayStartMs: yesterday },
        { ...secondDaySummary, dayStartMs: today },
      ],
    ))
    await clickPeriod('自定义')
    expect(convMetaText()).toContain('qoder-model-b')
    expect(convMetaText()).not.toContain('qoder-model-a')
    expect(convCardValues()).toEqual(['1', '8', '8.0'])
  })

  it('selects the primary model from complete counts when daily detail is capped at 50', async () => {
    const yesterday = addTestDays(today, -1)
    const firstDayRow = makeRow({
      firstAtMs: at(22, 8),
      lastAtMs: at(22, 12),
      turns: 120,
      inputTokens: 12_000,
      outputTokens: 1200,
      estimatedCredits: 12,
      primaryModelKey: 'qoder-model-a',
      modelCounts: { 'qoder-model-a': 60, 'qoder-model-b': 60 },
      turnsDetail: detailTurns('qoder-model-a', 50, at(22, 11)),
    })
    const secondDayRow = makeRow({
      firstAtMs: at(23, 8),
      lastAtMs: at(23, 12),
      turns: 20,
      inputTokens: 2000,
      outputTokens: 200,
      estimatedCredits: 2,
      primaryModelKey: 'qoder-model-b',
      modelCounts: { 'qoder-model-b': 20 },
      turnsDetail: detailTurns('qoder-model-b', 20, at(23, 11)),
    })
    const combinedRow = makeRow({
      firstAtMs: at(22, 8),
      lastAtMs: at(23, 12),
      turns: 140,
      inputTokens: 14_000,
      outputTokens: 1400,
      estimatedCredits: 14,
      primaryModelKey: 'qoder-model-b',
      modelCounts: { 'qoder-model-a': 60, 'qoder-model-b': 80 },
      turnsDetail: [...firstDayRow.turnsDetail, ...secondDayRow.turnsDetail].slice(0, 50),
    })
    const firstDaySummary = summaryFromRows([firstDayRow])
    const secondDaySummary = summaryFromRows([secondDayRow])
    const weekSummary = summaryFromRows([combinedRow])
    await render(usageWithConversationData(
      { today: secondDaySummary, '7d': weekSummary, '30d': weekSummary },
      [
        { ...firstDaySummary, dayStartMs: yesterday },
        { ...secondDaySummary, dayStartMs: today },
      ],
    ))
    await clickPeriod('自定义')
    expect(convMetaText()).toContain('qoder-model-b')
    expect(convMetaText()).not.toContain('qoder-model-a')
    expect(convCardValues()).toEqual(['1', '140', '14.0'])
    expect(container.querySelector('.dsm-qoder-credit-conv')?.textContent).toContain('仅显示最近 50 条，共 140 次调用')
  })

  it('degrades to the old max-day fallback when an old host omits modelCounts', async () => {
    const yesterday = addTestDays(today, -1)
    const firstDayRow = makeRow({
      firstAtMs: at(22, 9),
      lastAtMs: at(22, 10),
      turns: 10,
      estimatedCredits: 10,
      primaryModelKey: 'qoder-model-a',
    })
    const secondDayRow = makeRow({
      firstAtMs: at(23, 9),
      lastAtMs: at(23, 10),
      turns: 5,
      estimatedCredits: 5,
      primaryModelKey: 'qoder-model-b',
    })
    const firstDaySummary = summaryFromRows([firstDayRow])
    const secondDaySummary = summaryFromRows([secondDayRow])
    await render(usageWithConversationData(
      { today: secondDaySummary, '7d': summaryFromRows([makeRow({
        turns: 15,
        estimatedCredits: 15,
        primaryModelKey: 'qoder-model-b',
      })]), '30d': summaryFromRows([]) },
      [
        { ...firstDaySummary, dayStartMs: yesterday },
        { ...secondDaySummary, dayStartMs: today },
      ],
    ))
    await clickPeriod('自定义')
    // 老宿主没有完整 modelCounts，只能沿用旧版“最大单日 turns”的降级选择。
    expect(convMetaText()).toContain('qoder-model-a')
    expect(convCardValues()).toEqual(['1', '15', '15.0'])
  })

  it('keeps empty day summaries and missing model data safe in custom ranges', async () => {
    const emptySummary = summaryFromRows([])
    const emptyModelRow = makeRow({
      firstAtMs: at(22, 9),
      lastAtMs: at(22, 9),
      turns: 0,
      estimatedCredits: 0,
      primaryModelKey: '',
      modelCounts: {},
    })
    await render(usageWithConversationData(
      { today: emptySummary, '7d': emptySummary, '30d': emptySummary },
      [{ ...summaryFromRows([emptyModelRow]), dayStartMs: addTestDays(today, -1) }],
    ))
    await clickPeriod('自定义')
    expect(convMetaText()).not.toContain(' · ')
    expect(container.querySelector('.dsm-qoder-credit-conv')?.textContent).not.toContain('undefined')

    await render(usageWithConversationData(
      { today: emptySummary, '7d': emptySummary, '30d': emptySummary },
      [
        { ...emptySummary, dayStartMs: addTestDays(today, -1) },
        { ...emptySummary, dayStartMs: today },
      ],
    ))
    await clickPeriod('自定义')
    expect(container.querySelector('.dsm-qoder-credit-conv')?.textContent).toContain('当前周期内暂无模型调用记录')
  })
})
