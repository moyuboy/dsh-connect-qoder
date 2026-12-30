import { describe, expect, it } from 'vitest'
import {
  applyCreditLedgerSample,
  creditLedgerTotalsInRange,
  creditLedgerFromSnapshot,
  emptyCreditLedger,
  localDayStartMs,
  mergeCreditLedgers,
  normalizeCreditLedger,
  type QoderCreditLedger,
} from '../src/credit-ledger.ts'
import type { QoderPoolCredits } from '../src/account-pool.ts'

const at = (day: number, hour = 12, minute = 0): number => new Date(2026, 11, day, hour, minute, 0, 0).getTime()
const read = (total: number, expiringSoon = 0, nearestExpiryMs?: number): QoderPoolCredits => ({
  total,
  expiringSoon,
  ...(nearestExpiryMs === undefined ? {} : { nearestExpiryMs }),
})
const sample = (atMs: number, readings: Record<string, QoderPoolCredits>, extra?: { failed?: string[], probeOverlap?: boolean, maxGapMs?: number }) => ({
  atMs,
  attemptedAccountIds: [...Object.keys(readings), ...(extra?.failed ?? [])],
  readings: new Map(Object.entries(readings)),
  ...(extra?.probeOverlap === undefined ? {} : { probeOverlap: extra.probeOverlap }),
  ...(extra?.maxGapMs === undefined ? {} : { maxGapMs: extra.maxGapMs }),
})

describe('credit ledger sample arithmetic', () => {
  it('builds only a baseline on the first successful sample', () => {
    const ledger = applyCreditLedgerSample(emptyCreditLedger(), sample(at(23), { a: read(1000) }))
    expect(ledger.startedAtMs).toBe(at(23))
    expect(ledger.accounts.a?.baseline).toMatchObject({ atMs: at(23), total: 1000, expiringSoon: 0 })
    expect(ledger.buckets).toHaveLength(1)
    expect(ledger.buckets[0]).toMatchObject({ spent: 0, granted: 0, expired: 0, unknown: 0, samples: 1 })
  })

  it('records a balance drop as spent and a rise as granted, not negative spend', () => {
    let ledger = applyCreditLedgerSample(emptyCreditLedger(), sample(at(23, 10), { a: read(1000) }))
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 5), { a: read(960) }))
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 10), { a: read(1100) }))
    expect(ledger.buckets[0]).toMatchObject({ spent: 40, granted: 140, expired: 0, unknown: 0, samples: 3 })
    expect(ledger.lastSuccessAtMs).toBe(at(23, 10, 10))
  })

  it('classifies a drop at a known expiry as expired/unknown instead of spent', () => {
    const expiry = at(23, 10, 5)
    let ledger = applyCreditLedgerSample(emptyCreditLedger(), sample(at(23, 10), { a: read(1000, 100, expiry) }))
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 6), { a: read(900, 0) }))
    expect(ledger.buckets[0]).toMatchObject({ spent: 0, expired: 100, unknown: 0 })
    let mixed = applyCreditLedgerSample(emptyCreditLedger(), sample(at(23, 10), { a: read(1000, 100, expiry) }))
    mixed = applyCreditLedgerSample(mixed, sample(at(23, 10, 6), { a: read(800, 0) }))
    expect(mixed.buckets[0]).toMatchObject({ spent: 0, expired: 0, unknown: 200 })
  })

  it('does not attribute a balance change across a long sampling gap', () => {
    let ledger = applyCreditLedgerSample(emptyCreditLedger(), sample(at(23, 8), { a: read(1000) }))
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 12), { a: read(600) }, { maxGapMs: 60 * 60_000 }))
    expect(ledger.buckets[0]).toMatchObject({ spent: 0, samples: 2 })
    expect(ledger.gaps).toEqual([{ fromMs: at(23, 8), toMs: at(23, 12) }])
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 12, 5), { a: read(560) }, { maxGapMs: 60 * 60_000 }))
    expect(ledger.buckets[0]?.spent).toBe(40)
  })

  it('marks failed accounts without treating them as zero and still records successful peers', () => {
    let ledger = applyCreditLedgerSample(emptyCreditLedger(), sample(at(23, 10), { a: read(1000), b: read(500) }))
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 5), { a: read(980) }, { failed: ['b'] }))
    expect(ledger.accounts.a?.baseline?.total).toBe(980)
    expect(ledger.accounts.b?.baseline?.total).toBe(500)
    expect(ledger.accounts.b?.lastSuccessAtMs).toBe(at(23, 10))
    expect(ledger.accounts.b?.lastError).toBe('unknown')
    expect(ledger.buckets.find(bucket => bucket.accountId === 'a')).toMatchObject({ spent: 20, samples: 2 })
    expect(ledger.buckets.find(bucket => bucket.accountId === 'b')?.samples).toBe(1)
  })

  it('clears root lastError after a failed sample is followed by a successful read', () => {
    let ledger = applyCreditLedgerSample(emptyCreditLedger(), sample(at(23, 10), { a: read(1000) }))
    expect(ledger.lastError).toBeUndefined()

    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 1), {}, { failed: ['a'] }))
    expect(ledger.accounts.a?.lastError).toBe('unknown')
    expect(ledger.lastError).toBe('unknown')

    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 2), { a: read(990) }))
    expect(ledger.accounts.a?.lastError).toBeUndefined()
    expect(ledger.lastError).toBeUndefined()
  })

  it('derives root lastError from account states across partial and full recovery', () => {
    let ledger = applyCreditLedgerSample(emptyCreditLedger(), sample(at(23, 10), { a: read(1000), b: read(500) }))
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 1), { a: read(990) }, { failed: ['b'] }))
    expect(ledger.accounts.a?.lastError).toBeUndefined()
    expect(ledger.accounts.b?.lastError).toBe('unknown')
    expect(ledger.lastError).toBe('unknown')

    // Another successful sample for account a must not hide b's unresolved failure.
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 2), { a: read(980) }))
    expect(ledger.accounts.b?.lastError).toBe('unknown')
    expect(ledger.lastError).toBe('unknown')

    // All accounts failing keeps an explicit regional error.
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 3), {}, { failed: ['a', 'b'] }))
    expect(ledger.accounts.a?.lastError).toBe('unknown')
    expect(ledger.accounts.b?.lastError).toBe('unknown')
    expect(ledger.lastError).toBe('unknown')

    // Partial recovery: a is healthy again, b is still failing.
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 4), { a: read(970) }))
    expect(ledger.accounts.a?.lastError).toBeUndefined()
    expect(ledger.accounts.b?.lastError).toBe('unknown')
    expect(ledger.lastError).toBe('unknown')

    // Full recovery clears the regional error.
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 5), { a: read(960), b: read(490) }))
    expect(ledger.accounts.a?.lastError).toBeUndefined()
    expect(ledger.accounts.b?.lastError).toBeUndefined()
    expect(ledger.lastError).toBeUndefined()
  })

  it('ignores duplicate and out-of-order samples', () => {
    const first = sample(at(23, 10), { a: read(1000) })
    let ledger = applyCreditLedgerSample(emptyCreditLedger(), first)
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 5), { a: read(900) }))
    const before = ledger.buckets[0]
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10), { a: read(700) }))
    expect(ledger.buckets[0]).toEqual(before)
    expect(ledger.accounts.a?.baseline?.total).toBe(900)
  })

  it('flags probe overlap without changing the consumed amount', () => {
    let ledger = applyCreditLedgerSample(emptyCreditLedger(), sample(at(23, 10), { a: read(1000) }))
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10, 5), { a: read(980) }, { probeOverlap: true }))
    expect(ledger.buckets[0]?.spent).toBe(20)
    expect(ledger.buckets[0]?.probeOverlap).toBe(true)
  })

  it('sums buckets over a range and keeps the per-account split', () => {
    let ledger = applyCreditLedgerSample(emptyCreditLedger(), sample(at(22, 10), { a: read(1000), b: read(500) }))
    ledger = applyCreditLedgerSample(ledger, sample(at(22, 10, 5), { a: read(950), b: read(500) }))
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 10), { a: read(900), b: read(450) }, { maxGapMs: 48 * 60 * 60_000 }))
    const sinceToday = creditLedgerTotalsInRange(ledger, localDayStartMs(at(23)), localDayStartMs(at(24)))
    expect(sinceToday.total).toMatchObject({ spent: 100, samples: 2 })
    expect(sinceToday.accounts.a?.spent).toBe(50)
    expect(sinceToday.accounts.b?.spent).toBe(50)
    const all = creditLedgerTotalsInRange(ledger, localDayStartMs(at(22)), localDayStartMs(at(24)))
    expect(all.total.spent).toBe(150)
    expect(all.accounts.a?.granted).toBe(0)
  })

  it('drops buckets older than the 30-day retention window', () => {
    const old = emptyCreditLedger()
    const oldDayStart = localDayStartMs(at(23) - 31 * 86_400_000)
    old.buckets.push({ dayStartMs: oldDayStart, accountId: 'a', spent: 9, granted: 0, expired: 0, unknown: 0, samples: 2 })
    const ledger = applyCreditLedgerSample(old, sample(at(23), { a: read(100) }))
    expect(ledger.buckets.some(bucket => bucket.dayStartMs === oldDayStart)).toBe(false)
  })

  it('merges persisted history with a sample recorded before the startup load resolved', () => {
    let stored = applyCreditLedgerSample(emptyCreditLedger(), sample(at(22, 10), { a: read(1000) }))
    stored = applyCreditLedgerSample(stored, sample(at(22, 10, 5), { a: read(900) }))
    const early = applyCreditLedgerSample(emptyCreditLedger(), sample(at(23, 10), { a: read(800) }))
    const merged = mergeCreditLedgers(stored, early)
    expect(merged.startedAtMs).toBe(at(22, 10))
    expect(merged.accounts.a?.baseline).toMatchObject({ atMs: at(23, 10), total: 800 })
    expect(merged.buckets.reduce((sum, bucket) => sum + bucket.spent, 0)).toBe(100)
    expect(merged.buckets.reduce((sum, bucket) => sum + bucket.samples, 0)).toBe(3)
  })

  it('seeds pre-ledger snapshot baselines without inventing history', () => {
    const seeded = creditLedgerFromSnapshot({
      atMs: at(23, 10),
      readings: { a: read(1000, 20, at(24)), b: read(500) },
    })
    expect(seeded.startedAtMs).toBeUndefined()
    expect(seeded.buckets).toEqual([])
    expect(seeded.accounts.a?.baseline).toMatchObject({ atMs: at(23, 10), total: 1000 })
    const next = applyCreditLedgerSample(seeded, sample(at(23, 10, 5), { a: read(970, 20, at(24)), b: read(500) }))
    expect(next.startedAtMs).toBe(at(23, 10, 5))
    expect(next.buckets.find(bucket => bucket.accountId === 'a')?.spent).toBe(30)
  })
})

describe('credit ledger validation', () => {
  it('round-trips through JSON and keeps only known numeric fields', () => {
    let ledger = applyCreditLedgerSample(emptyCreditLedger(), sample(at(23), { a: read(888, 12, at(24)) }))
    ledger = applyCreditLedgerSample(ledger, sample(at(23, 12, 5), { a: read(840) }))
    const roundTripped = normalizeCreditLedger(JSON.parse(JSON.stringify(ledger)))
    expect(roundTripped).toEqual(ledger)
    const raw = JSON.parse(JSON.stringify({ ...ledger, accountName: 'acct-demo', pat: 'pt-example' }))
    const normalized = normalizeCreditLedger(raw)
    expect(normalized).toBeDefined()
    expect(JSON.stringify(normalized)).not.toContain('acct-demo')
    expect(JSON.stringify(normalized)).not.toContain('pt-example')
  })

  it('rejects corrupt ledgers rather than guessing', () => {
    expect(normalizeCreditLedger(null)).toBeUndefined()
    expect(normalizeCreditLedger({ ...emptyCreditLedger(), version: 2 })).toBeUndefined()
    expect(normalizeCreditLedger({ ...emptyCreditLedger(), buckets: [{ dayStartMs: 1, accountId: '', spent: 0, granted: 0, expired: 0, unknown: 0, samples: 0 }] })).toBeUndefined()
    expect(normalizeCreditLedger({ ...emptyCreditLedger(), buckets: [{ dayStartMs: 1, accountId: 'a', spent: -1, granted: 0, expired: 0, unknown: 0, samples: 0 }] })).toBeUndefined()
  })
})

export type { QoderCreditLedger }
