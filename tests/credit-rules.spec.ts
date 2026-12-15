import { describe, expect, it } from 'vitest'
import {
  baseCreditExpiresAtMs,
  creditsOf,
  creditsTotal,
  dedicatedCountedInTotal,
  usableCreditExpiryMs,
} from '../src/credit-rules.ts'
import { mergePoolProbesInto, probeSupersedes } from '../src/probe.ts'
import { shouldAnnounceFailoverOnce, clearAnnouncedFailoversFrom } from '../src/index.ts'
import type { QoderUsage } from '../src/upstream.ts'
import type { QoderPoolProbe } from '../src/account-pool.ts'

/**
 * 全部金额与时刻都是合成假值，不来自任何真实账号（见 AGENTS.md 隐私规则）。
 */
const BASE = 888
const ADDON = 777
const QWEN = 666
const QBOT = 555
const ORG = 444
const FUTURE = Date.UTC(2027, 0, 1)
const SENTINEL = 253402214400000

const qwen = {
  id: 'pkg-qwen', remaining: QWEN, total: QWEN + 10, expiresAtMs: FUTURE,
  title: { zh: 'Qwen 专属积分', en: 'Qwen Exclusive Credits' },
} as const
const qbot = {
  id: 'pkg-qbot', remaining: QBOT, total: QBOT + 10, expiresAtMs: FUTURE,
  title: { zh: 'Qoder Bot 专属积分', en: 'Qoder Bot Exclusive Credits' },
} as const

describe('credit-rules：合计口径', () => {
  it('合计 = 基础 + 加量 + 计入合计的专属积分（Qwen）；Bot 只展示不计入', () => {
    const usage: QoderUsage = {
      userQuota: { total: BASE + 100, used: 100 },
      addOnQuota: { total: ADDON, used: 0 },
      orgResourcePackage: { cap: ORG, used: 0 },
      dedicatedResourcePackages: [qbot, qwen],
    }
    const view = creditsOf(usage)
    expect(view.total).toBe(BASE + ADDON + QWEN)
    expect(view.packages).toEqual([
      { packageName: 'base', remain: BASE, size: BASE + 100 },
      { packageName: 'addon', remain: ADDON, size: ADDON },
      { packageName: 'org', remain: ORG, size: ORG, counted: false },
    ])
    expect(view.dedicatedPackages?.map(p => ({ id: p.id, remain: p.remain, size: p.size, counted: p.counted }))).toEqual([
      { id: 'pkg-qbot', remain: QBOT, size: QBOT + 10, counted: false },
      { id: 'pkg-qwen', remain: QWEN, size: QWEN + 10, counted: true },
    ])
  })

  it('标题判据只看中英 title（忽略大小写）；title 缺席/非对象不计入', () => {
    expect(dedicatedCountedInTotal({ title: { en: 'QWEN Exclusive Credits' } })).toBe(true)
    expect(dedicatedCountedInTotal({ title: { zh: 'Qwen 专属积分' } })).toBe(true)
    expect(dedicatedCountedInTotal({ title: { en: 'Qoder Bot Exclusive Credits' } })).toBe(false)
    expect(dedicatedCountedInTotal({ id: 'qwen-in-id' })).toBe(false)
    expect(dedicatedCountedInTotal(null)).toBe(false)
    expect(dedicatedCountedInTotal({ title: 'Qwen' })).toBe(false)
  })

  it('团队包 available 三态：缺席与 true 展示，false 隐藏', () => {
    const withOrg = (org: QoderUsage['orgResourcePackage']) => creditsOf({ orgResourcePackage: org })
    expect(withOrg({ cap: ORG, used: 0 })?.packages.map(p => p.packageName)).toEqual(['org'])
    expect(withOrg({ cap: ORG, used: 0, available: true }).packages.map(p => p.packageName)).toEqual(['org'])
    expect(withOrg({ cap: ORG, used: 0, available: false }).packages).toEqual([])
    expect(withOrg({ cap: ORG, used: 0 }).total).toBe(0)
  })
})

describe('credit-rules：到期与边界', () => {
  it('基础积分到期 = expiresAt → refreshAt 回退；无基础积分时不带字段', () => {
    const withBase = creditsOf({ userQuota: { total: BASE, used: 0 }, expiresAt: FUTURE })
    expect(withBase.baseExpiresAtMs).toBe(FUTURE)
    expect(creditsOf({ userQuota: { total: BASE, used: 0 }, refreshAt: FUTURE }).baseExpiresAtMs).toBe(FUTURE)
    expect(creditsOf({ userQuota: { total: BASE, used: 0 }, expiresAt: SENTINEL, refreshAt: FUTURE }).baseExpiresAtMs).toBe(FUTURE)
    expect(creditsOf({ addOnQuota: { total: ADDON, used: 0 }, expiresAt: FUTURE }).baseExpiresAtMs).toBeUndefined()
    expect(creditsOf({ userQuota: { total: 0, used: 0 }, expiresAt: FUTURE }).baseExpiresAtMs).toBeUndefined()
  })

  it('哨兵 / 0 / 负数 / 非数字 / 非有限值一律视为无可用时刻', () => {
    for (const bad of [SENTINEL, Date.UTC(9000, 0, 1), 0, -1, NaN, Infinity, '2027-01-01']) {
      expect(usableCreditExpiryMs(bad)).toBeUndefined()
    }
    expect(usableCreditExpiryMs(FUTURE)).toBe(FUTURE)
    const view = creditsOf({
      userQuota: { total: BASE, used: 0 },
      expiresAt: SENTINEL,
      refreshAt: SENTINEL,
      dedicatedResourcePackages: [{ id: 'd1', remaining: 1, expiresAtMs: SENTINEL }],
    })
    expect(view.baseExpiresAtMs).toBeUndefined()
    expect(view.planExpiresAtMs).toBeUndefined()
    expect(view.dedicatedPackages?.[0]?.expiresAtMs).toBeUndefined()
  })

  it('非有限数按缺席处理：不进入合计，也不产生 NaN/Infinity', () => {
    const view = creditsOf({
      userQuota: { total: Infinity, used: 0 },
      addOnQuota: { total: NaN, used: 0 },
      orgResourcePackage: { cap: Infinity, used: 0 },
      dedicatedResourcePackages: [
        { id: 'bad', remaining: Infinity, total: 10, title: { en: 'Qwen credits' } },
        { id: 'bad2', remaining: 10, total: NaN, title: { en: 'Qwen credits' } },
      ],
    })
    // 第二笔标题含 Qwen、remaining=10 是有限数，因此计入 10；total=NaN 只让 size 缺席。
    expect(view.total).toBe(10)
    expect(Number.isFinite(view.total)).toBe(true)
    expect(view.packages).toEqual([])
    expect(view.dedicatedPackages?.[0]?.remain).toBeUndefined()
    expect(view.dedicatedPackages?.[1]?.size).toBeUndefined()
  })

  it('畸形 dedicated 输入：非数组/空数组/非对象元素不抛错', () => {
    expect(() => creditsOf({ dedicatedResourcePackages: 'bad' as never })).not.toThrow()
    expect(creditsOf({ dedicatedResourcePackages: null as never }).dedicatedPackages).toBeUndefined()
    expect(creditsOf({ dedicatedResourcePackages: [null, 3, [], { id: 'ok', remaining: 2 }] as never }).dedicatedPackages?.map(p => p.id))
      .toEqual(['ok'])
  })

  it('空数据语义：creditsOf({}) 为 total 0 空 packages；creditsTotal({}) 为 undefined；合法数据两者一致', () => {
    expect(creditsOf({})).toMatchObject({ total: 0, packages: [], expiringSoon: 0 })
    expect(creditsTotal({})).toBeUndefined()
    expect(creditsTotal(null)).toBeUndefined()
    const usage: QoderUsage = {
      userQuota: { total: BASE, used: 0 },
      addOnQuota: { total: ADDON, used: 0 },
      dedicatedResourcePackages: [qwen, qbot],
    }
    expect(creditsTotal(usage)).toBe(creditsOf(usage).total)
    expect(creditsTotal(usage)).toBe(BASE + ADDON + QWEN)
  })

  it('baseCreditExpiresAtMs 对空/非法 usage 防御', () => {
    expect(baseCreditExpiresAtMs(null)).toBeUndefined()
    expect(baseCreditExpiresAtMs(undefined)).toBeUndefined()
    expect(baseCreditExpiresAtMs({ expiresAt: FUTURE })).toBe(FUTURE)
  })
})

describe('pool probe 合并：观测时间不倒退', () => {
  const probe = (outcome: QoderPoolProbe['outcome'], atMs: number): QoderPoolProbe => ({ outcome, atMs, source: 'test-batch' })

  it('更新的观测覆盖旧值；旧观测被拒收且不写回运行态', () => {
    const runtime: Record<string, QoderPoolProbe> = { 'pat-0000000000000000': probe('unavailable', 200) }
    const applied = mergePoolProbesInto(runtime, {
      'pat-0000000000000000': probe('ok', 100),
    })
    expect(applied).toEqual({})
    expect(runtime['pat-0000000000000000']?.atMs).toBe(200)
    expect(probeSupersedes(probe('ok', 200), probe('unavailable', 300))).toBe(true)
    expect(probeSupersedes(probe('ok', 300), probe('unavailable', 200))).toBe(false)
  })

  it('同等时间可幂等重放；缺 atMs 时以新值胜出', () => {
    const runtime: Record<string, QoderPoolProbe> = { a: probe('ok', 100) }
    const applied = mergePoolProbesInto(runtime, { a: probe('unavailable', 100) })
    expect(applied.a?.outcome).toBe('unavailable')
    expect(probeSupersedes(undefined, probe('ok', 0))).toBe(true)
  })
})

describe('failover 播报：正向语义 + 恢复后可再说', () => {
  it('第一次 true，同键之后 false；换接管账号是新事实', () => {
    const seen = new Map<string, number>()
    const fact = { fromAccountId: 'pat-0000000000000000', toAccountId: 'pat-1111111111111111', kind: 'rate-limited' }
    expect(shouldAnnounceFailoverOnce(seen, fact)).toBe(true)
    expect(shouldAnnounceFailoverOnce(seen, fact)).toBe(false)
    expect(shouldAnnounceFailoverOnce(seen, { ...fact, toAccountId: 'pat-2222222222222222' })).toBe(true)
  })

  it('账号恢复清理记录后，同样的失败可以再播报一次', () => {
    const seen = new Map<string, number>()
    const fact = { fromAccountId: 'pat-0000000000000000', toAccountId: 'pat-1111111111111111', kind: 'quota-exhausted' }
    expect(shouldAnnounceFailoverOnce(seen, fact)).toBe(true)
    expect(shouldAnnounceFailoverOnce(seen, fact)).toBe(false)
    clearAnnouncedFailoversFrom(seen, fact.fromAccountId)
    expect(shouldAnnounceFailoverOnce(seen, fact)).toBe(true)
  })
})
