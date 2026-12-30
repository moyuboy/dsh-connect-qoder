import { describe, expect, it } from 'vitest'
import {
  applyConversationBalanceSample,
  emptyConversationCreditStore,
  normalizeConversationCreditStore,
  recordConversationRequestEvent,
  summarizeConversationCredits,
  validateConversationCreditStoreForWrite,
  type QoderConversationCreditStore,
} from '../src/conversation-credit.ts'

const BASE = new Date(2026, 11, 25, 10, 0, 0).getTime()
const DAY_START = new Date(2026, 11, 25, 0, 0, 0).getTime()
const DAY_END = new Date(2026, 11, 26, 0, 0, 0).getTime()
const MIN = 60_000

function settledStore(): QoderConversationCreditStore {
  let store = emptyConversationCreditStore()
  store = applyConversationBalanceSample(store, BASE, new Map([['acct-a', { total: 100 }]]))
  store = recordConversationRequestEvent(store, {
    id: 'evt-1',
    atMs: BASE + MIN,
    sessionId: 'sess-1',
    accountId: 'acct-a',
    modelKey: 'model-x',
    inputTokens: 1000,
    outputTokens: 100,
    priceFactor: 1,
  })
  return applyConversationBalanceSample(store, BASE + 2 * MIN, new Map([['acct-a', { total: 90 }]]))
}

function storeWithFutureFields(): Record<string, any> {
  const raw = JSON.parse(JSON.stringify(settledStore())) as Record<string, any>
  raw.futureRoot = 'keep-root'
  raw.accounts['acct-a'].futureAccount = 'keep-account'
  raw.accounts['acct-a'].lastExpiringSoon = 5
  raw.accounts['acct-a'].lastNearestExpiryMs = BASE + MIN
  raw.aggregates[0].futureAggregate = 'keep-aggregate'
  raw.aggregates[0].recentTurns[0].futureTurn = 'keep-turn'
  return raw
}

describe('conversation credit extension-field persistence', () => {
  it('keeps unknown store-root fields through strict read, normal sampling updates and restart reads', () => {
    const strict = validateConversationCreditStoreForWrite(storeWithFutureFields())
    expect(strict).toBeDefined()
    expect((strict as unknown as Record<string, unknown>)['futureRoot']).toBe('keep-root')

    const updated = applyConversationBalanceSample(
      strict!,
      BASE + 3 * MIN,
      new Map([['acct-a', { total: 85 }]]),
      ['acct-a'],
    )
    expect((updated as unknown as Record<string, unknown>)['futureRoot']).toBe('keep-root')

    const restarted = normalizeConversationCreditStore(JSON.parse(JSON.stringify(updated)))
    expect((restarted as unknown as Record<string, unknown>)['futureRoot']).toBe('keep-root')
    const revalidated = validateConversationCreditStoreForWrite(JSON.parse(JSON.stringify(updated)))
    expect((revalidated as unknown as Record<string, unknown>)['futureRoot']).toBe('keep-root')
  })

  it('keeps unknown account fields while a successful sample replaces only known balance fields', () => {
    const strict = validateConversationCreditStoreForWrite(storeWithFutureFields())
    expect(strict).toBeDefined()

    const updated = applyConversationBalanceSample(
      strict!,
      BASE + 3 * MIN,
      new Map([['acct-a', { total: 85 }]]),
      ['acct-a'],
    )
    const account = updated.accounts['acct-a'] as unknown as Record<string, unknown>
    expect(account['futureAccount']).toBe('keep-account')
    expect(account).toMatchObject({
      lastBalanceAtMs: BASE + 3 * MIN,
      lastBalanceTotal: 85,
      lastAttemptAtMs: BASE + 3 * MIN,
    })
    expect(account['lastExpiringSoon']).toBeUndefined()
    expect(account['lastNearestExpiryMs']).toBeUndefined()

    const restarted = normalizeConversationCreditStore(JSON.parse(JSON.stringify(updated)))
    expect((restarted?.accounts['acct-a'] as unknown as Record<string, unknown>)['futureAccount']).toBe('keep-account')
    const revalidated = validateConversationCreditStoreForWrite(JSON.parse(JSON.stringify(updated)))
    expect((revalidated?.accounts['acct-a'] as unknown as Record<string, unknown>)['futureAccount']).toBe('keep-account')
  })

  it('keeps unknown aggregate and turn fields through normal sampling updates and restart reads', () => {
    const strict = validateConversationCreditStoreForWrite(storeWithFutureFields())
    expect(strict).toBeDefined()
    expect((strict!.aggregates[0] as unknown as Record<string, unknown>)['futureAggregate']).toBe('keep-aggregate')
    expect((strict!.aggregates[0]?.recentTurns[0] as unknown as Record<string, unknown>)['futureTurn']).toBe('keep-turn')

    const updated = applyConversationBalanceSample(
      strict!,
      BASE + 3 * MIN,
      new Map([['acct-a', { total: 85 }]]),
      ['acct-a'],
    )
    expect((updated.aggregates[0] as unknown as Record<string, unknown>)['futureAggregate']).toBe('keep-aggregate')
    expect((updated.aggregates[0]?.recentTurns[0] as unknown as Record<string, unknown>)['futureTurn']).toBe('keep-turn')

    const restarted = normalizeConversationCreditStore(JSON.parse(JSON.stringify(updated)))
    expect((restarted!.aggregates[0] as unknown as Record<string, unknown>)['futureAggregate']).toBe('keep-aggregate')
    expect((restarted!.aggregates[0]?.recentTurns[0] as unknown as Record<string, unknown>)['futureTurn']).toBe('keep-turn')
  })

  it('rebuilds client summary rows and turns from known fields without leaking disk extensions', () => {
    const raw = storeWithFutureFields()
    raw.futureRoot = 'disk-only-root'
    raw.accounts['acct-a'].futureAccount = 'disk-only-account'
    raw.aggregates[0].futureAggregate = 'disk-only-aggregate'
    raw.aggregates[0].recentTurns[0].futureTurn = 'disk-only-turn'
    raw.buckets = [{
      dayStartMs: DAY_START,
      futureBucket: 'disk-only-bucket',
      events: [{
        id: 'evt-pending',
        atMs: BASE + 2 * MIN + 30_000,
        sessionId: 'sess-1',
        accountId: 'acct-a',
        modelKey: 'model-x',
        inputTokens: 10,
        outputTokens: 1,
        priceFactor: 1,
        futureEvent: 'disk-only-event',
      }],
    }]

    const strict = validateConversationCreditStoreForWrite(raw)
    expect(strict).toBeDefined()
    expect(JSON.stringify(strict)).toContain('disk-only-turn')

    const summary = summarizeConversationCredits(strict!, DAY_START, DAY_END)
    expect(summary.rows).toHaveLength(1)
    const row = summary.rows[0]!
    expect(Object.keys(row).sort()).toEqual([
      'accountIds',
      'cachedTokens',
      'estimatedCredits',
      'firstAtMs',
      'inputTokens',
      'lastAtMs',
      'modelCounts',
      'outputTokens',
      'primaryModelKey',
      'sessionId',
      'turns',
      'turnsDetail',
    ])
    expect(row).toMatchObject({
      sessionId: 'sess-1',
      turns: 2,
      estimatedCredits: 10,
      modelCounts: { 'model-x': 2 },
    })
    expect(row.turnsDetail).toHaveLength(2)
    const allowedTurnKeys = new Set([
      'key',
      'atMs',
      'accountId',
      'modelKey',
      'inputTokens',
      'outputTokens',
      'cachedTokens',
      'estimatedCredits',
      'weight',
      'pending',
      'unmeasured',
    ])
    for (const turn of row.turnsDetail) {
      expect(Object.keys(turn).filter(key => !allowedTurnKeys.has(key))).toEqual([])
    }
    expect(summary.pendingTurns).toBe(1)
    expect(JSON.stringify(summary)).not.toContain('disk-only')
    expect(JSON.stringify(summary)).not.toContain('future')
  })
})
