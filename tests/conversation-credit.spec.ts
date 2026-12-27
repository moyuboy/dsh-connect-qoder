import { describe, expect, it } from 'vitest'
import {
  MAX_TURNS_DETAIL,
  UNASSIGNED_SESSION_KEY,
  applyConversationBalanceSample,
  conversationKeyOf,
  emptyConversationCreditStore,
  hydrateConversationCreditStore,
  mergeConversationCreditStores,
  normalizeConversationCreditStore,
  recordConversationRequestEvent,
  requestWeightOf,
  seedConversationCreditFromLedger,
  summarizeConversationCreditDays,
  summarizeConversationCredits,
  validateConversationCreditStoreForWrite,
  type QoderConversationCreditStore,
  type QoderConversationRequestEvent,
} from '../src/conversation-credit.ts'

const BASE = new Date(2026, 11, 25, 10, 0, 0).getTime()
const DAY_START = new Date(2026, 11, 25, 0, 0, 0).getTime()
const DAY_END = new Date(2026, 11, 26, 0, 0, 0).getTime()
const MIN = 60_000
let sequence = 0

function sampleTotal(total: number) {
  return new Map([['acct-a', { total }]])
}
function ev(atMs: number, sessionId: string | undefined, overrides: Partial<QoderConversationRequestEvent> = {}): QoderConversationRequestEvent {
  return {
    id: `evt-${++sequence}`,
    atMs,
    ...(sessionId === undefined ? {} : { sessionId }),
    accountId: 'acct-a',
    modelKey: 'model-x',
    inputTokens: 1000,
    outputTokens: 100,
    priceFactor: 1,
    ...overrides,
  }
}
function summaryOf(store: QoderConversationCreditStore, fromMs = DAY_START, toMs = DAY_END) {
  return summarizeConversationCredits(store, fromMs, toMs)
}
function settled(id: string, sessionId: string, totalBefore: number, totalAfter: number, overrides: Partial<QoderConversationRequestEvent> = {}): QoderConversationCreditStore {
  let store = emptyConversationCreditStore()
  store = applyConversationBalanceSample(store, BASE, sampleTotal(totalBefore))
  store = recordConversationRequestEvent(store, ev(BASE + MIN, sessionId, { id, ...overrides }))
  return applyConversationBalanceSample(store, BASE + 2 * MIN, sampleTotal(totalAfter))
}

describe('conversation credit allocation', () => {
  it('allocates real balance drops to conversations by weighted token share and remains idempotent', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(1000))
    const firstA = ev(BASE + 2 * MIN, 'sess-a', {
      inputTokens: 10_000, outputTokens: 2_000,
    })
    store = recordConversationRequestEvent(store, firstA)
    store = recordConversationRequestEvent(store, ev(BASE + 4 * MIN, 'sess-b', {
      modelKey: 'model-y', inputTokens: 10_000, outputTokens: 2_000, priceFactor: 0.5,
    }))
    store = recordConversationRequestEvent(store, ev(BASE + 6 * MIN, 'sess-a', {
      inputTokens: 5_000, outputTokens: 1_000,
    }))
    const pending = summaryOf(store)
    expect(pending.turns).toBe(3)
    expect(pending.pendingTurns).toBe(3)
    expect(pending.estimatedCredits).toBe(0)

    store = applyConversationBalanceSample(store, BASE + 10 * MIN, sampleTotal(964))
    const summary = summaryOf(store)
    expect(summary.totalMeasuredSpent).toBeCloseTo(36, 6)
    expect(summary.estimatedCredits).toBeCloseTo(36, 6)
    expect(summary.unattributedSpent).toBe(0)
    expect(summary.conversations).toBe(2)
    expect(summary.pendingTurns).toBe(0)
    const a = summary.rows.find(row => row.sessionId === 'sess-a')!
    const b = summary.rows.find(row => row.sessionId === 'sess-b')!
    expect(a.estimatedCredits).toBeCloseTo(27, 6)
    expect(b.estimatedCredits).toBeCloseTo(9, 6)
    expect(a.turns).toBe(2)
    expect(a.primaryModelKey).toBe('model-x')
    expect(a.turnsDetail).toHaveLength(2)

    const again = applyConversationBalanceSample(store, BASE + 10 * MIN, sampleTotal(964))
    expect(summaryOf(again).estimatedCredits).toBeCloseTo(36, 6)
    const replayed = recordConversationRequestEvent(again, firstA)
    expect(replayed).toBe(again)
  })

  it('closes a zero-drop window: free calls stay counted at zero and are no longer pending', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(500))
    store = recordConversationRequestEvent(store, ev(BASE + MIN, 'free-sess', {
      modelKey: 'free-model', inputTokens: 50_000, outputTokens: 5_000, priceFactor: 0,
    }))
    store = applyConversationBalanceSample(store, BASE + 5 * MIN, sampleTotal(500))
    const summary = summaryOf(store)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.totalMeasuredSpent).toBe(0)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.unmeasuredTurns).toBe(0)
    expect(summary.rows[0]).toMatchObject({ sessionId: 'free-sess', turns: 1, estimatedCredits: 0 })
    expect(summary.rows[0]?.turnsDetail[0]?.pending).toBeUndefined()
  })

  it('keeps free calls visible when a zero-weight window also has an unattributed drop', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(500))
    store = recordConversationRequestEvent(store, ev(BASE + MIN, 'free-sess', {
      modelKey: 'free', inputTokens: 50_000, outputTokens: 1000, priceFactor: 0,
    }))
    store = applyConversationBalanceSample(store, BASE + 2 * MIN, sampleTotal(490))
    const summary = summaryOf(store)
    expect(summary.unattributedSpent).toBe(10)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.unmeasuredTurns).toBe(0)
    expect(summary.conversations).toBe(1)
    expect(summary.turns).toBe(1)
    expect(summary.rows[0]).toMatchObject({ sessionId: 'free-sess', inputTokens: 50_000, outputTokens: 1000 })
    expect(summary.rows[0]?.turnsDetail[0]?.unmeasured).toBeUndefined()
  })

  it('records unattributed spend when no requests fall in the drop window', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(800))
    store = applyConversationBalanceSample(store, BASE + 10 * MIN, sampleTotal(770))
    const summary = summaryOf(store)
    expect(summary.unattributedSpent).toBe(30)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.totalMeasuredSpent).toBe(30)
    expect(summary.rows).toHaveLength(0)
  })

  it('closes expiry and long-gap windows as unmeasured and never assigns them to a later spend', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, new Map([['acct-a', { total: 500, expiringSoon: 50, nearestExpiryMs: BASE + 5 * MIN }]]))
    const expiredCall = ev(BASE + 2 * MIN, 's-exp')
    store = recordConversationRequestEvent(store, expiredCall)
    store = applyConversationBalanceSample(store, BASE + 5 * MIN, new Map([['acct-a', { total: 450, expiringSoon: 0 }]]))
    let summary = summaryOf(store)
    expect(summary.totalMeasuredSpent).toBe(0)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.unmeasuredTurns).toBe(1)
    expect(summary.rows[0]?.turnsDetail[0]?.unmeasured).toBe(true)

    // 失败读数不推进基线，也不改变已关闭的调用。
    store = applyConversationBalanceSample(store, BASE + 10 * MIN, new Map(), ['acct-a'])
    expect(store.accounts['acct-a']?.lastBalanceTotal).toBe(450)
    const longGapCall = ev(BASE + 20 * MIN, 's-gap')
    store = recordConversationRequestEvent(store, longGapCall)
    expect(summaryOf(store).pendingTurns).toBe(1)
    store = applyConversationBalanceSample(store, BASE + 130 * MIN, sampleTotal(380))
    summary = summaryOf(store)
    expect(summary.totalMeasuredSpent).toBe(0)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.unmeasuredTurns).toBe(2)

    const later = ev(BASE + 131 * MIN, 's-paid')
    store = recordConversationRequestEvent(store, later)
    store = applyConversationBalanceSample(store, BASE + 132 * MIN, sampleTotal(370))
    summary = summaryOf(store)
    expect(summary.estimatedCredits).toBeCloseTo(10, 6)
    expect(summary.rows.find(row => row.sessionId === 's-paid')?.estimatedCredits).toBeCloseTo(10, 6)
    expect(summary.rows.find(row => row.sessionId === 's-exp')?.estimatedCredits).toBe(0)
    expect(summary.rows.find(row => row.sessionId === 's-gap')?.estimatedCredits).toBe(0)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.unmeasuredTurns).toBe(2)
  })

  it('closes calls before the first baseline as unmeasured instead of leaving them pending forever', () => {
    let store = emptyConversationCreditStore()
    store = recordConversationRequestEvent(store, ev(BASE + MIN, 'first'))
    store = applyConversationBalanceSample(store, BASE + 2 * MIN, sampleTotal(100))
    expect(summaryOf(store)).toMatchObject({ estimatedCredits: 0, pendingTurns: 0, unmeasuredTurns: 1, turns: 1 })
    store = recordConversationRequestEvent(store, ev(BASE + 3 * MIN, 'second'))
    store = applyConversationBalanceSample(store, BASE + 4 * MIN, sampleTotal(80))
    const summary = summaryOf(store)
    expect(summary.estimatedCredits).toBeCloseTo(20, 6)
    expect(summary.rows.find(row => row.sessionId === 'second')?.estimatedCredits).toBeCloseTo(20, 6)
    expect(summary.rows.find(row => row.sessionId === 'first')?.estimatedCredits).toBe(0)
    expect(summary.rows.find(row => row.sessionId === 'first')?.turnsDetail[0]?.unmeasured).toBe(true)
  })

  it('does not allocate a spend window when any request has an unknown multiplier', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(100))
    store = recordConversationRequestEvent(store, ev(BASE + MIN, 'known'))
    store = recordConversationRequestEvent(store, ev(BASE + 2 * MIN, 'unknown', { priceFactor: null }))
    store = applyConversationBalanceSample(store, BASE + 3 * MIN, sampleTotal(90))
    const summary = summaryOf(store)
    expect(summary.unattributedSpent).toBe(10)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.unmeasuredTurns).toBe(2)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.rows.every(row => row.estimatedCredits === 0 && row.turnsDetail[0]?.unmeasured === true)).toBe(true)
  })

  it('seeds the first post-upgrade request from the existing ledger baseline', () => {
    const ledger = {
      version: 1 as const,
      accounts: {
        'acct-a': {
          baseline: { atMs: BASE, total: 100, expiringSoon: 0 },
          lastAttemptAtMs: BASE,
          lastSuccessAtMs: BASE,
        },
      },
      buckets: [],
    }
    let store = seedConversationCreditFromLedger(emptyConversationCreditStore(), ledger)
    store = recordConversationRequestEvent(store, ev(BASE + MIN, 'first-after-upgrade'))
    store = applyConversationBalanceSample(store, BASE + 2 * MIN, sampleTotal(90))
    const summary = summaryOf(store)
    expect(summary.estimatedCredits).toBeCloseTo(10, 6)
    expect(summary.rows[0]).toMatchObject({ sessionId: 'first-after-upgrade', estimatedCredits: 10 })
    expect(summary.pendingTurns).toBe(0)
  })

  it('replays queued startup samples after the persisted baseline, never from a newer in-memory ledger total', () => {
    const persistedLedger = {
      version: 1 as const,
      accounts: {
        'acct-a': {
          baseline: { atMs: BASE, total: 1000, expiringSoon: 0 },
          lastAttemptAtMs: BASE,
          lastSuccessAtMs: BASE,
        },
      },
      buckets: [],
    }
    const replay = hydrateConversationCreditStore(undefined, persistedLedger, [
      store => applyConversationBalanceSample(store, BASE + MIN, sampleTotal(980)),
      store => recordConversationRequestEvent(store, ev(BASE + 2 * MIN, 'first')),
      store => applyConversationBalanceSample(store, BASE + 3 * MIN, sampleTotal(970)),
    ])
    const summary = summaryOf(replay)
    expect(summary.unattributedSpent).toBe(20)
    expect(summary.estimatedCredits).toBe(10)
    expect(summary.rows[0]).toMatchObject({ sessionId: 'first', estimatedCredits: 10 })
    expect(summary.pendingTurns).toBe(0)
  })

  it('keeps cached-token weighting and distinct concurrent event ids', () => {
    const cached = ev(BASE, 's', { cachedTokens: 800 })
    expect(requestWeightOf(cached)).toBe(380)
    expect(requestWeightOf({ ...cached, priceFactor: null })).toBe(0)
    expect(conversationKeyOf(undefined)).toBe(UNASSIGNED_SESSION_KEY)
    expect(conversationKeyOf('  abc  ')).toBe('abc')
    let store = emptyConversationCreditStore()
    store = recordConversationRequestEvent(store, ev(BASE + 123, 's1', { id: 'same-ms-1', inputTokens: 10, outputTokens: 1 }))
    store = recordConversationRequestEvent(store, ev(BASE + 123, 's2', { id: 'same-ms-2', inputTokens: 10, outputTokens: 1 }))
    expect(summaryOf(store).conversations).toBe(2)
    expect(summaryOf(store).turns).toBe(2)
    expect(recordConversationRequestEvent(store, ev(BASE + 123, 's1', { id: 'same-ms-1', inputTokens: 10, outputTokens: 1 }))).toBe(store)
  })

  it('keeps aggregate totals complete when detail is capped at 50', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(1000))
    for (let i = 0; i < MAX_TURNS_DETAIL + 1; i++) {
      store = recordConversationRequestEvent(store, ev(BASE + MIN + i * 1000, 'many'))
    }
    store = applyConversationBalanceSample(store, BASE + 120_000, sampleTotal(949))
    const summary = summaryOf(store)
    expect(summary).toMatchObject({ turns: 51, estimatedCredits: 51, pendingTurns: 0 })
    expect(summary.rows[0]?.turnsDetail).toHaveLength(50)
    expect(summary.rows[0]?.turns).toBe(51)
    const days = summarizeConversationCreditDays(store, DAY_START, DAY_END)
    expect(days.reduce((sum, day) => sum + day.turns, 0)).toBe(51)
    expect(days.reduce((sum, day) => sum + day.estimatedCredits, 0)).toBe(51)
  })

  it('uses local calendar-day boundaries on a 23-hour daylight-saving day', () => {
    const previous = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      const start = new Date(2026, 2, 8, 0, 0, 0).getTime()
      const end = new Date(2026, 2, 9, 0, 0, 0).getTime()
      expect((end - start) / 3_600_000).toBe(23)
      let store = emptyConversationCreditStore()
      store = applyConversationBalanceSample(store, start, sampleTotal(1000))
      for (let i = 0; i < MAX_TURNS_DETAIL + 1; i++) {
        store = recordConversationRequestEvent(store, ev(start + 1000 + i * 1000, 'dst-day'))
      }
      store = applyConversationBalanceSample(store, start + 120_000, sampleTotal(949))
      const summary = summaryOf(store, start, end)
      expect(summary).toMatchObject({ turns: 51, estimatedCredits: 51, pendingTurns: 0 })
      expect(summarizeConversationCreditDays(store, start, end)).toHaveLength(1)
    } finally {
      if (previous === undefined) delete process.env.TZ
      else process.env.TZ = previous
    }
  })
})

describe('conversation credit persistence and merge', () => {
  it('round-trips v2, validates malformed stores and migrates v1 without losing calls', () => {
    expect(normalizeConversationCreditStore(null)).toBeUndefined()
    expect(normalizeConversationCreditStore({ version: 99, accounts: {}, buckets: [] })).toBeUndefined()
    const store = settled('saved-1', 'sess-1', 100, 90)
    const restored = normalizeConversationCreditStore(JSON.parse(JSON.stringify(store)))
    expect(restored).toBeDefined()
    expect(summaryOf(restored!).estimatedCredits).toBeCloseTo(summaryOf(store).estimatedCredits, 6)
    expect(restored?.buckets).toEqual([])
    expect(restored?.aggregates[0]?.eventIds).toEqual(['saved-1'])

    const migrated = normalizeConversationCreditStore({
      version: 1,
      accounts: {},
      buckets: [{
        dayStartMs: BASE,
        events: [{
          atMs: BASE + 1000, accountId: 'acct-a', modelKey: 'm',
          inputTokens: 200, outputTokens: 50, priceFactor: 1,
        }],
      }],
      aggregates: [],
      unattributed: [{ dayStartMs: DAY_START, spent: 3 }],
    })
    expect(migrated?.version).toBe(2)
    expect(migrated?.buckets[0]?.events[0]?.id).toBeTypeOf('string')
    expect(migrated?.unattributed[0]).toMatchObject({ dayStartMs: DAY_START, spent: 3 })
    expect(migrated?.unattributed[0]?.id).toBeTypeOf('string')
    expect(summaryOf(migrated!).unattributedSpent).toBe(3)
  })

  it('strict write validation preserves unknown fields and rejects clamped or truncated v2 values', () => {
    const base = settled('valid-1', 'sess-1', 100, 90)
    const raw = JSON.parse(JSON.stringify(base)) as Record<string, any>
    raw.futureTop = 'keep'
    raw.buckets = [{
      dayStartMs: DAY_START, futureBucket: 'keep',
      events: [{ ...ev(BASE + 1000, 's'), cachedTokens: 10 }],
    }]
    raw.aggregates[0].futureAgg = 'keep'
    raw.aggregates[0].recentTurns[0].futureTurn = 'keep'
    raw.aggregates[0].recentTurns[0].cachedTokens = 100
    raw.unattributed = [{ id: 'future-unattr', dayStartMs: DAY_START, spent: 1, futureUnattr: 'keep' }]
    const strict = validateConversationCreditStoreForWrite(raw)
    expect(strict).toBeDefined()
    expect(JSON.stringify(strict)).toContain('keep')
    expect(strict?.aggregates[0]?.recentTurns[0]?.cachedTokens).toBe(100)

    const badCache = JSON.parse(JSON.stringify(raw))
    badCache.aggregates[0].recentTurns[0].cachedTokens = 9999
    expect(normalizeConversationCreditStore(badCache)).toBeDefined()
    expect(normalizeConversationCreditStore(badCache)?.aggregates[0]?.recentTurns[0]?.cachedTokens).toBeUndefined()
    expect(validateConversationCreditStoreForWrite(badCache)).toBeUndefined()

    const badTurn = JSON.parse(JSON.stringify(raw))
    badTurn.aggregates[0].recentTurns.push({ key: '' })
    expect(normalizeConversationCreditStore(badTurn)).toBeDefined()
    expect(validateConversationCreditStoreForWrite(badTurn)).toBeUndefined()
  })

  it('keeps all v2 recent turns on strict read rather than slicing them again', () => {
    const raw = JSON.parse(JSON.stringify(settled('valid-1', 'sess-1', 100, 90))) as Record<string, any>
    const template = raw.aggregates[0].recentTurns[0]
    for (let i = 0; i < 60; i++) raw.aggregates[0].recentTurns.push({ ...template, key: `extra-${i}`, atMs: BASE + 100 + i })
    expect(validateConversationCreditStoreForWrite(raw)?.aggregates[0]?.recentTurns).toHaveLength(61)
    expect(normalizeConversationCreditStore(raw)?.aggregates[0]?.recentTurns).toHaveLength(61)
  })

  it('merges disjoint snapshots additively and replaying the same snapshot is idempotent', () => {
    const left = settled('left-1', 'same-session', 100, 90)
    const right = settled('right-2', 'same-session', 200, 190)
    const merged = mergeConversationCreditStores(left, right)
    const summary = summaryOf(merged)
    expect(summary.turns).toBe(2)
    expect(summary.estimatedCredits).toBeCloseTo(20, 6)
    expect(summary.pendingTurns).toBe(0)
    expect(merged.aggregates[0]?.eventIds.sort()).toEqual(['left-1', 'right-2'])
    expect(summaryOf(mergeConversationCreditStores(left, left)).estimatedCredits).toBeCloseTo(10, 6)
    expect(summaryOf(mergeConversationCreditStores(merged, left)).estimatedCredits).toBeCloseTo(20, 6)

    let first = applyConversationBalanceSample(emptyConversationCreditStore(), BASE, sampleTotal(100))
    first = applyConversationBalanceSample(first, BASE + MIN, sampleTotal(90))
    let second = emptyConversationCreditStore()
    second = applyConversationBalanceSample(second, BASE + 2 * MIN, sampleTotal(90))
    second = applyConversationBalanceSample(second, BASE + 3 * MIN, sampleTotal(85))
    expect(summaryOf(mergeConversationCreditStores(first, second)).unattributedSpent).toBe(15)
  })

  it('rejects divergent aggregates with a partial id overlap instead of silently dropping one side', () => {
    const left = settled('shared-id', 'same', 100, 90)
    left.aggregates[0]!.eventIds.push('only-left')
    left.aggregates[0]!.turns += 1
    const right = JSON.parse(JSON.stringify(left)) as QoderConversationCreditStore
    right.aggregates[0]!.eventIds = ['shared-id', 'only-right']
    expect(() => mergeConversationCreditStores(left, right)).toThrow(/partial id overlap/)
  })

  it('seeds v1 migration with distinct ids even for otherwise identical events', () => {
    const event = { atMs: BASE + 10, accountId: 'a', modelKey: 'm', inputTokens: 1, outputTokens: 1, priceFactor: 1 }
    const migrated = normalizeConversationCreditStore({
      version: 1, accounts: {}, aggregates: [], unattributed: [], buckets: [
        { dayStartMs: DAY_START, events: [event] },
        { dayStartMs: DAY_START, events: [event] },
      ],
    })
    expect(migrated?.buckets).toHaveLength(2)
    expect(migrated?.buckets[0]?.events[0]?.id).not.toBe(migrated?.buckets[1]?.events[0]?.id)
  })
})
