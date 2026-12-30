// @vitest-environment jsdom
/**
 * CreditUsagePanel 的按需历史加载回归：
 * - 轻量 /usage 到了就先画余额与账本，历史只由面板在挂载后单独请求；
 * - 已有内联 conversation 的旧测试/旧调用保持兼容、不再请求；
 * - 失败、切区、卸载与并发迟到应答都不污染画面；
 * - 重读按钮与 usage 更新后重新取到最新历史。
 */
import React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CreditUsagePanel } from '../src/client/CreditUsage.tsx'
import { zh } from '../src/client/locales.ts'
import { localDayStartMs, type QoderCreditAlerts, type QoderCreditLedger } from '../src/credit-ledger.ts'
import type {
  QoderConversationCreditDaySummary,
  QoderConversationCreditSummary,
  QoderConversationStat,
} from '../src/conversation-credit.ts'
import { QODER_CREDIT_USAGE_PATH, type QoderWebCreditUsage, type QoderWebRegion, type QoderWebUsage } from '../src/status-paths.ts'

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const t = ((key: string, params?: Record<string, unknown>): string => {
  const raw = (zh as Record<string, string>)[key] ?? key
  return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}) as never

const at = (day: number, hour = 12, minute = 0): number => new Date(2026, 11, day, hour, minute, 0, 0).getTime()
const today = localDayStartMs(at(23))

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
    },
    buckets: [
      { dayStartMs: today, accountId: 'a', spent: 50, granted: 0, expired: 0, unknown: 0, samples: 2 },
    ],
  }
}

function usageOf(region: QoderWebRegion = 'cn'): QoderWebUsage {
  return {
    status: 'signed-in',
    accountId: 'a',
    accountName: '账号甲',
    region,
    enabled: true,
    selectionExplicit: true,
    accounts: [{ id: 'a', accountName: '账号甲', source: 'vault', selected: true }],
    models: [],
    enabledModelKeys: [],
    offModelKeys: [],
    imageModelKeys: [],
    imageSelectionSaved: false,
    credits: { total: 120, expiringSoon: 40, nearestExpiryMs: at(24, 12), packages: [] },
    creditsAtMs: at(23, 11),
    creditUsage: {
      ledger: ledgerWith(),
      alerts: { lowBalanceThreshold: 0, expiryReminder: true } as QoderCreditAlerts,
    },
  } as unknown as QoderWebUsage
}

function rowOf(sessionId: string, title: string, estimatedCredits: number): QoderConversationStat {
  const atMs = at(23, 10)
  return {
    sessionId,
    title,
    firstAtMs: atMs,
    lastAtMs: atMs,
    turns: 1,
    inputTokens: 1000,
    outputTokens: 100,
    cachedTokens: 0,
    estimatedCredits,
    accountIds: ['a'],
    primaryModelKey: 'qoder-model-pro',
    modelCounts: { 'qoder-model-pro': 1 },
    turnsDetail: [{
      key: `turn-${sessionId}`,
      atMs,
      accountId: 'a',
      modelKey: 'qoder-model-pro',
      inputTokens: 1000,
      outputTokens: 100,
      cachedTokens: 0,
      estimatedCredits,
      weight: 100,
    }],
  }
}

function summaryOf(rows: QoderConversationStat[]): QoderConversationCreditSummary {
  const estimatedCredits = rows.reduce((sum, row) => sum + row.estimatedCredits, 0)
  return {
    estimatedCredits,
    unattributedSpent: 0,
    totalMeasuredSpent: estimatedCredits,
    conversations: rows.length,
    turns: rows.reduce((sum, row) => sum + row.turns, 0),
    pendingTurns: 0,
    unmeasuredTurns: 0,
    inputTokens: rows.reduce((sum, row) => sum + row.inputTokens, 0),
    outputTokens: rows.reduce((sum, row) => sum + row.outputTokens, 0),
    rows,
  }
}

function conversationOf(rows: QoderConversationStat[], dayRows: Array<{ dayStartMs: number, rows: QoderConversationStat[] }> = [{ dayStartMs: today, rows }]): NonNullable<QoderWebCreditUsage['conversation']> {
  const summary = summaryOf(rows)
  return {
    byPeriod: { today: summary, '7d': summary, '30d': summary },
    days: dayRows.map(day => ({ ...summaryOf(day.rows), dayStartMs: day.dayStartMs })) as QoderConversationCreditDaySummary[],
  }
}

interface PendingCall {
  url: string
  init: RequestInit | undefined
  resolve: (body: unknown, options?: { ok?: boolean, status?: number }) => void
}

function gatedFetch(): { calls: PendingCall[], fetchMock: ReturnType<typeof vi.fn> } {
  const calls: PendingCall[] = []
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolveResponse) => {
    let settled = false
    calls.push({
      url: String(input),
      init,
      resolve: (body, options) => {
        if (settled) return
        settled = true
        resolveResponse({
          ok: options?.ok ?? true,
          status: options?.status ?? 200,
          json: async () => body,
        } as Response)
      },
    })
  }))
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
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
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function render(usage: QoderWebUsage | undefined, overrides: Record<string, unknown> = {}): Promise<void> {
  await act(async () => {
    root.render(React.createElement(CreditUsagePanel, {
      t,
      region: 'cn',
      canWrite: true,
      refreshing: false,
      onRefresh: async () => {},
      onSaveAlerts: async () => {},
      nowMs: at(23, 12),
      usage,
      ...overrides,
    } as never))
  })
}

function convSection(): HTMLElement {
  const section = container.querySelector<HTMLElement>('.dsm-qoder-credit-conv')
  if (section === null) throw new Error('conversation section not rendered')
  return section
}

function summaryText(): string {
  return Array.from(container.querySelectorAll('.dsm-qoder-credit-summary > div')).map(node => node.textContent ?? '').join('|')
}

describe('CreditUsagePanel · 按需历史', () => {
  it('shows lightweight balances immediately and fetches history on mount only when conversation is absent', async () => {
    const gate = gatedFetch()
    await render(usageOf('cn'))

    expect(summaryText()).toContain('120')
    expect(summaryText()).toContain('50')
    expect(container.querySelectorAll('.dsm-qoder-credit-conv-row')).toHaveLength(0)
    expect(gate.fetchMock).toHaveBeenCalledTimes(1)
    const request = gate.calls[0]!
    expect(request.url).toBe(`${QODER_CREDIT_USAGE_PATH}?region=cn`)
    expect(request.init?.credentials).toBe('same-origin')
    expect(request.init?.headers).toMatchObject({ accept: 'application/json' })
    expect(request.init?.signal).toBeInstanceOf(AbortSignal)
    expect(request.init?.signal?.aborted).toBe(false)

    const conversation = conversationOf([
      rowOf('sess-remote-alpha', '按需历史对话', 12),
      rowOf('sess-remote-beta', '另一段历史', 3.5),
    ], [
      { dayStartMs: today, rows: [rowOf('sess-remote-alpha', '按需历史对话', 12), rowOf('sess-remote-beta', '另一段历史', 3.5)] },
    ])
    await act(async () => {
      request.resolve({ conversation })
      await Promise.resolve()
    })
    await flush()
    expect(convSection().textContent).toContain('按需历史对话')
    expect(convSection().textContent).toContain('另一段历史')
    expect(convSection().textContent).toContain('12.0')
    expect(convSection().querySelectorAll('.dsm-qoder-credit-conv-row')).toHaveLength(2)
  })

  it('keeps using an inline conversation payload without requesting history', async () => {
    const gate = gatedFetch()
    const usage = usageOf('cn')
    if (usage.status !== 'signed-in') throw new Error('expected signed-in')
    const inline = {
      ...usage,
      creditUsage: {
        ...usage.creditUsage!,
        conversation: conversationOf([rowOf('sess-inline', '内联对话', 7)]),
      },
    } as QoderWebUsage
    await render(inline)
    expect(gate.fetchMock).not.toHaveBeenCalled()
    expect(convSection().textContent).toContain('内联对话')
    expect(convSection().textContent).toContain('7.0')
  })

  it('keeps balances visible and degrades gracefully when the history request fails', async () => {
    const gate = gatedFetch()
    await render(usageOf('cn'))
    expect(gate.calls).toHaveLength(1)
    await act(async () => {
      gate.calls[0]!.resolve({ error: 'history unavailable' }, { ok: false, status: 500 })
      await Promise.resolve()
    })
    await flush()
    expect(summaryText()).toContain('120')
    expect(summaryText()).toContain('50')
    expect(convSection().textContent).toContain('当前周期内暂无模型调用记录')
    expect(container.querySelectorAll('.dsm-qoder-credit-conv-row')).toHaveLength(0)
  })

  it('aborts stale requests on region change and ignores late responses from the previous region', async () => {
    const gate = gatedFetch()
    await render(usageOf('cn'), { region: 'cn' })
    expect(gate.calls).toHaveLength(1)
    const cnRequest = gate.calls[0]!
    expect(cnRequest.url).toContain('region=cn')

    await render(usageOf('global'), { region: 'global' })
    await flush()
    expect(gate.calls).toHaveLength(2)
    const globalRequest = gate.calls[1]!
    expect(globalRequest.url).toContain('region=global')
    expect(cnRequest.init?.signal?.aborted).toBe(true)

    await act(async () => {
      globalRequest.resolve({ conversation: conversationOf([rowOf('sess-global', 'Global 对话', 9)]) })
      await Promise.resolve()
    })
    await flush()
    expect(convSection().textContent).toContain('Global 对话')

    await act(async () => {
      cnRequest.resolve({ conversation: conversationOf([rowOf('sess-cn', '迟到的 CN 对话', 8)]) })
      await Promise.resolve()
    })
    await flush()
    expect(convSection().textContent).toContain('Global 对话')
    expect(convSection().textContent).not.toContain('迟到的 CN 对话')
  })

  it('aborts the history request on unmount and ignores its late response', async () => {
    const gate = gatedFetch()
    await render(usageOf('cn'))
    const request = gate.calls[0]!
    expect(request.init?.signal?.aborted).toBe(false)
    await act(async () => { root.unmount() })
    expect(request.init?.signal?.aborted).toBe(true)
    await act(async () => {
      request.resolve({ conversation: conversationOf([rowOf('sess-late', '卸载后迟到', 1)]) })
      await Promise.resolve()
    })
    expect(container.textContent).toBe('')
    // afterEach 还会 unmount 一次；重新挂一个空根避免重复卸载的噪音。
    root = createRoot(container)
  })

  it('re-fetches history after the reload button and after a usage prop update', async () => {
    const gate = gatedFetch()
    const onRefresh = vi.fn(async () => {})
    await render(usageOf('cn'), { onRefresh })
    await act(async () => {
      gate.calls[0]!.resolve({ conversation: conversationOf([rowOf('sess-first', '第一次历史', 1)]) })
      await Promise.resolve()
    })
    await flush()
    expect(convSection().textContent).toContain('第一次历史')

    const reload = container.querySelector<HTMLButtonElement>('.dsm-qoder-credit-usage-reload')!
    await act(async () => {
      reload.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await Promise.resolve()
    })
    await flush()
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(gate.calls).toHaveLength(2)
    await act(async () => {
      gate.calls[1]!.resolve({ conversation: conversationOf([rowOf('sess-second', '刷新后的历史', 2)]) })
      await Promise.resolve()
    })
    await flush()
    expect(convSection().textContent).toContain('刷新后的历史')
    expect(convSection().textContent).not.toContain('第一次历史')

    const updated = usageOf('cn')
    if (updated.status !== 'signed-in') throw new Error('expected signed-in')
    updated.creditsAtMs = at(23, 12)
    await render(updated, { onRefresh })
    await flush()
    expect(gate.calls).toHaveLength(3)
    await act(async () => {
      gate.calls[2]!.resolve({ conversation: conversationOf([rowOf('sess-third', 'usage 更新后的历史', 3)]) })
      await Promise.resolve()
    })
    await flush()
    expect(convSection().textContent).toContain('usage 更新后的历史')
    expect(convSection().textContent).not.toContain('刷新后的历史')
  })

  it('keeps hook order stable when usage arrives after an empty first render', async () => {
    const gate = gatedFetch()
    await render(undefined)
    expect(gate.fetchMock).not.toHaveBeenCalled()
    await render(usageOf('cn'))
    await flush()
    expect(gate.calls).toHaveLength(1)
    await act(async () => {
      gate.calls[0]!.resolve({ conversation: conversationOf([rowOf('sess-later', '稍后到达的对话', 4)]) })
      await Promise.resolve()
    })
    await flush()
    expect(convSection().textContent).toContain('稍后到达的对话')
  })
})
