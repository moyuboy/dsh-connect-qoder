import { describe, expect, it } from 'vitest'
import {
  MAX_TURNS_DETAIL,
  UNASSIGNED_SESSION_KEY,
  applyConversationBalanceSample,
  applyCreditStateBalanceSample,
  conversationCreditRefStates,
  conversationKeyOf,
  emptyConversationCreditStore,
  hasRecentPendingConversationEvent,
  hydrateCreditState,
  hydrateConversationCreditStore,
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
import {
  applyCreditLedgerSample,
  creditLedgerTotalsInRange,
  emptyCreditLedger,
  localDayStartMs,
  type QoderCreditLedger,
} from '../src/credit-ledger.ts'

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

function multiDayStore(
  days: Array<{ dayStartMs: number, sessionId: string, models: Array<[string, number]> }>,
): QoderConversationCreditStore {
  let store = emptyConversationCreditStore()
  let balance = 10_000
  for (const day of days) {
    const openAt = day.dayStartMs + 9 * 3_600_000
    const closeAt = day.dayStartMs + 10 * 3_600_000
    store = applyConversationBalanceSample(store, openAt, sampleTotal(balance))
    let offset = 0
    for (const [modelKey, count] of day.models) {
      for (let index = 0; index < count; index++) {
        store = recordConversationRequestEvent(store, ev(openAt + MIN + offset * 1000, day.sessionId, { modelKey }))
        offset += 1
      }
    }
    balance -= 1
    store = applyConversationBalanceSample(store, closeAt, sampleTotal(balance))
  }
  return store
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

  it('treats missing or invalid multipliers as unknown null instead of dropping or defaulting them to 1', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(100))
    const missing = ev(BASE + MIN, 'sess-missing') as unknown as Record<string, unknown>
    delete missing['priceFactor']
    store = recordConversationRequestEvent(store, missing as unknown as QoderConversationRequestEvent)
    store = recordConversationRequestEvent(store, ev(BASE + 2 * MIN, 'sess-negative', { priceFactor: -1 }))
    store = recordConversationRequestEvent(store, ev(BASE + 3 * MIN, 'sess-nan', { priceFactor: Number.NaN }))
    store = applyConversationBalanceSample(store, BASE + 4 * MIN, sampleTotal(90))
    const summary = summaryOf(store)
    expect(summary.turns).toBe(3)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.unmeasuredTurns).toBe(3)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.unattributedSpent).toBe(10)
    expect(summary.rows.every(row => row.turnsDetail[0]?.unmeasured === true && row.turnsDetail[0]?.weight === 0)).toBe(true)
  })

  it('keeps probe calls at zero weight so spend is allocated only to real calls', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(100))
    store = recordConversationRequestEvent(store, ev(BASE + MIN, 'sess-real', {
      inputTokens: 1000, outputTokens: 100, priceFactor: 0.5,
    }))
    store = recordConversationRequestEvent(store, ev(BASE + 2 * MIN, 'sess-probe', {
      inputTokens: 5000, outputTokens: 500, priceFactor: 1, probe: true,
    }))
    store = applyConversationBalanceSample(store, BASE + 3 * MIN, sampleTotal(90))
    const summary = summaryOf(store)
    expect(summary.estimatedCredits).toBe(10)
    expect(summary.unattributedSpent).toBe(0)
    expect(summary.unmeasuredTurns).toBe(0)
    expect(summary.rows.find(row => row.sessionId === 'sess-real')?.estimatedCredits).toBe(10)
    const probeRow = summary.rows.find(row => row.sessionId === 'sess-probe')!
    expect(probeRow.estimatedCredits).toBe(0)
    expect(probeRow.turnsDetail[0]?.unmeasured).toBeUndefined()
    expect(probeRow.turnsDetail[0]?.weight).toBe(0)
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

  it('does not allocate a mixed expiry drop as spend when the ledger classifies it as unknown', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, new Map([[
      'acct-a', { total: 1000, expiringSoon: 100, nearestExpiryMs: BASE + 5 * MIN },
    ]]))
    store = recordConversationRequestEvent(store, ev(BASE + 2 * MIN, 'mixed-expiry'))
    store = applyConversationBalanceSample(store, BASE + 5 * MIN, new Map([['acct-a', { total: 800, expiringSoon: 0 }]]))
    const summary = summaryOf(store)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.unattributedSpent).toBe(0)
    expect(summary.totalMeasuredSpent).toBe(0)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.unmeasuredTurns).toBe(1)
    expect(summary.rows[0]?.turnsDetail[0]?.unmeasured).toBe(true)
  })

  it('uses the same default max-gap threshold as the credit ledger', () => {
    const sample = (total: number, atMs: number) => ({
      atMs,
      attemptedAccountIds: ['acct-a'],
      readings: new Map([['acct-a', { total, expiringSoon: 0 }]]),
    })
    let ledger = applyCreditLedgerSample(emptyCreditLedger(), sample(1000, BASE))
    ledger = applyCreditLedgerSample(ledger, sample(990, BASE + 90 * MIN))
    expect(ledger.buckets.reduce((sum, bucket) => sum + bucket.spent, 0)).toBe(10)

    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(1000))
    store = recordConversationRequestEvent(store, ev(BASE + MIN, 'within-default-gap'))
    store = applyConversationBalanceSample(store, BASE + 90 * MIN, sampleTotal(990))
    const summary = summaryOf(store)
    expect(summary.estimatedCredits).toBe(10)
    expect(summary.unmeasuredTurns).toBe(0)
    expect(summary.pendingTurns).toBe(0)
  })

  it('does not allocate across a gap that exceeds the sample maxGapMs shared with the ledger', () => {
    const sampleWithMaxGap = applyConversationBalanceSample as unknown as (
      store: QoderConversationCreditStore,
      atMs: number,
      readings: Map<string, { total: number }>,
      attemptedAccountIds?: readonly string[],
      maxGapMs?: number,
    ) => QoderConversationCreditStore
    let store = emptyConversationCreditStore()
    store = sampleWithMaxGap(store, BASE, sampleTotal(1000), [], 15 * MIN)
    store = recordConversationRequestEvent(store, ev(BASE + MIN, 'gap-too-long'))
    store = sampleWithMaxGap(store, BASE + 30 * MIN, sampleTotal(990), [], 15 * MIN)
    const summary = summaryOf(store)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.unattributedSpent).toBe(0)
    expect(summary.totalMeasuredSpent).toBe(0)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.unmeasuredTurns).toBe(1)
  })

  it('keeps conversation measured spend equal to ledger-confirmed spend across every balance-change kind', () => {
    const dayStart = localDayStartMs(BASE)
    const dayEnd = localDayStartMs(BASE + 86_400_000)
    let state = { ledger: emptyCreditLedger(), conversation: emptyConversationCreditStore() }
    const sampleWith = (
      atMs: number,
      total: number,
      extra: { expiringSoon?: number, nearestExpiryMs?: number } = {},
    ) => ({
      atMs,
      attemptedAccountIds: ['acct-a'],
      readings: new Map([['acct-a', {
        total,
        expiringSoon: extra.expiringSoon ?? 0,
        ...(extra.nearestExpiryMs === undefined ? {} : { nearestExpiryMs: extra.nearestExpiryMs }),
      }]]),
      maxGapMs: 60 * MIN,
    })
    const check = (): ReturnType<typeof summarizeConversationCredits> => {
      const ledgerSpent = creditLedgerTotalsInRange(state.ledger, dayStart, dayEnd).total.spent
      const summary = summaryOf(state.conversation, dayStart, dayEnd)
      expect(summary.totalMeasuredSpent).toBeCloseTo(ledgerSpent, 9)
      expect(summary.totalMeasuredSpent).toBeCloseTo(summary.estimatedCredits + summary.unattributedSpent, 9)
      return summary
    }
    const apply = (atMs: number, total: number, extra?: { expiringSoon?: number, nearestExpiryMs?: number }) => {
      state = applyCreditStateBalanceSample(state, sampleWith(atMs, total, extra))
      return check()
    }
    const add = (atMs: number, sessionId: string) => {
      state = { ...state, conversation: recordConversationRequestEvent(state.conversation, ev(atMs, sessionId)) }
    }

    apply(BASE, 1000)
    add(BASE + MIN, 'spend-session')
    let summary = apply(BASE + 5 * MIN, 900)
    expect(summary.estimatedCredits).toBeCloseTo(100, 9)

    add(BASE + 6 * MIN, 'grant-session')
    apply(BASE + 7 * MIN, 950)
    add(BASE + 8 * MIN, 'free-session')
    apply(BASE + 9 * MIN, 950)
    apply(BASE + 10 * MIN, 950, { expiringSoon: 200, nearestExpiryMs: BASE + 15 * MIN })
    add(BASE + 11 * MIN, 'expired-session')
    apply(BASE + 15 * MIN, 850, { expiringSoon: 0 })
    apply(BASE + 16 * MIN, 850, { expiringSoon: 50, nearestExpiryMs: BASE + 20 * MIN })
    add(BASE + 17 * MIN, 'mixed-session')
    apply(BASE + 20 * MIN, 750, { expiringSoon: 0 })
    add(BASE + 21 * MIN, 'gap-session')
    apply(BASE + 90 * MIN, 700)
    add(BASE + 91 * MIN, 'after-gap')
    summary = apply(BASE + 92 * MIN, 690)

    expect(summary.pendingTurns).toBe(0)
    expect(summary.estimatedCredits).toBeCloseTo(110, 9)
    expect(summary.unattributedSpent).toBe(0)
    expect(summary.unmeasuredTurns).toBe(4)
    expect(summary.turns).toBe(7)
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

describe('按回复请求引用查询积分状态', () => {
  it('待结算引用带账号、余额样本关闭后给出分摊额，并通过写前校验保留引用', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(100))
    store = recordConversationRequestEvent(store, ev(BASE + MIN, 'session-a', { id: 'evt-ref-a', ref: 'qcr-ref-a' }))

    expect(conversationCreditRefStates(store, ['qcr-ref-a', 'qcr-missing'])).toEqual(new Map([
      ['qcr-ref-a', { state: 'pending', accountId: 'acct-a' }],
    ]))
    const pendingSave = validateConversationCreditStoreForWrite(store)
    expect(pendingSave?.buckets[0]?.events[0]?.ref).toBe('qcr-ref-a')

    const settledStore = applyConversationBalanceSample(store, BASE + 2 * MIN, sampleTotal(90))
    expect(conversationCreditRefStates(settledStore, ['qcr-ref-a'])).toEqual(new Map([
      ['qcr-ref-a', { state: 'settled', credits: 10 }],
    ]))
    const settledSave = validateConversationCreditStoreForWrite(settledStore)
    expect(settledSave?.aggregates[0]?.recentTurns[0]?.ref).toBe('qcr-ref-a')
    // 内部引用不进入面板 DTO。
    const detail = summaryOf(settledStore).rows[0]?.turnsDetail[0]
    expect(detail).toBeDefined()
    expect(detail && 'ref' in detail).toBe(false)
  })

  it('未计量与零分摊是终态，且互不冒充免费', () => {
    let unmeasured = emptyConversationCreditStore()
    unmeasured = applyConversationBalanceSample(unmeasured, BASE, sampleTotal(100))
    unmeasured = recordConversationRequestEvent(unmeasured, ev(BASE + MIN, 'session-a', {
      id: 'evt-unmeasured', ref: 'qcr-unmeasured', priceFactor: null,
    }))
    unmeasured = applyConversationBalanceSample(unmeasured, BASE + 2 * MIN, sampleTotal(90))
    expect(conversationCreditRefStates(unmeasured, ['qcr-unmeasured']).get('qcr-unmeasured'))
      .toEqual({ state: 'unmeasured' })

    let zero = emptyConversationCreditStore()
    zero = applyConversationBalanceSample(zero, BASE, sampleTotal(100))
    zero = recordConversationRequestEvent(zero, ev(BASE + MIN, 'session-a', { id: 'evt-zero', ref: 'qcr-zero' }))
    zero = applyConversationBalanceSample(zero, BASE + 2 * MIN, sampleTotal(100))
    expect(conversationCreditRefStates(zero, ['qcr-zero']).get('qcr-zero'))
      .toEqual({ state: 'settled', credits: 0 })
  })

  it('损坏的引用不进入严格落盘快照', () => {
    const store = emptyConversationCreditStore()
    const raw = {
      version: 2,
      startedAtMs: BASE,
      accounts: {},
      buckets: [{
        dayStartMs: localDayStartMs(BASE),
        events: [{
          id: 'evt-bad-ref',
          ref: '',
          atMs: BASE,
          accountId: 'acct-a',
          modelKey: 'model-x',
          inputTokens: 1,
          outputTokens: 1,
          priceFactor: 1,
        }],
      }],
      aggregates: [],
      unattributed: [],
    }
    expect(validateConversationCreditStoreForWrite(raw)).toBeUndefined()
    const lax = normalizeConversationCreditStore(raw)
    expect(lax?.buckets[0]?.events[0]?.ref).toBeUndefined()
    expect(store.buckets).toEqual([])
  })

  it('只对宽限期内刚完成的待结算事件延后按需零差额采样', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(100))
    store = recordConversationRequestEvent(store, ev(BASE + MIN, 'session-a', { id: 'evt-recent', ref: 'qcr-recent' }))
    expect(hasRecentPendingConversationEvent(store, 'acct-a', BASE + MIN, 5_000)).toBe(true)
    expect(hasRecentPendingConversationEvent(store, 'acct-a', BASE + MIN + 4_999, 5_000)).toBe(true)
    expect(hasRecentPendingConversationEvent(store, 'acct-a', BASE + MIN + 5_000, 5_000)).toBe(false)
    expect(hasRecentPendingConversationEvent(store, 'acct-b', BASE + MIN, 5_000)).toBe(false)
    // 已结算后不再阻止读取；哪怕同一个余额值也能正常记成零分摊。
    const settled = applyConversationBalanceSample(store, BASE + 2 * MIN, sampleTotal(100))
    expect(hasRecentPendingConversationEvent(settled, 'acct-a', BASE + 2 * MIN, 5_000)).toBe(false)
  })

  it('多个会话共用账号的同一扣费窗口按各自请求权重分摊，引用互不串号', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(100))
    store = recordConversationRequestEvent(store, ev(BASE + MIN, 'session-a', {
      id: 'evt-concurrent-a', ref: 'qcr-concurrent-a',
      inputTokens: 1_000, outputTokens: 100,
    }))
    store = recordConversationRequestEvent(store, ev(BASE + 2 * MIN, 'session-b', {
      id: 'evt-concurrent-b', ref: 'qcr-concurrent-b',
      inputTokens: 2_000, outputTokens: 100,
    }))
    const settled = applyConversationBalanceSample(store, BASE + 3 * MIN, sampleTotal(68))
    // 权重 1100 : 2100，真实扣减 32；两次请求各拿 11 / 21。
    expect(conversationCreditRefStates(settled, ['qcr-concurrent-a', 'qcr-concurrent-b'])).toEqual(new Map([
      ['qcr-concurrent-a', { state: 'settled', credits: 11 }],
      ['qcr-concurrent-b', { state: 'settled', credits: 21 }],
    ]))
    expect(summaryOf(settled).rows.map(row => row.sessionId).sort()).toEqual(['session-a', 'session-b'])
    expect(summaryOf(settled).pendingTurns).toBe(0)
  })
})

describe('conversation period model selection', () => {
  // 前一条 DST 用例会改过进程时区；范围必须按运行时区现算，别用模块加载时的常量。
  const localMidnight = (day: number): number => new Date(2026, 11, day, 0, 0, 0).getTime()

  it('exposes complete model counts and picks the range-wide primary model across days', () => {
    const day1 = localMidnight(25)
    const day2 = localMidnight(26)
    const day3 = localMidnight(27)
    const store = multiDayStore([
      { dayStartMs: day1, sessionId: 'sess-mix', models: [['model-a', 6], ['model-b', 4]] },
      { dayStartMs: day2, sessionId: 'sess-mix', models: [['model-b', 5]] },
    ])

    const full = summarizeConversationCredits(store, day1, day3)
    const row = full.rows.find(entry => entry.sessionId === 'sess-mix')!
    expect(row.turns).toBe(15)
    expect(row.modelCounts).toEqual({ 'model-a': 6, 'model-b': 9 })
    expect(row.primaryModelKey).toBe('model-b')

    const firstDay = summarizeConversationCredits(store, day1, day2)
    expect(firstDay.rows[0]).toMatchObject({
      turns: 10,
      primaryModelKey: 'model-a',
      modelCounts: { 'model-a': 6, 'model-b': 4 },
    })

    const days = summarizeConversationCreditDays(store, day1, day3)
    expect(days).toHaveLength(2)
    expect(days.map(day => day.rows[0]?.primaryModelKey)).toEqual(['model-a', 'model-b'])
    expect(days.map(day => day.rows[0]?.modelCounts)).toEqual([
      { 'model-a': 6, 'model-b': 4 },
      { 'model-b': 5 },
    ])
  })

  it('breaks model-count ties by traversal order so daily and range summaries stay deterministic', () => {
    const day1 = localMidnight(25)
    const day2 = localMidnight(26)
    const day3 = localMidnight(27)
    const store = multiDayStore([
      { dayStartMs: day1, sessionId: 'sess-tie', models: [['model-b', 1], ['model-a', 3]] },
      { dayStartMs: day2, sessionId: 'sess-tie', models: [['model-b', 3], ['model-a', 1]] },
    ])
    const full = summarizeConversationCredits(store, day1, day3)
    const row = full.rows[0]!
    expect(row.modelCounts).toEqual({ 'model-b': 4, 'model-a': 4 })
    expect(row.primaryModelKey).toBe('model-b')
  })

  it('returns empty model counts and no primary model when a session has no model calls', () => {
    const day1 = localMidnight(25)
    const day2 = localMidnight(26)
    const store: QoderConversationCreditStore = {
      version: 2,
      accounts: {},
      buckets: [],
      unattributed: [],
      aggregates: [{
        dayStartMs: day1,
        sessionId: 'sess-empty',
        accountIds: ['acct-a'],
        firstAtMs: day1 + 1,
        lastAtMs: day1 + 1,
        turns: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        estimatedCredits: 0,
        unmeasuredTurns: 0,
        models: {},
        eventIds: [],
        recentTurns: [],
      }],
    }
    const summary = summarizeConversationCredits(store, day1, day2)
    expect(summary.rows[0]).toMatchObject({
      sessionId: 'sess-empty',
      modelCounts: {},
      primaryModelKey: '',
    })
  })

  it('keeps complete model counts and primary selection when detail is capped at 50', () => {
    const day1 = localDayStartMs(BASE)
    const day2 = localDayStartMs(BASE + 86_400_000)
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(1000))
    let offset = 0
    for (let i = 0; i < MAX_TURNS_DETAIL + 1; i++) {
      store = recordConversationRequestEvent(store, ev(BASE + MIN + offset++ * 1000, 'sess-cap', { modelKey: 'model-b' }))
    }
    for (let i = 0; i < MAX_TURNS_DETAIL; i++) {
      store = recordConversationRequestEvent(store, ev(BASE + MIN + offset++ * 1000, 'sess-cap', { modelKey: 'model-a' }))
    }
    store = applyConversationBalanceSample(store, BASE + 5 * MIN, sampleTotal(899))

    const summary = summarizeConversationCredits(store, day1, day2)
    const row = summary.rows[0]!
    expect(row.turns).toBe(101)
    expect(row.turnsDetail).toHaveLength(MAX_TURNS_DETAIL)
    expect(row.turnsDetail.every(turn => turn.modelKey === 'model-a')).toBe(true)
    expect(row.modelCounts).toEqual({ 'model-b': 51, 'model-a': 50 })
    expect(row.primaryModelKey).toBe('model-b')
  })
})

describe('conversation credit persistence', () => {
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

  it('settles legacy pending events before a newer ledger baseline as unmeasured after a mismatched snapshot restart', () => {
    // 磁盘上总账已经到了 t2（余额 100 -> 90，spent=10），对话账本仍是崩溃前的
    // t1 快照（基线 100，带一个 t1 之后、t2 之前的待结算请求）。
    const persistedLedger: QoderCreditLedger = {
      version: 1,
      startedAtMs: BASE,
      lastAttemptAtMs: BASE + 2 * MIN,
      lastSuccessAtMs: BASE + 2 * MIN,
      accounts: {
        'acct-a': {
          baseline: { atMs: BASE + 2 * MIN, total: 90, expiringSoon: 0 },
          lastAttemptAtMs: BASE + 2 * MIN,
          lastSuccessAtMs: BASE + 2 * MIN,
        },
      },
      buckets: [{
        dayStartMs: DAY_START, accountId: 'acct-a', spent: 10, granted: 0, expired: 0, unknown: 0, samples: 2,
      }],
    }
    let old = emptyConversationCreditStore()
    old = applyConversationBalanceSample(old, BASE, sampleTotal(100))
    old = recordConversationRequestEvent(old, ev(BASE + MIN, 'before-crash'))

    const replayed = hydrateConversationCreditStore(JSON.parse(JSON.stringify(old)), persistedLedger, [])
    let summary = summaryOf(replayed)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.unmeasuredTurns).toBe(1)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.unattributedSpent).toBe(0)
    expect(summary.totalMeasuredSpent).toBe(0)

    // 升后的基线不会再回头配对；连续两次成功样本也不得让旧事件永远 pending。
    let after = applyConversationBalanceSample(replayed, BASE + 4 * MIN, sampleTotal(80))
    after = applyConversationBalanceSample(after, BASE + 6 * MIN, sampleTotal(70))
    summary = summaryOf(after)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.unmeasuredTurns).toBe(1)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.unattributedSpent).toBe(20)
    expect(summary.totalMeasuredSpent).toBe(20)
  })

  it('heals orphaned pending events even when the stored conversation baseline has already been advanced', () => {
    const persistedLedger: QoderCreditLedger = {
      version: 1,
      accounts: {
        'acct-a': {
          baseline: { atMs: BASE + 2 * MIN, total: 90, expiringSoon: 0 },
          lastAttemptAtMs: BASE + 2 * MIN,
          lastSuccessAtMs: BASE + 2 * MIN,
        },
      },
      buckets: [],
    }
    let corrupted = emptyConversationCreditStore()
    corrupted = applyConversationBalanceSample(corrupted, BASE, sampleTotal(100))
    corrupted = recordConversationRequestEvent(corrupted, ev(BASE + MIN, 'orphaned'))
    // 旧版本恢复时把对话基线推进到 t2，却把 t1 之后的事件留在待结算里。
    corrupted = seedConversationCreditFromLedger(corrupted, persistedLedger)
    expect(summaryOf(corrupted).pendingTurns).toBe(1)

    const healed = hydrateConversationCreditStore(corrupted, persistedLedger, [])
    const summary = summaryOf(healed)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.unmeasuredTurns).toBe(1)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.totalMeasuredSpent).toBe(0)
    expect(summary.rows[0]?.turnsDetail[0]?.unmeasured).toBe(true)
  })

  it('keeps pending events at or after the persisted baseline so the next sample can still allocate them', () => {
    const persistedLedger: QoderCreditLedger = {
      version: 1,
      accounts: {
        'acct-a': {
          baseline: { atMs: BASE + 2 * MIN, total: 90, expiringSoon: 0 },
          lastAttemptAtMs: BASE + 2 * MIN,
          lastSuccessAtMs: BASE + 2 * MIN,
        },
      },
      buckets: [],
    }
    let old = emptyConversationCreditStore()
    old = applyConversationBalanceSample(old, BASE, sampleTotal(100))
    old = recordConversationRequestEvent(old, ev(BASE + MIN, 'before-baseline'))
    old = recordConversationRequestEvent(old, ev(BASE + 3 * MIN, 'after-baseline'))

    const replayed = hydrateConversationCreditStore(old, persistedLedger, [])
    expect(summaryOf(replayed)).toMatchObject({ pendingTurns: 1, unmeasuredTurns: 1, estimatedCredits: 0 })
    const settled = applyConversationBalanceSample(replayed, BASE + 5 * MIN, sampleTotal(80))
    const summary = summaryOf(settled)
    expect(summary.pendingTurns).toBe(0)
    expect(summary.estimatedCredits).toBe(10)
    expect(summary.rows.find(row => row.sessionId === 'after-baseline')?.estimatedCredits).toBe(10)
    expect(summary.rows.find(row => row.sessionId === 'before-baseline')).toMatchObject({ estimatedCredits: 0 })
  })

  it('replays queued startup operations against the persisted ledger in original order without duplication or loss', () => {
    const persisted: QoderCreditLedger = {
      version: 1,
      startedAtMs: BASE,
      lastAttemptAtMs: BASE,
      lastSuccessAtMs: BASE,
      accounts: {
        'acct-a': {
          baseline: { atMs: BASE, total: 100, expiringSoon: 0 },
          lastAttemptAtMs: BASE,
          lastSuccessAtMs: BASE,
        },
      },
      buckets: [],
    }
    const sampleOp = (atMs: number, total: number) => ({
      atMs,
      attemptedAccountIds: ['acct-a'],
      readings: new Map([['acct-a', { total, expiringSoon: 0 }]]),
    })
    const failedOp = (atMs: number) => ({
      atMs,
      attemptedAccountIds: ['acct-a'],
      readings: new Map<string, { total: number, expiringSoon: number }>(),
    })
    const { ledger, conversation } = hydrateCreditState(persisted, undefined, [
      state => applyCreditStateBalanceSample(state, sampleOp(BASE + MIN, 90)),
      state => applyCreditStateBalanceSample(state, failedOp(BASE + 2 * MIN)),
      state => applyCreditStateBalanceSample(state, sampleOp(BASE + 3 * MIN, 80)),
      state => applyCreditStateBalanceSample(state, sampleOp(BASE + 2 * MIN, 95)),
      state => applyCreditStateBalanceSample(state, sampleOp(BASE + 4 * MIN, 75)),
    ])
    // 前一条 DST 用例会改过进程时区；范围按当前运行时区现算，别用模块加载时的常量。
    const dayStart = localDayStartMs(BASE)
    const dayEnd = localDayStartMs(BASE + 86_400_000)
    expect(ledger.startedAtMs).toBe(BASE)
    expect(creditLedgerTotalsInRange(ledger, dayStart, dayEnd).total.spent).toBe(25)
    expect(ledger.buckets.reduce((sum, bucket) => sum + bucket.samples, 0)).toBe(3)
    expect(ledger.accounts['acct-a']?.baseline).toMatchObject({ atMs: BASE + 4 * MIN, total: 75 })
    const summary = summaryOf(conversation, dayStart, dayEnd)
    expect(summary.totalMeasuredSpent).toBe(25)
    expect(summary.unattributedSpent).toBe(25)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.pendingTurns).toBe(0)
    expect(conversation.accounts['acct-a']).toMatchObject({ lastBalanceAtMs: BASE + 4 * MIN, lastBalanceTotal: 75 })
  })
})
