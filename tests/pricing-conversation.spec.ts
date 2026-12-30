import { describe, expect, it } from 'vitest'
import {
  modelDisplayName,
  parseUpstreamModel,
  type QoderModelInfo,
} from '../src/catalog.ts'
import {
  displayMultiplierOf,
} from '../src/promo.ts'
import * as Promo from '../src/promo.ts'
import * as Qoder from '../src/index.ts'
import { Config } from '../src/index.ts'
import { toPersistedCatalogEntry, type QoderWebModel } from '../src/status-paths.ts'
import { poolModelOf } from '../src/account-pool.ts'
import {
  applyConversationBalanceSample,
  emptyConversationCreditStore,
  recordConversationRequestEvent,
  requestWeightOf,
  summarizeConversationCredits,
} from '../src/conversation-credit.ts'
import type { QoderUpstreamModel } from '../src/upstream.ts'

const LIVE = new Date('2026-10-21T15:00:00Z') // 23:00 Asia/Shanghai
const DARK = new Date('2026-10-21T04:00:00Z') // 12:00 Asia/Shanghai
const BASE = new Date(2026, 11, 25, 10, 0, 0).getTime()
const DAY_START = new Date(2026, 11, 25, 0, 0, 0).getTime()
const DAY_END = new Date(2026, 11, 26, 0, 0, 0).getTime()
const MIN = 60_000

function raw(overrides: Record<string, unknown> = {}): QoderUpstreamModel {
  return {
    key: 'dmodel',
    display_name: 'DeepSeek-V4-Pro',
    enable: true,
    is_default: false,
    is_vl: true,
    is_reasoning: true,
    is_free: false,
    price_factor: 0.1,
    max_input_tokens: 200_000,
    max_output_tokens: 32_768,
    thinking_config: undefined,
    context_config: undefined,
    raw: {},
    ...overrides,
  } as QoderUpstreamModel
}

/** 上游 snake_case 的 promotion 原样形状（parseUpstreamModel 会自己解析）。 */
function rawPromo(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    active: true,
    window_start: '00:00',
    window_end: '00:00',
    badge: { zh: '错峰 4 折', en: 'Off-Peak 60% off' },
    timezone: 'Asia/Shanghai',
    discount_factor: 0.5,
    ...overrides,
  }
}

function weightOf(info: QoderModelInfo, now: Date = LIVE): number | null {
  return Promo.conversationWeightMultiplierOf(info, now)
}

describe('展示倍率：未知只回退显示，不伪装成已知 1 倍', () => {
  it('null/undefined/非法基准倍率仅显示回退 x1.00', () => {
    expect(displayMultiplierOf({ priceFactor: null } as never, LIVE)).toBe(1)
    expect(displayMultiplierOf({ priceFactor: undefined } as never, LIVE)).toBe(1)
    expect(displayMultiplierOf({ priceFactor: Number.NaN } as never, LIVE)).toBe(1)
    expect(modelDisplayName({ ...parseUpstreamModel(raw()), priceFactor: null }, LIVE)).toBe('DeepSeek-V4-Pro · x1.00')
  })

  it('正常显示倍率不回归：原始值与活动两位小数展示保持原设计', () => {
    expect(displayMultiplierOf({ priceFactor: 0.79 }, LIVE)).toBe(0.79)
    const tiny = parseUpstreamModel(raw({
      price_factor: 0.004,
      raw: { promotion: rawPromo({ discount_factor: 0.5 }) },
    }))
    expect(displayMultiplierOf(tiny, LIVE)).toBe(0)
    const half = parseUpstreamModel(raw({
      price_factor: 0.5,
      raw: { promotion: rawPromo({ discount_factor: 0.4 }) },
    }))
    expect(displayMultiplierOf(half, LIVE)).toBe(0.2)
  })
})

describe('统计权重倍率：免费固定 0、原始精度、未知 null', () => {
  it('明确免费模型统计权重固定 0，即使原价缺失/正数/活动生效', () => {
    const cases = [
      raw({ is_free: true, price_factor: undefined }),
      raw({ is_free: true, price_factor: 0.4 }),
      raw({ is_free: true, price_factor: 0.4, raw: { promotion: rawPromo({ discount_factor: 0.5 }) } }),
    ]
    for (const source of cases) {
      const info = parseUpstreamModel(source)
      expect(info.isFree).toBe(true)
      expect(weightOf(info)).toBe(0)
    }
  })

  it('付费模型有效原始倍率用原始精度，不采用展示的两位小数舍入', () => {
    const tiny = parseUpstreamModel(raw({
      is_free: false,
      price_factor: 0.004,
      raw: { promotion: rawPromo({ discount_factor: 0.5 }) },
    }))
    expect(weightOf(tiny)).toBeCloseTo(0.002, 12)
    expect(displayMultiplierOf(tiny, LIVE)).toBe(0)
    const plain = parseUpstreamModel(raw({ is_free: false, price_factor: 0.004 }))
    expect(weightOf(plain)).toBe(0.004)
    const drift = parseUpstreamModel(raw({
      is_free: false,
      price_factor: 0.333,
      raw: { promotion: rawPromo({ discount_factor: 0.5 }) },
    }))
    expect(weightOf(drift)).toBeCloseTo(0.1665, 12)
    expect(displayMultiplierOf(drift, LIVE)).toBe(0.17)
  })

  it('付费模型原始倍率缺失/负数/NaN/Infinity 时统计倍率为 null（未知）', () => {
    for (const price of [undefined, -0.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const info = parseUpstreamModel(raw({ is_free: false, price_factor: price as never }))
      expect(info.priceFactor, `price_factor=${String(price)}`).toBeNull()
      expect(weightOf(info), `price_factor=${String(price)}`).toBeNull()
    }
  })

  it('活动折扣用于统计时保留未舍入值，且仍按窗口与可信折扣判定', () => {
    const gated = parseUpstreamModel(raw({
      is_free: false,
      price_factor: 0.1,
      raw: {
        promotion: rawPromo({
          discount_factor: 0.5,
          window_start: '22:00',
          window_end: '08:00',
        }),
      },
    }))
    expect(weightOf(gated, LIVE)).toBe(0.05)
    expect(weightOf(gated, DARK)).toBe(0.1)
    const invalidDiscount = parseUpstreamModel(raw({
      is_free: false,
      price_factor: 0.1,
      raw: { promotion: rawPromo({ discount_factor: 1.5 }) },
    }))
    expect(weightOf(invalidDiscount)).toBe(0.1)
  })

  it('付费模型显式 0 倍率保持 0（不是未知）', () => {
    const info = parseUpstreamModel(raw({ is_free: false, price_factor: 0 }))
    expect(info.isFree).toBe(false)
    expect(info.priceFactor).toBe(0)
    expect(weightOf(info)).toBe(0)
  })
})

describe('持久化目录 modelFromStored 与 fallback 保持同一契约', () => {
  function stored(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      key: 'm',
      displayName: 'M',
      contextWindow: 200_000,
      maxOutputTokens: 32_768,
      supportsImages: true,
      supportsThinking: true,
      canDisableThinking: false,
      isDefault: false,
      isFree: false,
      isNew: false,
      ...overrides,
    }
  }

  it('isFree 固定 0；付费未知/非法为 null；有效原始倍率保留', () => {
    const fromStored = (Qoder as unknown as {
      modelFromStored: (raw: Record<string, unknown>) => QoderModelInfo | undefined
    }).modelFromStored
    expect(fromStored(stored({ isFree: true, priceFactor: 0.4 }))?.priceFactor).toBe(0)
    expect(fromStored(stored({ isFree: true }))?.priceFactor).toBe(0)
    expect(fromStored(stored({ isFree: false }))?.priceFactor).toBeNull()
    expect(fromStored(stored({ isFree: false, priceFactor: -1 }))?.priceFactor).toBeNull()
    expect(fromStored(stored({ isFree: false, priceFactor: Number.NaN }))?.priceFactor).toBeNull()
    expect(fromStored(stored({ isFree: false, priceFactor: 0.004 }))?.priceFactor).toBe(0.004)
  })
})

describe('目录投影与落盘往返', () => {
  function row(overrides: Partial<QoderWebModel> = {}): QoderWebModel {
    return {
      key: 'm',
      name: 'M',
      contextWindow: 200_000,
      nativeContextWindow: 200_000,
      maxTokens: 32_768,
      creditMultiplier: 0.1,
      isFree: false,
      isDefault: false,
      isNew: false,
      ...overrides,
    }
  }

  it('未知倍率不落成 1；免费折算成 0；有效原始精度保留并穿过真实 Config', () => {
    const fromStored = (Qoder as unknown as {
      modelFromStored: (raw: Record<string, unknown>) => QoderModelInfo | undefined
    }).modelFromStored
    const entries = [
      toPersistedCatalogEntry(row({ key: 'paid-unknown', creditMultiplier: null as never })),
      toPersistedCatalogEntry(row({ key: 'free-mispriced', creditMultiplier: 0.4, isFree: true })),
      toPersistedCatalogEntry(row({ key: 'tiny', creditMultiplier: 0.004 })),
    ]
    const unknownEntry = entries[0] as unknown as Record<string, unknown>
    expect('priceFactor' in unknownEntry).toBe(false)
    expect((entries[1] as unknown as Record<string, unknown>)['priceFactor']).toBe(0)
    expect((entries[2] as unknown as Record<string, unknown>)['priceFactor']).toBe(0.004)

    const regions = (Config as unknown as { dict: { regions: (input: unknown) => unknown } }).dict.regions
    const out = regions({ cn: { lastCatalog: entries } })
    const unwrapped = (out as { get(): unknown }).get() as {
      cn: { lastCatalog: Array<Record<string, unknown>> }
    }
    const read = unwrapped.cn.lastCatalog.map(entry => fromStored(entry))
    expect(read[0]?.priceFactor).toBeNull()
    expect(read[0]?.isFree).toBe(false)
    expect(read[1]?.priceFactor).toBe(0)
    expect(read[1]?.isFree).toBe(true)
    expect(read[2]?.priceFactor).toBe(0.004)
  })

  it('pool 投影：未知倍率不写成 0 也不写成 1；明确免费仍折叠成 0', () => {
    const unknown = poolModelOf({
      key: 'u', displayName: 'U', isFree: false, priceFactor: null, contextWindow: 200_000,
    })
    expect(unknown.creditMultiplier).toBeUndefined()
    const free = poolModelOf({
      key: 'f', displayName: 'F', isFree: true, priceFactor: 0.4, contextWindow: 200_000,
    })
    expect(free.creditMultiplier).toBe(0)
    const tiny = poolModelOf({
      key: 't', displayName: 'T', isFree: false, priceFactor: 0.004, contextWindow: 200_000,
    })
    expect(tiny.creditMultiplier).toBe(0.004)
    const invalid = poolModelOf({
      key: 'i', displayName: 'I', isFree: false, priceFactor: Number.NaN, contextWindow: 200_000,
    })
    expect(invalid.creditMultiplier).toBeUndefined()
  })
})

describe('对话统计接入：未知不默认 1、极低倍率不归零', () => {
  function sample(total: number): Map<string, { total: number }> {
    return new Map([['acct-a', { total }]])
  }

  it('付费未知倍率让扣费窗口记未计量/未归属，不按 1 倍分摊', () => {
    const info = parseUpstreamModel(raw({ is_free: false, price_factor: undefined }))
    const multiplier = weightOf(info)
    expect(multiplier).toBeNull()
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sample(100))
    store = recordConversationRequestEvent(store, {
      id: 'r-unknown', atMs: BASE + MIN, sessionId: 'sess-unknown',
      accountId: 'acct-a', modelKey: info.key,
      inputTokens: 1000, outputTokens: 100, priceFactor: multiplier,
    })
    store = applyConversationBalanceSample(store, BASE + 2 * MIN, sample(90))
    const summary = summarizeConversationCredits(store, DAY_START, DAY_END)
    expect(summary.totalMeasuredSpent).toBe(10)
    expect(summary.estimatedCredits).toBe(0)
    expect(summary.unattributedSpent).toBe(10)
    expect(summary.unmeasuredTurns).toBe(1)
    expect(summary.pendingTurns).toBe(0)
  })

  it('有效极低倍率（0.004 × 0.5）仍产生正权重并正常分摊，不因展示舍入变成免费', () => {
    const info = parseUpstreamModel(raw({
      is_free: false,
      price_factor: 0.004,
      raw: { promotion: rawPromo({ discount_factor: 0.5 }) },
    }))
    const multiplier = weightOf(info)
    expect(multiplier).toBeCloseTo(0.002, 12)
    const event = {
      id: 'r-tiny', atMs: BASE + MIN, sessionId: 'sess-tiny',
      accountId: 'acct-a', modelKey: info.key,
      inputTokens: 1000, outputTokens: 100, priceFactor: multiplier,
    }
    expect(requestWeightOf(event)).toBeGreaterThan(0)
    let store = emptyConversationCreditStore()
    store = applyConversationBalanceSample(store, BASE, sample(100))
    store = recordConversationRequestEvent(store, event)
    store = applyConversationBalanceSample(store, BASE + 2 * MIN, sample(90))
    const summary = summarizeConversationCredits(store, DAY_START, DAY_END)
    expect(summary.estimatedCredits).toBeCloseTo(10, 9)
    expect(summary.unattributedSpent).toBe(0)
    expect(summary.unmeasuredTurns).toBe(0)
    expect(summary.rows[0]?.estimatedCredits).toBeCloseTo(10, 9)
  })
})
