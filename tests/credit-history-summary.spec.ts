import { describe, expect, it, vi } from 'vitest'
import {
  applyConversationBalanceSample,
  buildConversationCreditReport,
  createConversationCreditReportCache,
  emptyConversationCreditStore,
  recordConversationRequestEvent,
  summarizeConversationCreditDays,
  summarizeConversationCredits,
  summarizeConversationCreditWindows,
  withConversationCreditTitles,
  type QoderConversationCreditDaySummary,
  type QoderConversationCreditReport,
  type QoderConversationCreditStore,
  type QoderConversationCreditSummary,
} from '../src/conversation-credit.ts'
import { localDayStartMs } from '../src/credit-ledger.ts'

const NOW = new Date(2026, 11, 23, 12, 0, 0).getTime()

function at(offsetDays: number, hour = 0, minute = 0): number {
  return new Date(2026, 11, 23 + offsetDays, hour, minute, 0, 0).getTime()
}

function nextDayStart(dayStartMs: number): number {
  const date = new Date(dayStartMs)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime()
}

function currentStore(): QoderConversationCreditStore {
  let store = emptyConversationCreditStore()
  let total = 1000
  const event = (
    id: string,
    atMs: number,
    sessionId: string | undefined,
    modelKey: string,
    extra: Record<string, unknown> = {},
  ): void => {
    store = recordConversationRequestEvent(store, {
      id,
      atMs,
      ...(sessionId === undefined ? {} : { sessionId }),
      accountId: 'acct-a',
      modelKey,
      inputTokens: 1000,
      outputTokens: 100,
      priceFactor: 1,
      ...extra,
    } as never)
  }

  store = applyConversationBalanceSample(store, at(-20, 9), new Map([['acct-a', { total }]]))
  event('evt-1', at(-20, 9, 5), 'sess-shared', 'model-a')
  event('evt-2', at(-20, 9, 6), 'sess-other', 'model-b', { inputTokens: 800, cachedTokens: 200, priceFactor: 0.5 })
  total -= 50
  store = applyConversationBalanceSample(store, at(-20, 9, 10), new Map([['acct-a', { total }]]))

  store = applyConversationBalanceSample(store, at(-10, 9), new Map([['acct-a', { total }]]))
  event('evt-3', at(-10, 9, 5), 'sess-shared', 'model-b')
  event('evt-4', at(-10, 9, 6), 'sess-other', 'model-a')
  total -= 30
  store = applyConversationBalanceSample(store, at(-10, 9, 10), new Map([['acct-a', { total }]]))

  store = applyConversationBalanceSample(store, at(-5, 9), new Map([['acct-b', { total: 500 }]]))
  store = applyConversationBalanceSample(store, at(-5, 9, 30), new Map([['acct-b', { total: 486 }]]))

  store = applyConversationBalanceSample(store, at(-2, 9), new Map([['acct-a', { total }]]))
  event('evt-5', at(-2, 9, 5), 'sess-shared', 'model-a')
  event('evt-6', at(-2, 9, 6), 'sess-new', 'model-b')
  total -= 20
  store = applyConversationBalanceSample(store, at(-2, 9, 10), new Map([['acct-a', { total }]]))

  store = applyConversationBalanceSample(store, at(0, 9), new Map([['acct-a', { total }]]))
  event('evt-7', at(0, 9, 5), 'sess-shared', 'model-a')
  event('evt-8', at(0, 9, 6), undefined, 'model-b')
  return store
}

function allSummaries(report: QoderConversationCreditReport): QoderConversationCreditSummary[] {
  return [report.byPeriod.today, report.byPeriod['7d'], report.byPeriod['30d'], ...report.days]
}

function allRows(report: QoderConversationCreditReport) {
  return allSummaries(report).flatMap(summary => summary.rows)
}

describe('conversation credit window statistics', () => {
  it('matches summarizeConversationCredits field-for-field for every window in one multi-range call', () => {
    const store = currentStore()
    const todayStart = localDayStartMs(NOW)
    const tomorrow = nextDayStart(todayStart)
    const ranges = [
      { fromMs: todayStart, toMs: tomorrow },
      { fromMs: at(-6), toMs: tomorrow },
      { fromMs: at(-29), toMs: tomorrow },
      { fromMs: todayStart, toMs: todayStart },
      { fromMs: todayStart + 12345, toMs: tomorrow - 12345 },
    ]
    for (let day = at(-29); day < tomorrow; day = nextDayStart(day)) {
      ranges.push({ fromMs: day, toMs: nextDayStart(day) })
    }
    const expected = ranges.map(range => summarizeConversationCredits(store, range.fromMs, range.toMs))
    const actual = summarizeConversationCreditWindows(store, ranges)
    expect(actual).toEqual(expected)
  })

  it('summarizeConversationCreditDays matches the legacy per-day summarize output', () => {
    const store = currentStore()
    const fromMs = at(-29)
    const toMs = at(1)
    const expected = summarizeConversationCreditDays(store, fromMs, toMs)
    const manual: QoderConversationCreditDaySummary[] = []
    for (let day = fromMs; day < toMs; day = nextDayStart(day)) {
      manual.push({ dayStartMs: day, ...summarizeConversationCredits(store, day, nextDayStart(day)) })
    }
    expect(expected).toEqual(manual)
  })

  it('reads the store aggregates, buckets and unattributed arrays only once for all windows', () => {
    const store = currentStore()
    const counts = { aggregates: 0, buckets: 0, unattributed: 0 }
    const instrumented = {
      ...store,
      get aggregates() { counts.aggregates += 1; return store.aggregates },
      get buckets() { counts.buckets += 1; return store.buckets },
      get unattributed() { counts.unattributed += 1; return store.unattributed },
    } as QoderConversationCreditStore
    const ranges = [
      { fromMs: at(0), toMs: at(1) },
      { fromMs: at(-6), toMs: at(1) },
      { fromMs: at(-29), toMs: at(1) },
      ...Array.from({ length: 30 }, (_, index) => {
        const day = at(-index)
        return { fromMs: day, toMs: nextDayStart(day) }
      }),
    ]
    expect(summarizeConversationCreditWindows(instrumented, ranges)).toHaveLength(ranges.length)
    expect(counts).toEqual({ aggregates: 1, buckets: 1, unattributed: 1 })
  })
})

describe('conversation credit report and cache', () => {
  it('builds the byPeriod and 30-day report identical to legacy summaries', () => {
    const store = currentStore()
    const report = buildConversationCreditReport(store, NOW)
    const todayStart = localDayStartMs(NOW)
    const tomorrow = nextDayStart(todayStart)
    const base = new Date(todayStart)
    const sevenStart = localDayStartMs(new Date(base.getFullYear(), base.getMonth(), base.getDate() - 6).getTime())
    const thirtyStart = new Date(base.getFullYear(), base.getMonth(), base.getDate() - 29).getTime()
    expect(report.byPeriod.today).toEqual(summarizeConversationCredits(store, todayStart, tomorrow))
    expect(report.byPeriod['7d']).toEqual(summarizeConversationCredits(store, sevenStart, tomorrow))
    expect(report.byPeriod['30d']).toEqual(summarizeConversationCredits(store, thirtyStart, tomorrow))
    const days: QoderConversationCreditDaySummary[] = []
    for (let day = localDayStartMs(thirtyStart); day < tomorrow; day = nextDayStart(day)) {
      days.push({ dayStartMs: day, ...summarizeConversationCredits(store, day, nextDayStart(day)) })
    }
    expect(report.days).toEqual(days)
  })

  it('caches pure reports per region and invalidates on ledger revision or local day change', () => {
    const store = currentStore()
    const build = vi.fn((input: QoderConversationCreditStore, nowMs: number) => buildConversationCreditReport(input, nowMs))
    const cache = createConversationCreditReportCache(build)
    const base = { region: 'cn', revision: 1, nowMs: NOW, store }
    const baseline = JSON.parse(JSON.stringify(cache.report(base))) as QoderConversationCreditReport
    cache.report({ ...base, nowMs: NOW + 4 * 3_600_000 })
    expect(build).toHaveBeenCalledTimes(1)

    const mutated = cache.report(base)
    expect(mutated).toEqual(baseline)
    mutated.byPeriod.today.rows[0]!.estimatedCredits = 999
    mutated.byPeriod.today.rows[0]!.turnsDetail.push({
      key: 'mutated',
      atMs: NOW,
      accountId: 'acct-a',
      modelKey: 'model-a',
      inputTokens: 1,
      outputTokens: 1,
      estimatedCredits: 0,
      weight: 0,
    })
    mutated.byPeriod['7d'].rows[0]!.accountIds.push('mutated-account')
    const dayWithRows = mutated.days.find(day => day.rows.length > 0)!
    dayWithRows.rows[0]!.modelCounts = { mutated: 99 }
    expect(cache.report(base)).toEqual(baseline)
    expect(build).toHaveBeenCalledTimes(1)

    cache.report({ ...base, revision: 2 })
    expect(build).toHaveBeenCalledTimes(2)
    cache.report({ ...base, region: 'global', revision: 2 })
    expect(build).toHaveBeenCalledTimes(3)
    const nextDay = new Date(2026, 11, 24, 9, 0, 0).getTime()
    cache.report({ ...base, revision: 2, nowMs: nextDay })
    expect(build).toHaveBeenCalledTimes(4)
  })

  it('attaches titles to a fresh copy once per unique sessionId per request without caching them', () => {
    const store = currentStore()
    const build = vi.fn((input: QoderConversationCreditStore, nowMs: number) => buildConversationCreditReport(input, nowMs))
    const cache = createConversationCreditReportCache(build)
    const titles: Record<string, string> = { 'sess-shared': '共享对话', 'sess-other': '另一对话' }
    const titleOf = vi.fn((sessionId: string): string | undefined =>
      sessionId === '__unassigned__' ? undefined : titles[sessionId] ?? `标题 ${sessionId}`)
    const request = { region: 'cn', revision: 1, nowMs: NOW, store }

    const first = cache.titledReport({ ...request, titleOf })
    const expectedIds = [...new Set(allRows(first).map(row => row.sessionId))].sort()
    expect(expectedIds.length).toBeGreaterThan(2)
    expect(titleOf.mock.calls).toHaveLength(expectedIds.length)
    expect([...new Set(titleOf.mock.calls.map(call => call[0]))].sort()).toEqual(expectedIds)
    expect(allRows(first).filter(row => row.sessionId !== '__unassigned__').every(row => typeof row.title === 'string')).toBe(true)
    expect(build).toHaveBeenCalledTimes(1)

    const baseline = JSON.parse(JSON.stringify(first)) as QoderConversationCreditReport
    first.byPeriod.today.rows[0]!.title = '被外部改掉'
    first.byPeriod.today.rows[0]!.turnsDetail[0]!.estimatedCredits = -1
    const dayWithRows = first.days.find(day => day.rows.length > 0)!
    dayWithRows.rows[0]!.accountIds.push('mutated-account')
    dayWithRows.rows[0]!.modelCounts = { mutated: 1 }

    titleOf.mockClear()
    titles['sess-shared'] = '更新后的标题'
    const second = cache.titledReport({ ...request, titleOf })
    titleOf.mockClear()
    const third = cache.titledReport({ ...request, titleOf })
    expect(build).toHaveBeenCalledTimes(1)
    expect(JSON.parse(JSON.stringify(second))).toEqual(JSON.parse(JSON.stringify(third)))
    expect(allRows(second).filter(row => row.sessionId === 'sess-shared').every(row => row.title === '更新后的标题')).toBe(true)
    expect(allRows(third).filter(row => row.sessionId === 'sess-shared').every(row => row.title === '更新后的标题')).toBe(true)
    expect(allRows(third).find(row => row.sessionId === 'sess-shared')!.turnsDetail.every(turn => turn.estimatedCredits >= 0)).toBe(true)

    const pure = cache.report(request)
    expect(allRows(pure).every(row => row.title === undefined)).toBe(true)
    expect(build).toHaveBeenCalledTimes(1)
    expect(JSON.parse(JSON.stringify(second))).not.toEqual(JSON.parse(JSON.stringify(baseline)))
  })

  it('withConversationCreditTitles leaves the source report untouched and clones every row and turn', () => {
    const store = currentStore()
    const source = buildConversationCreditReport(store, NOW)
    const titled = withConversationCreditTitles(source, sessionId =>
      sessionId === '__unassigned__' ? undefined : `标题 ${sessionId}`)
    expect(allRows(source).every(row => row.title === undefined)).toBe(true)
    expect(allRows(titled).filter(row => row.sessionId !== '__unassigned__').every(row => row.title !== undefined)).toBe(true)
    titled.byPeriod.today.rows[0]!.title = 'mutated'
    titled.byPeriod.today.rows[0]!.accountIds.push('mutated-account')
    titled.byPeriod.today.rows[0]!.turnsDetail[0]!.estimatedCredits = -1
    expect(allRows(source).every(row => row.title === undefined)).toBe(true)
    expect(allRows(source).every(row => !row.accountIds.includes('mutated-account'))).toBe(true)
    expect(allRows(source).every(row => row.turnsDetail.every(turn => turn.estimatedCredits >= 0))).toBe(true)
  })
})
