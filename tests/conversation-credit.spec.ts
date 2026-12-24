import { describe, expect, it } from 'vitest'
import {
  UNASSIGNED_SESSION_KEY,
  applyConversationBalanceSample,
  conversationKeyOf,
  emptyConversationCreditStore,
  mergeConversationCreditStores,
  normalizeConversationCreditStore,
  recordConversationRequestEvent,
  requestWeightOf,
  summarizeConversationCredits,
} from '../src/conversation-credit.ts'

const BASE = new Date(2026, 11, 25, 10, 0, 0).getTime()
const MIN = 60_000

function sampleTotal(total: number) {
  return new Map([['acct-a', { total }]])
}

describe('conversation credit allocation', () => {
  it('allocates real balance drops to conversations in the pairing window by weighted token share', () => {
    let store = emptyConversationCreditStore()
    // Baseline read at 10:00, balance 1000
    store = applyConversationBalanceSample(store, BASE, sampleTotal(1000))
    // Two requests for session A (weight 2x) and one for session B (weight 1x)
    store = recordConversationRequestEvent(store, {
      atMs: BASE + 2 * MIN, sessionId: 'sess-a', accountId: 'acct-a',
      modelKey: 'model-x', inputTokens: 10_000, outputTokens: 2_000, priceFactor: 1,
    })
    store = recordConversationRequestEvent(store, {
      atMs: BASE + 4 * MIN, sessionId: 'sess-b', accountId: 'acct-a',
      modelKey: 'model-y', inputTokens: 10_000, outputTokens: 2_000, priceFactor: 0.5,
    })
    store = recordConversationRequestEvent(store, {
      atMs: BASE + 6 * MIN, sessionId: 'sess-a', accountId: 'acct-a',
      modelKey: 'model-x', inputTokens: 5_000, outputTokens: 1_000, priceFactor: 1,
    })
    // Before next balance read: turns counted, credits still pending (not invented)
    const pending = summarizeConversationCredits(store, BASE - 1, BASE + 24 * 60 * MIN)
    expect(pending.turns).toBe(3)
    expect(pending.pendingTurns).toBe(3)
    expect(pending.estimatedCredits).toBe(0)

    // Next read at 10:10: balance dropped from 1000 to 964 → real spend = 36
    store = applyConversationBalanceSample(store, BASE + 10 * MIN, sampleTotal(964))
    const summary = summarizeConversationCredits(store, BASE - 1, BASE + 24 * 60 * MIN)
    // Weights: sess-a #1 = 12000, sess-a #3 = 6000 → total 18000; sess-b = 12000*0.5 = 6000; total = 24000
    // sess-a gets 36 * 18000/24000 = 27; sess-b gets 36 * 6000/24000 = 9
    expect(summary.totalMeasuredSpent).toBeCloseTo(36, 6)
    expect(summary.estimatedCredits).toBeCloseTo(36, 6)
    expect(summary.unattributedSpent).toBe(0)
    expect(summary.conversations).toBe(2)
    const a = summary.rows.find(r => r.sessionId === 'sess-a')!
    const b = summary.rows.find(r => r.sessionId === 'sess-b')!
    expect(a.estimatedCredits).toBeCloseTo(27, 6)
    expect(b.estimatedCredits).toBeCloseTo(9, 6)
    expect(a.turns).toBe(2)
    expect(a.primaryModelKey).toBe('model-x')
    expect(a.turnsDetail.length).toBe(2)
    // Pending events were drained after settlement
    expect(summarizeConversationCredits(store, BASE - 1, BASE + 24 * 60 * MIN).pendingTurns).toBe(0)

    // Repeating the same read does not double count
    const again = applyConversationBalanceSample(store, BASE + 10 * MIN, sampleTotal(964))
    expect(summarizeConversationCredits(again, BASE - 1, BASE + 24 * 60 * MIN).estimatedCredits).toBeCloseTo(36, 6)
  })

  it('does not invent credits for free-model turns when the balance does not drop', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(500))
    store = recordConversationRequestEvent(store, {
      atMs: BASE + MIN, sessionId: 'free-sess', accountId: 'acct-a',
      modelKey: 'free-model', inputTokens: 50_000, outputTokens: 5_000, priceFactor: 0,
    })
    store = applyConversationBalanceSample(store, BASE + 5 * MIN, sampleTotal(500))
    const summary = summarizeConversationCredits(store, BASE - 1, BASE + 60 * MIN)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.totalMeasuredSpent).toBe(0)
    const row = summary.rows.find(r => r.sessionId === 'free-sess')
    expect(row).toBeDefined()
    expect(row!.turns).toBe(1)
    expect(row!.estimatedCredits).toBe(0)
  })

  it('records unattributed spend when no requests fall in the window or window is all free', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(800))
    store = applyConversationBalanceSample(store, BASE + 10 * MIN, sampleTotal(770))
    const summary = summarizeConversationCredits(store, BASE - 1, BASE + 60 * MIN)
    expect(summary.unattributedSpent).toBe(30)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.totalMeasuredSpent).toBe(30)
    expect(summary.rows.length).toBe(0)
  })

  it('ignores expired-credit drops and failed reads, and rejects gaps over 1 hour', () => {
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, new Map([['acct-a', { total: 500, expiringSoon: 50, nearestExpiryMs: BASE + 5 * MIN }]]))
    // 5 minutes later an expiring batch lapses (50), not model spend
    store = recordConversationRequestEvent(store, {
      atMs: BASE + 2 * MIN, sessionId: 's', accountId: 'acct-a',
      modelKey: 'm', inputTokens: 1000, outputTokens: 100, priceFactor: 1,
    })
    store = applyConversationBalanceSample(store, BASE + 5 * MIN, new Map([['acct-a', { total: 450, expiringSoon: 0 }]]))
    expect(summarizeConversationCredits(store, BASE - 1, BASE + 60 * MIN).totalMeasuredSpent).toBe(0)

    // Failed read (empty map, account attempted) does not advance baseline
    store = applyConversationBalanceSample(store, BASE + 10 * MIN, new Map(), ['acct-a'])
    expect(store.accounts['acct-a']?.lastBalanceTotal).toBe(450)

    // 2 hours gap → not attributed
    store = recordConversationRequestEvent(store, {
      atMs: BASE + 20 * MIN, sessionId: 's', accountId: 'acct-a',
      modelKey: 'm', inputTokens: 1000, outputTokens: 100, priceFactor: 1,
    })
    store = applyConversationBalanceSample(store, BASE + 130 * MIN, sampleTotal(380))
    expect(summarizeConversationCredits(store, BASE - 1, BASE + 200 * MIN).totalMeasuredSpent).toBe(0)
  })

  it('merges request failures/failover cleanly: cached tokens are a subset and never negative', () => {
    const w = requestWeightOf({
      atMs: BASE, accountId: 'a', modelKey: 'm', inputTokens: 1000, outputTokens: 100,
      cachedTokens: 800, priceFactor: 1,
    })
    // 200 non-cached input + 80 weighted cached + 100 output = 380
    expect(w).toBe(380)
    expect(conversationKeyOf(undefined)).toBe(UNASSIGNED_SESSION_KEY)
    expect(conversationKeyOf('  abc  ')).toBe('abc')
  })

  it('normalizes malformed persisted stores safely and round-trips valid ones', () => {
    expect(normalizeConversationCreditStore(null)).toBeUndefined()
    expect(normalizeConversationCreditStore({ version: 2, accounts: {}, buckets: [] })).toBeUndefined()
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sampleTotal(100))
    store = recordConversationRequestEvent(store, {
      atMs: BASE + MIN, sessionId: 'sess-1', accountId: 'acct-a',
      modelKey: 'm', inputTokens: 200, outputTokens: 50, priceFactor: 1,
    })
    store = applyConversationBalanceSample(store, BASE + 3 * MIN, sampleTotal(90))
    const json = JSON.parse(JSON.stringify(store))
    const restored = normalizeConversationCreditStore(json)
    expect(restored).toBeDefined()
    const s1 = summarizeConversationCredits(store, BASE - 1, BASE + 60 * MIN)
    const s2 = summarizeConversationCredits(restored!, BASE - 1, BASE + 60 * MIN)
    expect(s2.estimatedCredits).toBeCloseTo(s1.estimatedCredits, 6)
    expect(s2.rows[0]?.sessionId).toBe('sess-1')

    // Merge keeps newer balance baseline and does not duplicate settled aggregates
    const merged = mergeConversationCreditStores(store, restored!)
    expect(summarizeConversationCredits(merged, BASE - 1, BASE + 60 * MIN).estimatedCredits).toBeCloseTo(10, 6)
  })
})
