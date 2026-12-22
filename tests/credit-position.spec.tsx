// @vitest-environment jsdom
/**
 * 积分读数的**席位**可选（对齐 dsh-connect-workbuddy issue #62 / 其 commit
 * f16b05f，MIT，Copyright (c) 2026 LaoDing）。
 *
 * 报告的问题是：装了第三方插件之后，输入框里的积分余额就不显示了。根因是位置
 * 本身——`conversation.input.right`（输入框工具栏）是**共享的 list 插槽**，shell
 * 自己的控件和任何其他 bundle 都注册在那里，而 list 插槽无法保证每个占用者都
 * 可见：谁后注册/占了地方，就可能把读数挤没。
 *
 * 修法是把**席位**变成每个区域的选择：`composer`（默认，没主动选过的人界面不动）
 * 或 `stats`（输入框卡片下方那行常驻栏，shell 在那里渲染自己的轮次/token 统计）。
 *
 * 这里钉住两条**都不是装饰性**的性质：
 *   1. 读写往返——席位能在设置写入后存活，且设置存在之前写下的配置读出来是
 *      `composer`（升级不移屏）；
 *   2. GATE 只在该席位渲染、另一个席位不渲染，读数不会在设置说一套时画两遍
 *      （或一遍都不画）。
 */
import * as React from 'react'
import { act as actFromReact } from 'react'
import { act as actTestUtils } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  nextRegionCampaignsShown,
  nextRegionCreditPosition,
  regionCampaignsShownOf,
  regionCreditPositionOf,
  regionCreditsShownOf,
  unwrapVolatileDeep,
} from '../src/status-paths.ts'
import { ComposerCreditsGate, composerCreditsRegionOf } from '../src/client/ComposerCreditsGate.tsx'
import { ComposerCredits } from '../src/client/ComposerCredits.tsx'
import { QODER_COMPOSER_CSS } from '../src/client/styles.ts'

const act: typeof actFromReact = ((React as unknown as { act?: typeof actFromReact }).act
  ?? actTestUtils) as typeof actFromReact

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** Key-preserving translator: a wrong key shows up as the literal key text. */
const t: any = (key: string, params?: Record<string, unknown>): string => {
  if (params === undefined || params === null) return key
  return [key, ...Object.entries(params).map(([k, v]) => `${k}=${String(v)}`)].join('|')
}

/** A settings scope stub whose snapshot is the given section. */
function scopeOf(value: unknown): any {
  return {
    getSnapshot: () => ({ status: 'ready', value, writable: true }),
    subscribe: () => () => {},
    set: async () => true,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

/**
 * 按插槽的方式渲染 gate，并回报**画出了什么**。
 *
 * 真挂载而不是直接调用组件：gate 读一个 settings scope 并订阅它，所以「席位」
 * 这个决定只存在于 React 的生命周期里。`drawn` 数的是读数自己的根节点——gate
 * 产出的那一个节点——这正是让「只在恰好一个席位渲染」可观测的东西。
 */
async function drawGate(input: {
  position?: 'composer' | 'stats'
  scope?: unknown
  provider?: string
  openSettings?: () => void
}): Promise<{ container: HTMLDivElement, drawn: number }> {
  // 读数会在挂载时取余额；空应答让这条用例只关于**席位**决定，而不是积分。
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ status: 'signed-out', accounts: [] }),
  } as Response)))
  const useProjection = (): unknown => ({ next: { provider: input.provider ?? 'qoder' } })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root: Root = createRoot(container)
  await act(async () => {
    root.render(React.createElement(ComposerCreditsGate, {
      t,
      ...input.position === undefined ? {} : { position: input.position },
      ...input.scope === undefined ? {} : { settingsScope: input.scope as any },
      ...input.openSettings === undefined ? {} : { openSettings: input.openSettings },
      useProjection,
    } as any))
  })
  const drawn = container.querySelectorAll('.dsm-qoder-composer-credits').length
  await act(async () => { root.unmount() })
  container.remove()
  return { container, drawn }
}

describe('积分读数席位', () => {
  it('默认是 composer，包括设置存在之前写下的配置', () => {
    // 默认值的全部意义：升级不动屏幕上的任何东西。
    expect(regionCreditPositionOf({ regions: { cn: {} } }, 'cn')).toBe('composer')
    expect(regionCreditPositionOf({ regions: { cn: { showCreditsInMainUi: false } } }, 'cn')).toBe('composer')
    expect(regionCreditPositionOf(undefined, 'cn')).toBe('composer')
    // 手工改坏的配置读出来也是默认值，而不是哪都不渲染。
    expect(regionCreditPositionOf({ regions: { cn: { creditPosition: 'sidebar' } } }, 'cn')).toBe('composer')
  })

  it('按**区域**读席位，不是全局一个', () => {
    const value = { regions: { cn: { creditPosition: 'stats' }, global: {} } }
    expect(regionCreditPositionOf(value, 'cn')).toBe('stats')
    expect(regionCreditPositionOf(value, 'global')).toBe('composer')
  })

  it('写入只动目标区域的 creditPosition，兄弟字段与另一区域原样保留', () => {
    // `next*` 家族的入参/返回都是 **regions 映射本身**（见 `nextRegionSlots`），
    // 不是整棵设置树——与 `nextRegionCreditsShown` 同规。
    const before = {
      cn: { pat: 'pt-keep', enabledModelKeys: ['a'], creditPosition: 'composer' },
      global: { creditPosition: 'stats', pat: 'pt-global' },
    }
    const after = nextRegionCreditPosition(before, 'cn', 'stats') as any
    expect(after.cn.creditPosition).toBe('stats')
    // 同槽的兄弟字段不能被这次写入吃掉。
    expect(after.cn.pat).toBe('pt-keep')
    expect(after.cn.enabledModelKeys).toEqual(['a'])
    // 另一个区域完全不动。
    expect(after.global).toEqual({ creditPosition: 'stats', pat: 'pt-global' })
  })

  it('往返：写下的席位读得回来，且开关字段互不干扰', () => {
    const regions = nextRegionCreditPosition({ cn: {} }, 'cn', 'stats')
    const written = { regions }
    expect(regionCreditPositionOf(written, 'cn')).toBe('stats')
    // 位置与显示开关是两件事：写位置不该把开关关掉，反之亦然。
    expect(regionCreditsShownOf(written, 'cn')).toBe(true)
  })

  it('活动显示开关：与积分开关互不干扰，读写往返，默认显示', () => {
    // 两个开关都是区域级内容开关，住在同一个区域槽里 —— 所以最容易出的错是
    // 「写一个把另一个吃掉」。逐项验证：
    //   1. 从未写过 = 显示（内容开关的缺席不等于拒绝，与共享座位那条判据相反）；
    //   2. 写活动开关不影响积分开关；
    //   3. 写入的值能原样读回。
    expect(regionCampaignsShownOf({ cn: {} }, 'cn')).toBe(true)
    const off = { regions: nextRegionCampaignsShown({ cn: { showCreditsInMainUi: true } }, 'cn', false) }
    expect(regionCampaignsShownOf(off, 'cn')).toBe(false)
    expect(regionCreditsShownOf(off, 'cn')).toBe(true)
    // 反向：写积分开关不该把活动开关打开。
    const creditsOff = { regions: nextRegionCampaignsShown({ cn: {} }, 'cn', false) }
    expect(regionCampaignsShownOf(creditsOff, 'cn')).toBe(false)
    // 兄弟区域不受影响。
    expect(regionCampaignsShownOf({ cn: { showCampaigns: false }, global: {} }, 'global')).toBe(true)
  })

  it('volatile 包装下的值也能读出正确席位（代理的 === 陷阱）', () => {
    // 0.1.7 线上，scope 的值是活的 cosmokit 引用；不解包就读字段会拿到代理，
    // 而代理与字符串比较恒为 false，席位会被误判成 composer。
    const wrapped = { regions: { cn: { creditPosition: 'stats' } } }
    const proxy = new Proxy(wrapped, {})
    expect(regionCreditPositionOf(unwrapVolatileDeep(proxy), 'cn')).toBe('stats')
  })

  it('归属：非本插件的 provider 不渲染', () => {
    // 两个连接器插件共用同一行时，绝不能同时画两家的积分。
    expect(composerCreditsRegionOf({ next: { provider: 'workbuddy' } }, scopeOf({}))).toBeUndefined()
    expect(composerCreditsRegionOf({ next: { provider: 'qoder' } }, scopeOf({}))).toBe('cn')
    expect(composerCreditsRegionOf({ next: { provider: 'qoder-global' } }, scopeOf({}))).toBe('global')
  })

  it('GATE 在设置点名的席位渲染，且只在那个席位', async () => {
    const composer = await drawGate({ position: 'composer', scope: scopeOf({ regions: { cn: {} } }) })
    const stats = await drawGate({ position: 'stats', scope: scopeOf({ regions: { cn: {} } }) })
    // 默认 = composer：stats 席位必须闭嘴，否则读数会同时出现在两处。
    expect(composer.drawn).toBe(1)
    expect(stats.drawn).toBe(0)
  })

  it('GATE：把席位改成 stats 后，渲染权整个交过去（不是两边都画）', async () => {
    const scope = scopeOf({ regions: { cn: { creditPosition: 'stats' } } })
    const composer = await drawGate({ position: 'composer', scope })
    const stats = await drawGate({ position: 'stats', scope })
    expect(composer.drawn).toBe(0)
    expect(stats.drawn).toBe(1)
  })

  it('GATE：区域被关掉时两个席位都不渲染（而不是先在非当前席位画一帧）', async () => {
    // 判定顺序是「归属 → 开关 → 席位」。若席位先判，被关掉的区域会在**非**当前
    // 席位先画一帧再被区域判定拒掉——用户会看到读数闪一下。
    const scope = scopeOf({ regions: { cn: { showCreditsInMainUi: false } } })
    expect((await drawGate({ position: 'composer', scope })).drawn).toBe(0)
    expect((await drawGate({ position: 'stats', scope })).drawn).toBe(0)

    // `enabled: false`（整个版本供应商被撤掉）同理。
    const disabled = scopeOf({ regions: { cn: { enabled: false } } })
    expect((await drawGate({ position: 'composer', scope: disabled })).drawn).toBe(0)
    expect((await drawGate({ position: 'stats', scope: disabled })).drawn).toBe(0)
  })

  it('GATE：position 缺席时按 composer 处理（旧调用方与旧宿主的兼容面）', async () => {
    expect((await drawGate({ scope: scopeOf({ regions: { cn: {} } }) })).drawn).toBe(1)
  })
})

// ==========================================================================
// composer 页脚：显示数据的真实读取时刻，并在刷新失败时说明数字是旧的
// ==========================================================================

/**
 * 截图里 800 之所以看起来可信，是因为页脚写着「最近刷新 00:22」—— 那是**客户端
 * fetch 返回的时刻**，刷新失败时它照样往前走。数字是旧的、时间显示刚刚，用户
 * 无从判断哪个能信。
 *
 * 现在宿主把数据的真实读取时刻（`creditsAtMs`）带出来：两者不一致就标「未更新」，
 * 并把宿主的 `refreshError` 覆盖层显示成失败提示（旧数字仍在，只是被说明）。
 */
describe('composer 页脚的数据时刻', () => {
  /** 挂载 ComposerCredits、点开面板，回报页脚与错误行的文本。 */
  async function openPanel(doc: Record<string, unknown>): Promise<{ foot: string, error: string | null, total: string }> {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/account-credits')) {
        return { ok: true, status: 200, json: async () => [] } as Response
      }
      return { ok: true, status: 200, json: async () => doc } as Response
    }))
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(ComposerCredits, { t, provider: 'qoder', region: 'cn' } as any))
      })
      const trigger = container.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-credits-trigger')!
      await act(async () => { trigger.click() })
      await act(async () => { await new Promise(r => setTimeout(r, 0)) })
      // 面板 portal 到 body，所以从 document 找。
      const panel = document.querySelector('.dsm-qoder-composer-panel') as HTMLElement
      expect(panel).not.toBeNull()
      return {
        foot: panel.querySelector('.dsm-qoder-composer-panel-foot')?.textContent ?? '',
        error: panel.querySelector('.dsm-qoder-composer-panel-error')?.textContent ?? null,
        total: trigger.textContent ?? '',
      }
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      document.body.innerHTML = ''
    }
  }

  const signedInDoc = (over: Record<string, unknown>): Record<string, unknown> => ({
    status: 'signed-in',
    accountId: 'a1',
    accountName: 'ddd',
    region: 'cn',
    enabled: true,
    accounts: [],
    models: [],
    enabledModelKeys: [],
    offModelKeys: [],
    imageModelKeys: [],
    credits: { total: 738, packages: [], expiringSoon: 0 },
    ...over,
  })

  it('数据时刻与 fetch 时刻一致时，页脚不加「未更新」', async () => {
    const view = await openPanel(signedInDoc({ creditsAtMs: Date.now() }))
    expect(view.foot).toContain('composer.lastRefresh')
    expect(view.foot).not.toContain('composer.dataStale')
    expect(view.error).toBeNull()
    expect(view.total).toContain('738')
  })

  it('数据比 fetch 更老时标「未更新」，但数字保留', async () => {
    // 刷新失败：宿主保留上一次的好快照（atMs 是旧的），客户端必须把这件事说出来。
    const old = Date.now() - 10 * 60_000
    const view = await openPanel(signedInDoc({
      creditsAtMs: old,
      refreshError: 'credits read returned no data (timeout)',
    }))
    expect(view.total).toContain('738')
    expect(view.foot).toContain('composer.dataStale')
    expect(view.error).toContain('composer.refreshFailed')
  })

  it('refreshError 单独出现（数据时刻恰好新鲜）也要显示失败提示', async () => {
    const view = await openPanel(signedInDoc({
      creditsAtMs: Date.now(),
      refreshError: 'credits read returned no data (timeout)',
    }))
    expect(view.error).toContain('composer.refreshFailed')
    expect(view.total).toContain('738')
  })

  it('旧宿主不给 creditsAtMs 时退回 fetch 时刻，且不谎报「未更新」', async () => {
    const view = await openPanel(signedInDoc({}))
    expect(view.foot).toContain('composer.lastRefresh')
    expect(view.foot).not.toContain('composer.dataStale')
  })
  it('不为页脚时刻钉死 locale', () => {
    // 源码级断言：不论测试环境是什么语言都成立。行为级断言在 zh-CN 环境下
    // 会因为「钉死的写法」和「读者语言的写法」结果相同而失效，源码级不会。
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'ComposerCredits.tsx'),
      'utf8',
    )
    const clock = /function formatClock\(value: number\): string \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? ''
    expect(clock, 'ComposerCredits.tsx 里没有找到 formatClock').not.toBe('')
    expect(
      clock,
      "formatClock 仍钉死了 locale —— 必须用 undefined，让时刻跟随读者",
    ).not.toContain("'zh-CN'")
    expect(clock).toContain('undefined')
  })

  it('渲染出的时刻是读者语言的那种写法', async () => {
    // 行为级那一半。这个时刻是「最近一次刷新的时刻」——也就是当下——所以期望值
    // 取渲染**前后**两个瞬间，两者都接受，因为中间可能跨过一分钟。
    const format = (ms: number): string =>
      new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    const before = Date.now()
    const view = await openPanel(signedInDoc({ creditsAtMs: Date.now() }))
    const after = Date.now()

    expect(view.foot).toContain('composer.lastRefresh')
    expect(
      view.foot.includes(format(before)) || view.foot.includes(format(after)),
      `页脚印的是 ${JSON.stringify(view.foot)}，不是读者语言对 ${format(before)} 的写法`,
    ).toBe(true)
  })

})

  // ==========================================================================
  // composer 面板的点色：与设置页大表同判、同证据
  // ==========================================================================

  /**
   * 用户实拍（2026-10-18）与最终口径：「能用的绿色圆点；当前选择的，绿色圆点
   * 加第二行提示当前选用；不能用的红色圆点+原因；原因里显示解禁时间」。
   *
   * 面板此前的 bug：宿主的 account-credits 表不带探针字段，面板的点落在「没测过」
   * 的灰上——设置页绿、面板灰。现在颜色只回答「能不能用」：没被排除就绿，被排除
   * 就红；「哪一个是它」由第二行「当前选用」说明，不再靠颜色区分。
   *
   * 这里从 DOM 钉住最终颜色与文字（而不是只测纯函数）：面板此前正是「纯函数没错、
   * 接线没接」才灰的。
   */

describe('composer 面板的点色', () => {
  // accountStateColor 的两档在用色（var() 令牌的回退值就是这些 hex）。
  const GREEN = '#22a06b'
  const RED = '#ef4444'

  const doc: Record<string, unknown> = {
    status: 'signed-in',
    accountId: 'a-cur',
    accountName: 'cur',
    region: 'cn',
    enabled: true,
    accounts: [],
    models: [],
    enabledModelKeys: [],
    offModelKeys: [],
    imageModelKeys: [],
    credits: { total: 165, packages: [], expiringSoon: 0 },
    // 玩家池：「重测账号」判的是**池成员**（宿主侧的 `pool.test` 遍历的
    // 就是它），不是面板上列出的账号行。默认给一个免费目标模型，这样只验证
    // 点色/焦点的用例不会被付费确认拦住；付费确认有独立用例。
    pool: {
      enabled: true,
      checkinSupported: true,
      targetModelId: 'qmodel_38max',
      targetModelSource: 'preferred',
      catalog: [{ id: 'qmodel_38max', name: 'free-model', creditMultiplier: 0 }],
      memberAccountIds: ['a-cur'],
      effectiveMemberAccountIds: ['a-cur'],
      accounts: [],
    },
  }

  /**
   * 挂载 → 开面板 → 把面板交给断言回调 → 拆卸。
   * `counts.accountCredits` 数账号表请求次数、`counts.test` 数「重测账号」的
   * 探针请求次数、`counts.usage` 数 usage 文档读取次数。
   *
   * `pool` 覆盖 usage 文档里的玩家池段（`undefined` = 宿主不发这一段，例如旧
   * 宿主）。「重测账号」判的是**池成员**（宿主侧的 `pool.test` 遍历的就是它），
   * 不是面板上列出的账号行 —— 所以这两者必须能分别设定。
   */
  async function withPanel(
    rows: Record<string, unknown>[],
    run: (panel: HTMLElement, counts: { accountCredits: number, test: number, usage: number }) => Promise<void>,
    /**
     * `openSettings` 回调。**默认不传** —— 一台没挂 Plugins 页的宿主拿不到
     * `pluginNavigation`，那时这颗按钮根本不该存在，而这个默认值正是那种形态。
     */
    openSettings?: () => void,
    /** 覆盖 usage 文档里的 `pool` 段；`undefined` = 用默认那份（有成员）。 */
    pool?: Record<string, unknown> | undefined,
  ): Promise<void> {
    const counts = { accountCredits: 0, test: 0, usage: 0 }
    const document_ = pool === undefined ? doc : { ...doc, pool }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/account-credits')) {
        counts.accountCredits += 1
        return { ok: true, status: 200, json: async () => rows } as Response
      }
      // 页头那颗「刷新」走的就是设置页账号池工具栏同一条路：POST pool?action=test。
      if (url.includes('/pool') && url.includes('action=test') && method === 'POST') {
        counts.test += 1
        return { ok: true, status: 200, json: async () => ({ action: 'test', rows: [] }) } as Response
      }
      // 进度轮询是只读的：这里不给批次，pull 会安静地什么都不做。
      if (url.includes('/pool') && url.includes('action=progress')) {
        return { ok: true, status: 200, json: async () => ({}) } as Response
      }
      if (url.includes('/usage')) counts.usage += 1
      return { ok: true, status: 200, json: async () => document_ } as Response
    }))
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(ComposerCredits, { t, provider: 'qoder', region: 'cn', ...openSettings === undefined ? {} : { openSettings } } as any))
      })
      const trigger = container.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-credits-trigger')!
      await act(async () => { trigger.click() })
      await act(async () => { await new Promise(r => setTimeout(r, 0)) })
      const panel = document.querySelector('.dsm-qoder-composer-panel') as HTMLElement
      expect(panel).not.toBeNull()
      await run(panel, counts)
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      document.body.innerHTML = ''
    }
  }

  /** 每一行的点色（style 属性原文）与高亮，按账号名索引。 */
  function rowsOf(panel: HTMLElement): Map<string, { style: string, current: boolean }> {
    const map = new Map<string, { style: string, current: boolean }>()
    for (const tr of Array.from(panel.querySelectorAll('tbody tr'))) {
      const name = tr.querySelector('.dsm-qoder-composer-panel-name')?.textContent ?? ''
      const dot = tr.querySelector('.dsm-qoder-composer-panel-dot')
      map.set(name, {
        style: dot?.getAttribute('style') ?? '',
        current: tr.className.includes('dsm-qoder-composer-panel-row-current'),
      })
    }
    return map
  }

  it('在用号（current=true）没测过也是绿点，且行高亮 —— 主回归', async () => {
    // 宿主还没发 probeOutcome（旧包）时，「在用」本身就该画绿；此前这条
    // 落在 unknown 的灰上，正是用户实拍的「当前用的那个号没有用绿色」。
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: false, current: true, credits: 165 },
      { id: 'a-sel', accountName: 'sel', selected: true, current: false, excludedBy: 'out-of-credit', probeOutcome: 'out-of-credit', credits: 500 },
    ], async panel => {
      const rows = rowsOf(panel)
      expect(rows.get('cur')!.style).toContain(GREEN)
      expect(rows.get('cur')!.current).toBe(true)
      // 被排除的选中号：红点，不高亮。
      expect(rows.get('sel')!.style).toContain(RED)
      expect(rows.get('sel')!.current).toBe(false)
    })
  })

  it('在用号测过且 ok → 绿；证据在场时走证据', async () => {
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true, probeOutcome: 'ok', credits: 165 },
    ], async panel => {
      expect(rowsOf(panel).get('cur')!.style).toContain(GREEN)
    })
  })

  it('在用但被排除（池关时第一发号额度用尽仍 current）→ 红点 + 高亮，不复活绿点', async () => {
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true, excludedBy: 'out-of-credit', probeOutcome: 'out-of-credit', credits: 0 },
    ], async panel => {
      const row = rowsOf(panel).get('cur')!
      expect(row.style).toContain(RED)
      expect(row.current).toBe(true)
    })
  })

  it('能用的一律绿、不能用的一律红（颜色不再分「测过/没测过」）', async () => {
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true },
      { id: 'a-rl', accountName: 'rl', selected: false, current: false, excludedBy: 'rate-limited', probeOutcome: 'rate-limited' },
      { id: 'a-rej', accountName: 'rej', selected: false, current: false, excludedBy: 'credential-rejected', probeOutcome: 'credential-rejected' },
      { id: 'a-unknown', accountName: 'unknown', selected: false, current: false },
      { id: 'a-ok', accountName: 'ok', selected: false, current: false, probeOutcome: 'ok' },
    ], async panel => {
      const rows = rowsOf(panel)
      // 限流也红：红点说的是「现在别指望它」，还能等多久由原因里的解禁时长说。
      expect(rows.get('rl')!.style).toContain(RED)
      expect(rows.get('rej')!.style).toContain(RED)
      // 没测过但没被排除 = 能用 → 绿。
      expect(rows.get('unknown')!.style).toContain(GREEN)
      expect(rows.get('ok')!.style).toContain(GREEN)
    })
  })

  it('旧宿主不给 current 时退回选中号（兼容面）：两行都能用，就都绿', async () => {
    await withPanel([
      { id: 'a-sel', accountName: 'sel', selected: true },
      { id: 'a-other', accountName: 'other', selected: false },
    ], async panel => {
      const rows = rowsOf(panel)
      expect(rows.get('sel')!.current).toBe(true)
      expect(rows.get('sel')!.style).toContain(GREEN)
      expect(rows.get('other')!.style).toContain(GREEN)
    })
  })

  it('当前选用写在第二行：在用号绿点 + 「当前选用」，其他能用的号不写', async () => {
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true, credits: 165 },
      { id: 'a-other', accountName: 'other', selected: false, current: false, credits: 77 },
    ], async panel => {
      const rows = Array.from(panel.querySelectorAll('tbody tr'))
      const curRow = rows.find(tr => tr.querySelector('.dsm-qoder-composer-panel-name')?.textContent === 'cur')!
      expect(curRow.querySelector('.dsm-qoder-composer-panel-pick')?.textContent).toBe(t('composer.currentPick'))
      expect(curRow.querySelector('.dsm-qoder-composer-panel-mark')).toBeNull()
      const otherRow = rows.find(tr => tr.querySelector('.dsm-qoder-composer-panel-name')?.textContent === 'other')!
      expect(otherRow.querySelector('.dsm-qoder-composer-panel-pick')).toBeNull()
    })
  })

  it('不能用的写原因；上游给了解禁时刻就补相对时长，不写绝对时刻', async () => {
    const until = Date.now() + 12 * 60 * 1000
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true },
      { id: 'a-rl', accountName: 'rl', selected: false, current: false, excludedBy: 'rate-limited', probeOutcome: 'rate-limited', retryAtMs: until },
      { id: 'a-rej', accountName: 'rej', selected: false, current: false, excludedBy: 'credential-rejected', probeOutcome: 'credential-rejected' },
    ], async panel => {
      const rows = Array.from(panel.querySelectorAll('tbody tr'))
      const rl = rows.find(tr => tr.querySelector('.dsm-qoder-composer-panel-name')?.textContent === 'rl')!
      const mark = rl.querySelector('.dsm-qoder-composer-panel-mark')?.textContent ?? ''
      expect(mark).toContain(t('row.poolExcludedRateLimited'))
      // 测试里的 t 是保键翻译器：解禁时刻经 row.unlockSuffix + row.remainingMinutes
      // 变成相对时长，count=12 说明给的是「约 12 分钟后」而不是绝对时刻。
      expect(mark).toContain('row.unlockSuffix|when=row.remainingMinutes|count=12')
      // 「解禁时间」用相对时长给，不出现绝对时刻。
      expect(mark).not.toMatch(/\d{1,2}[:：]\d{2}/)
      // 不会自己好的（凭据被拒）：只有原因，没有倒计时。
      const rej = rows.find(tr => tr.querySelector('.dsm-qoder-composer-panel-name')?.textContent === 'rej')!
      expect(rej.querySelector('.dsm-qoder-composer-panel-mark')?.textContent).toBe(t('row.poolExcludedRejected'))
    })
  })

  it('账号名与状态文案都带 title —— 折行/省略之后仍能读到完整原文（issue #34）', async () => {
    // 面板只有 248px：长账号名会被 ellipsis 截掉，长状态文案会折成两三行。两者
    // 都需要一条悬停时能看到完整原文的退路，否则「（按今日额度窗口推算）」这种
    // 关键限定在窄浮层里就真的读不到了。
    const until = Date.now() + 7 * 60 * 60 * 1000
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true },
      { id: 'a-l', accountName: 'a-very-long-account-name', selected: false, current: false, excludedBy: 'rate-limited', retryAtMs: until, retrySource: 'quota-refresh' },
    ], async panel => {
      const rows = Array.from(panel.querySelectorAll('tbody tr'))
      const long = rows.find(tr => tr.querySelector('.dsm-qoder-composer-panel-name')?.textContent === 'a-very-long-account-name')!
      expect(long.querySelector('.dsm-qoder-composer-panel-name')?.getAttribute('title')).toBe('a-very-long-account-name')
      const mark = long.querySelector('.dsm-qoder-composer-panel-mark')!
      // title 与正文**逐字相同**：title 里另写一套措辞，等于让悬停看到的和屏幕上的
      // 不是同一条事实。
      expect(mark.getAttribute('title')).toBe(mark.textContent)
      expect(mark.getAttribute('title')).toContain('row.unlockSuffixWindow')
      // 「当前选用」不重复挂 title：它短得不折行，多一个原生气泡只是噪音。
      const cur = rows.find(tr => tr.querySelector('.dsm-qoder-composer-panel-name')?.textContent === 'cur')!
      expect(cur.querySelector('.dsm-qoder-composer-panel-pick')?.getAttribute('title')).toBeNull()
    })
  })

  it('页头是免费「重读余额」+「设置」；会花额度的「重测账号」和成本说明单独成行', async () => {
    let opened = 0
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true },
    ], async (panel, counts) => {
      // 右那颗：设置。
      const settings = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-settings')!
      expect(settings).not.toBeNull()
      // 标签只算文字：齿轮是 aria-hidden 的 svg，不参与 textContent。
      expect(settings.textContent).toBe(t('composer.openSettings'))
      expect(settings.disabled).toBe(false)
      // 齿轮在场且**不被播报**：按钮自己的文字已经报了名，图标再报一次就是噪音。
      const gear = settings.querySelector('svg.dsm-qoder-composer-panel-settings-icon')
      expect(gear).not.toBeNull()
      expect(gear!.getAttribute('aria-hidden')).toBe('true')
      // 右对齐靠外壳的 auto margin，不靠按钮自己 —— 按钮缺席时标题不该移位。
      expect(settings.parentElement?.className).toBe('dsm-qoder-composer-panel-actions')

      // 左那颗：重读余额。只读 usage 与账号表，绝不发探测请求。
      const reload = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-reload')!
      expect(reload).not.toBeNull()
      expect(reload.textContent).toBe(t('composer.reload'))
      expect(reload.disabled).toBe(false)
      // 循环箭头同样不被播报。
      const icon = reload.querySelector('svg.dsm-qoder-composer-panel-reload-icon')
      expect(icon).not.toBeNull()
      expect(icon!.getAttribute('aria-hidden')).toBe('true')
      // **顺序**：重读余额在左、设置在右（先看数据，再去改配置）。
      const actions = panel.querySelector('.dsm-qoder-composer-panel-actions')!
      expect(Array.from(actions.children).map(child => child.className)).toEqual([
        'dsm-qoder-composer-panel-reload',
        'dsm-qoder-composer-panel-settings',
      ])

      // 会花额度的重测不在页头，而在单独一行：紧挨着目标模型 / 账号数 / 成本说明。
      const note = panel.querySelector('.dsm-qoder-composer-panel-retest-note')!
      expect(note.textContent).toContain(t('composer.retestSummaryFree', { count: '1', model: 'free-model' }))
      const retest = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!
      expect(retest).not.toBeNull()
      expect(retest.textContent).toBe(t('composer.retest'))
      expect(retest.disabled).toBe(false)
      expect(retest.getAttribute('aria-describedby')).toBe(note.id)

      const usageBefore = counts.usage
      const accountCreditsBefore = counts.accountCredits
      await act(async () => { reload.click() })
      await act(async () => { await new Promise(r => setTimeout(r, 0)) })
      expect(counts.usage).toBe(usageBefore + 1)
      expect(counts.accountCredits).toBe(accountCreditsBefore + 1)
      expect(counts.test).toBe(0)
      expect(retest.textContent).toBe(t('composer.retest'))

      // 免费模型且未放大 probe：点「重测账号」直接发一次玩家池批量探针，
      // 和设置页账号池工具栏是同一条路（POST /pool?action=test）。
      await act(async () => { retest.click() })
      await act(async () => { await new Promise(r => setTimeout(r, 0)) })
      expect(counts.test).toBe(1)
      // 点「重测账号」**不**关面板：用户要看的就是圆点一行一行翻新。
      expect(document.querySelector('.dsm-qoder-composer-panel')).not.toBeNull()

      await act(async () => { settings.click() })
      await act(async () => { await new Promise(r => setTimeout(r, 0)) })
      expect(opened).toBe(1)
      // 面板自己先关闭：设置页要接管中央面板，浮层留在半空只会挡路。
      expect(document.querySelector('.dsm-qoder-composer-panel')).toBeNull()
    }, () => { opened += 1 })
  })

  it('没有池成员时，「重测账号」是禁用的并说明原因；免费的「重读余额」仍可用', async () => {
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true },
    ], async (panel) => {
      const retest = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!
      expect(retest).not.toBeNull()
      expect(retest.disabled).toBe(true)
      expect(panel.querySelector('.dsm-qoder-composer-panel-retest-note')?.textContent).toContain(t('composer.retestNoMembers'))
      expect(panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-reload')!.disabled).toBe(false)
    }, undefined, {
      enabled: true,
      checkinSupported: true,
      targetModelId: 'qmodel_38max',
      targetModelSource: 'preferred',
      catalog: [{ id: 'qmodel_38max', name: 'free-model', creditMultiplier: 0 }],
      memberAccountIds: [],
      effectiveMemberAccountIds: [],
      accounts: [],
    })
  })

  it('池关着时「重测账号」那类手动动作**照样可做**（不受池开关约束）', async () => {
    // 宿主的 `pool.test` 走 `scope = prefs.memberAccountIds`——它**不看**池的开关：
    // 池的开关管的是「插件要不要替用户自动选号/换号」，不是「用户能不能对勾选过
    // 的号点一下测试」（workbuddy 在那边把这条写成了显式理由）。
    // 若这里按 `pool.enabled` 判定，池关着的用户就点不到那颗按钮，而宿主明明会照跑。
    // 目标模型给免费模型：这条只断「开关不影响可测性」，不掺付费确认。
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true },
    ], async (panel, counts) => {
      const retest = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!
      expect(retest.disabled).toBe(false)
      await act(async () => { retest.click() })
      await act(async () => { await new Promise(r => setTimeout(r, 0)) })
      expect(counts.test).toBe(1)
    }, undefined, {
      enabled: false,
      checkinSupported: true,
      targetModelId: 'qmodel_38max',
      targetModelSource: 'preferred',
      catalog: [{ id: 'qmodel_38max', name: 'free-model', creditMultiplier: 0 }],
      memberAccountIds: ['a-cur'],
      effectiveMemberAccountIds: ['a-cur'],
      accounts: [],
    })
  })

  it('付费模型：常驻说明写清目标模型/账号数/成本，取消或 Esc 不发探测，确认后才发', async () => {
    const paidPool = {
      enabled: true,
      checkinSupported: true,
      targetModelId: 'paid-model-id',
      targetModelSource: 'preferred',
      catalog: [{ id: 'paid-model-id', name: 'paid-model', creditMultiplier: 0.5 }],
      probeInputTokens: 0,
      memberAccountIds: ['a-cur', 'a-other'],
      effectiveMemberAccountIds: ['a-cur', 'a-other'],
      accounts: [],
    }
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true },
    ], async (panel, counts) => {
      const note = panel.querySelector('.dsm-qoder-composer-panel-retest-note')!
      expect(note.textContent).toBe(t('composer.retestSummaryPaid', { count: '2', model: 'paid-model' }))
      const retest = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!
      expect(retest.disabled).toBe(false)
      expect(panel.querySelector('[role="alertdialog"]')).toBeNull()

      // 第一下不是发起请求，而是打开确认；默认焦点落在不会花钱的「取消」上。
      await act(async () => { retest.click() })
      expect(counts.test).toBe(0)
      let confirm = panel.querySelector('[role="alertdialog"]')!
      expect(confirm).not.toBeNull()
      expect(confirm.textContent).toContain(t('composer.retestConfirmTitle'))
      expect(confirm.textContent).toContain(t('composer.retestConfirmReasonPaid'))
      expect(confirm.textContent).toContain('paid-model')
      expect(confirm.textContent).toContain('2')
      const cancel = confirm.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-confirm-cancel')!
      expect(document.activeElement).toBe(cancel)

      // 取消：确认块消失、焦点回重测按钮、一个探测请求都没发。
      await act(async () => { cancel.click() })
      expect(panel.querySelector('[role="alertdialog"]')).toBeNull()
      expect(counts.test).toBe(0)
      expect(document.activeElement).toBe(retest)
      expect(retest.disabled).toBe(false)

      // Esc 也只取消确认，不关闭整个面板。
      await act(async () => { retest.click() })
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(panel.querySelector('[role="alertdialog"]')).toBeNull()
      expect(document.querySelector('.dsm-qoder-composer-panel')).toBe(panel)
      expect(counts.test).toBe(0)
      expect(document.activeElement).toBe(retest)

      // 明确确认后才真正发一次「重测」。按钮在飞时变「正在重测…」并禁用。
      await act(async () => { retest.click() })
      confirm = panel.querySelector('[role="alertdialog"]')!
      const ok = confirm.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-confirm-ok')!
      await act(async () => { ok.click() })
      expect(panel.querySelector('[role="alertdialog"]')).toBeNull()
      expect(counts.test).toBe(1)
      await act(async () => { await new Promise(r => setTimeout(r, 0)) })
      expect(counts.test).toBe(1)
      expect(retest.disabled).toBe(false)
    }, undefined, paidPool)
  })

  it('放大探针体积：即使自动选中的是免费模型也先确认；免费说明仍不冒充扣积分', async () => {
    const largeFreePool = {
      enabled: true,
      checkinSupported: true,
      targetModelId: 'free-id',
      targetModelSource: 'free',
      catalog: [{ id: 'free-id', name: 'free-model', creditMultiplier: 0 }],
      probeInputTokens: 50_000,
      memberAccountIds: ['a-cur'],
      effectiveMemberAccountIds: ['a-cur'],
      accounts: [],
    }
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true },
    ], async (panel, counts) => {
      const note = panel.querySelector('.dsm-qoder-composer-panel-retest-note')!
      expect(note.textContent).toContain(t('composer.retestSummaryFreeAuto', { count: '1', model: 'free-model' }))
      expect(note.textContent).toContain(t('composer.retestLargeProbe', { tokens: '50', default: '25' }))
      const retest = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!

      await act(async () => { retest.click() })
      expect(counts.test).toBe(0)
      const confirm = panel.querySelector('[role="alertdialog"]')!
      expect(confirm).not.toBeNull()
      expect(confirm.textContent).toContain(t('composer.retestConfirmReasonLarge', { tokens: '50', default: '25' }))
      expect(confirm.textContent).not.toContain(t('composer.retestConfirmReasonPaid'))
      const ok = confirm.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-confirm-ok')!
      await act(async () => { ok.click() })
      expect(counts.test).toBe(1)
    }, undefined, largeFreePool)
  })

  it('自动免费模型 + 默认探针：不弹确认、不宣称扣积分，直接重测', async () => {
    const autoFreePool = {
      enabled: true,
      checkinSupported: true,
      targetModelId: 'free-id',
      targetModelSource: 'free',
      catalog: [{ id: 'free-id', name: 'free-model', creditMultiplier: 0 }],
      probeInputTokens: 0,
      memberAccountIds: ['a-cur'],
      effectiveMemberAccountIds: ['a-cur'],
      accounts: [],
    }
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true },
    ], async (panel, counts) => {
      const note = panel.querySelector('.dsm-qoder-composer-panel-retest-note')!
      expect(note.textContent).toBe(t('composer.retestSummaryFreeAuto', { count: '1', model: 'free-model' }))
      const retest = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!
      await act(async () => { retest.click() })
      expect(panel.querySelector('[role="alertdialog"]')).toBeNull()
      expect(counts.test).toBe(1)
    }, undefined, autoFreePool)
  })

  it('没有测试模型（none/stale）：重测禁用并写明原因，重读余额仍可用', async () => {
    const noTargetPool = {
      enabled: true,
      checkinSupported: true,
      targetModelId: '',
      targetModelSource: 'none',
      catalog: [],
      probeInputTokens: 0,
      memberAccountIds: ['a-cur'],
      effectiveMemberAccountIds: ['a-cur'],
      accounts: [],
    }
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true },
    ], async (panel) => {
      expect(panel.querySelector('.dsm-qoder-composer-panel-retest-note')?.textContent).toBe(t('composer.retestNoTarget'))
      expect(panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!.disabled).toBe(true)
      expect(panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-reload')!.disabled).toBe(false)
    }, undefined, noTargetPool)
  })

  it('宿主没挂 Plugins 页时，页头不渲染设置按钮（而不是渲染一个点了没反应的）', async () => {
    // 一台不声明 `pluginNavigation` 的宿主没有可去的地方。渲染一颗死按钮比
    // 干脆不渲染更糟 —— 用户会以为它坏了。
    await withPanel([
      { id: 'a-cur', accountName: 'cur', selected: true, current: true },
    ], async (panel) => {
      expect(panel.querySelector('button.dsm-qoder-composer-panel-settings')).toBeNull()
      // 但那个外壳**仍在**：页头排布在两种情形下必须一致，否则按钮消失时
      // 标题会因为 auto margin 一起消失而左移。
      expect(panel.querySelector('.dsm-qoder-composer-panel-actions')).not.toBeNull()
      // 「重读余额」与「重测账号」不依赖任何宿主服务（走本插件自己的路由），所以照常在。
      expect(panel.querySelector('button.dsm-qoder-composer-panel-reload')).not.toBeNull()
      expect(panel.querySelector('button.dsm-qoder-composer-panel-retest-button')).not.toBeNull()
    })
  })

  it('openSettings 穿过 gate 那一层到达面板（漏转发就等于按钮不存在）', async () => {
    // 真实缺陷的回归：`ComposerCreditsGate` 只做「该不该画」的判定，但它站在
    // props 的必经之路上。早先它收下 `openSettings` 却没往下传 —— 入口传了、
    // 面板也支持，可按钮就是不出现，而且两侧各自的测试全绿（一个只测面板、一个
    // 只测入口）。这条用例走的是**完整的 gate → 面板**链路，所以漏转发会红。
    // 不用 `drawGate`：它在返回前就卸载并移除了容器，这里要一直挂着才点得到。
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ status: 'signed-out', accounts: [] }),
    } as Response)))
    let opened = 0
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    await act(async () => {
      root.render(React.createElement(ComposerCreditsGate, {
        t,
        openSettings: () => { opened += 1 },
        useProjection: () => ({ next: { provider: 'qoder' } }),
      } as any))
    })
    // 空应答（signed-out），面板仍会画出自己的根节点。
    const trigger = container.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-credits-trigger')
    expect(trigger).not.toBeNull()
    await act(async () => { trigger!.click() })
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    const button = document.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-settings')
    expect(button).not.toBeNull()
    await act(async () => { button!.click() })
    expect(opened).toBe(1)
  })
})

/**
 * 页头与重测/确认控件的 CSS 契约。
 *
 * 与组件测试同一条纪律，但断的是**样式表本身**：组件测试跑在 jsdom 里，而 jsdom
 * 不做样式计算，所以「按钮用了哪个类」能断，「那颗药丸有没有底色」断不了 —— 它
 * 只会读到类名。
 *
 * 参考：dingminhua/dsh-connect-workbuddy（MIT，Copyright (c) 2026 LaoDing）
 *   —— 同款契约测试（`tests/settings-route.spec.tsx` 的「settings control CSS
 *   contract」一组）。
 */
describe('页头控件的 CSS 契约', () => {
  const ruleOf = (className: string): string =>
    new RegExp(`\\.${className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`).exec(QODER_COMPOSER_CSS)?.[1] ?? ''

  it('页头渲染的每个类都有对应规则（没规则的类 = 浏览器默认按钮）', () => {
    for (const name of [
      'dsm-qoder-composer-panel-actions',
      'dsm-qoder-composer-panel-settings',
      'dsm-qoder-composer-panel-settings-icon',
      'dsm-qoder-composer-panel-settings-label',
      'dsm-qoder-composer-panel-reload',
      'dsm-qoder-composer-panel-reload-icon',
      'dsm-qoder-composer-panel-reload-label',
      'dsm-qoder-composer-panel-retest',
      'dsm-qoder-composer-panel-retest-note',
      'dsm-qoder-composer-panel-retest-button',
      'dsm-qoder-composer-panel-confirm',
      'dsm-qoder-composer-panel-confirm-title',
      'dsm-qoder-composer-panel-confirm-body',
      'dsm-qoder-composer-panel-confirm-actions',
      'dsm-qoder-composer-panel-confirm-cancel',
      'dsm-qoder-composer-panel-confirm-ok',
    ]) {
      expect(QODER_COMPOSER_CSS, `${name} 应当有规则`).toContain(`.${name}{`)
    }
  })

  it('「重读余额」是**透明底**的安静药丸，「设置」才是有底色的那颗', () => {
    // 参照图（workbuddy 真实宿主里的渲染）：重读是灰字透明底，设置是淡紫底深色字。
    // 两个一样响的胶囊会让页头读成一条工具栏，而「设置」是那个离开面板的动作。
    const reload = ruleOf('dsm-qoder-composer-panel-reload')
    expect(reload).toContain('background:transparent')
    expect(reload).not.toContain('background:rgba')
    // 文字用次级色。
    expect(reload).toContain('color:var(--dsw-alias-label-secondary')
    // 设置那颗有底色（强调色 10%），且用宿主主题变量而不是写死 RGB。
    const settings = ruleOf('dsm-qoder-composer-panel-settings')
    expect(settings).toContain('background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#5686fe) 10%,transparent)')
    expect(settings).toContain('color:var(--dsw-alias-state-business-primary')
    expect(settings).not.toContain('--dsw-alias-brand-primary')
  })

  it('右对齐由**外壳**负责，不是按钮自己', () => {
    // 外壳总是渲染，按钮不是（宿主没有去处的路由时不渲染）。把 auto margin 放在
    // 按钮上，就等于让页头排布取决于宿主恰好提供不提供那条路由。
    const wrapper = ruleOf('dsm-qoder-composer-panel-actions')
    expect(wrapper).toContain('margin-left:auto')
    expect(wrapper).toContain('display:flex')
    expect(ruleOf('dsm-qoder-composer-panel-settings')).not.toContain('margin-left:auto')
    expect(ruleOf('dsm-qoder-composer-panel-reload')).not.toContain('margin-left:auto')
  })

  it('只读重读在飞时箭头会转，且减弱动效下**不消失**（它是「还活着」的唯一提示）', () => {
    expect(QODER_COMPOSER_CSS).toContain('.dsm-qoder-composer-panel-reload-icon-spin{animation:')
    // 减弱动效下改成变暗，而不是 `animation:none` 之后什么都不剩。样式表里有**两段**
    // `prefers-reduced-motion` 块（设置/重读按钮一段、重测按钮一段），所以逐段看。
    const blocks = QODER_COMPOSER_CSS.match(/@media \(prefers-reduced-motion:reduce\)\{[^@]*?\n\}/g) ?? []
    const mentions = blocks.some(block => block.includes('dsm-qoder-composer-panel-reload-icon-spin'))
    expect(mentions, '减弱动效的块里必须有重读箭头那条规则').toBe(true)
    // 变暗，而不是消失。
    const dimmed = blocks.find(block => block.includes('dsm-qoder-composer-panel-reload-icon-spin')) ?? ''
    expect(dimmed).toContain('opacity:')
  })

  it('「重测账号」与付费确认按钮有可见边框/底色和最小 24px 高度（不是无样式的原生按钮）', () => {
    const retest = ruleOf('dsm-qoder-composer-panel-retest-button')
    expect(retest).toContain('border:1px solid')
    expect(retest).toContain('min-height:24px')
    const confirmButtons = /\.dsm-qoder-composer-panel-confirm-cancel,\s*\.dsm-qoder-composer-panel-confirm-ok\{([^}]*)\}/
      .exec(QODER_COMPOSER_CSS)?.[1] ?? ''
    expect(confirmButtons).toContain('min-height:24px')
  })
})

/**
 * 面板表格**不许被长文案撑开**（issue #34）。
 *
 * 报的现场：账号行第二行的状态文案（「用量已达上限 · 约 7 小时后解禁（按今日额度
 * 窗口推算）」，约 30 字）不换行、不省略，于是把整张表横向撑开，右侧「积分」列
 * 连同数字一起被推出 248px 的浮层；浮层本身又没有 overflow:hidden，所以看起来是
 * 「文字写到框外」。
 *
 * 这里是**样式表层面的**契约 —— jsdom 不做布局，量不出溢出；真正的溢出量在
 * commit 说明里给了 Chrome 实测数（旧：中文 102px、英文 309px 溢出；新：0）。
 * 断言盯的是那三条**根因规则**，任何一条退回原样，浏览器里就会重新溢出：
 *   1. 表格用 fixed 布局（列宽不再跟着内容长）；
 *   2. 积分列有定宽（否则 fixed 之后两列平分，账号列被砍一半去换一个三位数）；
 *   3. 状态文案 white-space:normal（它继承 switch 上的 nowrap，那才是「不可能折行」）。
 */
describe('面板表格不会被长文案撑开（issue #34）', () => {
  /** 取出**声明体里**带某个类的所有规则（含合并选择器，如 `a th.num, a td.num{...}`）。 */
  const rulesMentioning = (className: string): string[] => {
    const bodies: string[] = []
    for (const match of QODER_COMPOSER_CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = match[1] ?? ''
      const body = match[2] ?? ''
      // 只认**类选择器**：`.dsm-qoder-x` 后面不能再接标识符字符（否则 x-y 也会命中 x）。
      if (new RegExp(`\\.${className}(?![\\w-])`).test(selector)) bodies.push(body)
    }
    return bodies
  }

  it('表格用 table-layout:fixed —— 列宽按声明分配，不跟内容长', () => {
    const table = rulesMentioning('dsm-qoder-composer-panel-table')
      .filter(body => body.includes('border-collapse'))
    expect(table.length, '没找到表格那条规则').toBeGreaterThan(0)
    expect(table.join(';'), 'table-layout 退回 auto，issue #34 会重现').toContain('table-layout:fixed')
  })

  it('「积分」列定宽，且超长时截断而不是画到浮层外', () => {
    const cells = rulesMentioning('dsm-qoder-composer-panel-num').join(';')
    // 两列总额形态没有「组成」常驻行，积分列回到 64px 定宽。
    expect(cells).toContain('width:64px')
    // 兜底：真出现十位数余额时截断成省略号，别溢出去。
    expect(cells).toContain('overflow:hidden')
    expect(cells).toContain('text-overflow:ellipsis')
    // 数字本身仍然不折行（定宽之后折行会把「1,234」拆成两行，比省略号更糟）。
    expect(rulesMentioning('dsm-qoder-composer-panel-num').join(';')).toContain('white-space:nowrap')
  })

  it('表头「积分」与数字同一侧对齐（2026-12-04 实拍：表头左对齐、数字右对齐）', () => {
    // 根因是特异性：`thead th`（1 类 + 2 元素）压过裸类名 `.…-num`（1 类），
    // 于是数字继承到右对齐、表头被重置成左对齐，两者差出半格。修法必须是
    // 「指名 th」的规则，光在裸类名上改没有用 —— 所以这里直接盯选择器。
    const rule = Array.from(QODER_COMPOSER_CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g))
      .find(match => /thead th\.dsm-qoder-composer-panel-num/.test(match[1] ?? '')
        && /text-align:right/.test(match[2] ?? ''))
    expect(rule, '表头没有独立指名 th 的右对齐规则').toBeDefined()
  })

  it('两列总额形态：不再有专属列/组成行/加宽浮层样式；面板有高度上限与焦点令牌', () => {
    // 旧的专属积分列、组成行、加宽浮层都是被本地最终口径移除的 UI，样式表里也不该留。
    expect(QODER_COMPOSER_CSS).not.toContain('dsm-qoder-composer-panel-dedicated')
    expect(QODER_COMPOSER_CSS).not.toContain('dsm-qoder-composer-panel-composition')
    expect(QODER_COMPOSER_CSS).not.toContain('dsm-qoder-composer-panel-wide')
    // 面板宽度回到两列的 260px，且账号多时能滚、有视口高度上限（避免整块被推出视口）。
    const panel = rulesMentioning('dsm-qoder-composer-panel')
      .find(body => body.includes('position:fixed')) ?? ''
    expect(panel).toContain('width:min(260px,calc(100vw - 24px))')
    expect(panel).toContain('max-height:calc(100dvh - 12px - max(12px,var(--dsh-frame-overlay-top,12px)))')
    expect(panel).toContain('overflow-y:auto')
    // 触发器的内层文本 span 负责省略号（max-width 132px 在 trigger 上）。
    const trigger = rulesMentioning('dsm-qoder-composer-credits-trigger').join(';')
    expect(trigger).toContain('max-width:132px')
    const text = rulesMentioning('dsm-qoder-composer-credits-text').join(';')
    expect(text).toContain('text-overflow:ellipsis')
    expect(text).toContain('overflow:hidden')
    // 焦点环走宿主令牌，强调色走 state-business-primary（不是已变墨色的 brand-primary）。
    expect(QODER_COMPOSER_CSS).toContain('var(--dsw-focus-ring-width,2px)')
    expect(QODER_COMPOSER_CSS).toContain('var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#5686fe))')
    expect(QODER_COMPOSER_CSS).not.toContain('--dsw-alias-brand-primary')
  })

  it('状态文案可以折行 —— 它继承的 nowrap 正是根因', () => {
    const mark = rulesMentioning('dsm-qoder-composer-panel-mark')
      .find(body => body.includes('font-size:11px'))
    expect(mark, '没找到状态文案那条规则').toBeDefined()
    expect(mark!, 'mark 必须显式 white-space:normal，否则继承 switch 的 nowrap').toContain('white-space:normal')
    expect(mark!, '中文没有词间空格可断，必须给 overflow-wrap').toContain('overflow-wrap:anywhere')
    // 不许退回到「截断」：这句里「（按今日额度窗口推算）」是最该被读到的一半。
    expect(mark!).not.toContain('text-overflow:ellipsis')
    // 也不许用 -webkit-line-clamp 把句子截成两行 —— 行数上限同样会吃掉结论。
    expect(mark!).not.toContain('line-clamp')
  })
})

/**
 * ComposerCredits 的回归：usage 时刻、跨区域并发与弹层焦点。
 *
 * 这些用例都来自 review 的现场推演/复现，金额与账号名全是合成假值。
 */
describe('ComposerCredits 回归：usage 时刻 / 跨区竞态 / 弹层焦点', () => {
  const ok = (body: unknown): Response => ({ ok: true, status: 200, json: async () => body } as Response)
  const failed = (status: number): Response => ({ ok: false, status, json: async () => ({}) } as Response)

  function signedInDoc(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      status: 'signed-in',
      accountId: 'a1',
      accountName: 'acct-a',
      region: 'cn',
      enabled: true,
      credits: { total: 888 },
      accounts: [{ id: 'a1', accountName: 'acct-a', selected: true }],
      models: [],
      enabledModelKeys: [],
      offModelKeys: [],
      imageModelKeys: [],
      pool: {
        enabled: true,
        checkinSupported: true,
        targetModelId: 'qmodel_38max',
        targetModelSource: 'preferred',
        catalog: [{ id: 'qmodel_38max', name: 'free-model', creditMultiplier: 0 }],
        probeInputTokens: 0,
        memberAccountIds: ['a1'],
        effectiveMemberAccountIds: ['a1'],
        accounts: [{ accountId: 'a1', accountName: 'acct-a', current: true, credits: 888 }],
      },
      ...over,
    }
  }

  function deferred(): { promise: Promise<Response>, resolve: (value: Response) => void } {
    let resolve!: (value: Response) => void
    const promise = new Promise<Response>(res => { resolve = res })
    return { promise, resolve }
  }

  async function waitTick(ms = 10): Promise<void> {
    await act(async () => { await new Promise(r => setTimeout(r, ms)) })
  }

  it('加载中显示「正在读取余额」而不是「暂无账号」', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/usage')) return new Promise<Response>(() => {})
      if (url.includes('/account-credits')) return ok([])
      return ok({})
    }))
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(ComposerCredits, { t, provider: 'qoder', region: 'cn' } as any))
      })
      await waitTick()
      const trigger = container.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-credits-trigger')!
      await act(async () => { trigger.click() })
      await waitTick()
      const panel = document.querySelector('.dsm-qoder-composer-panel') as HTMLElement
      expect(panel).not.toBeNull()
      expect(panel.querySelector('[role="status"]')?.textContent).toBe('composer.loading')
      expect(panel.textContent).not.toContain('composer.noAccounts')
      expect(panel.textContent).not.toContain('composer.loadFailed')
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      document.body.innerHTML = ''
    }
  })

  it('读取失败显示可重试的错误态而不是暂无账号；重试成功后显示账号表', async () => {
    let usageCalls = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/usage')) {
        usageCalls += 1
        return usageCalls === 1 ? failed(503) : ok(signedInDoc())
      }
      if (url.includes('/account-credits')) {
        return ok([{ id: 'a1', accountName: 'acct-a', selected: true, current: true, credits: 888 }])
      }
      return ok({})
    }))
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(ComposerCredits, { t, provider: 'qoder', region: 'cn' } as any))
      })
      await waitTick()
      const trigger = container.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-credits-trigger')!
      await act(async () => { trigger.click() })
      await waitTick()
      const panel = document.querySelector('.dsm-qoder-composer-panel') as HTMLElement
      expect(panel).not.toBeNull()
      expect(panel.querySelector('[role="alert"]')?.textContent).toContain('composer.loadFailed')
      expect(panel.textContent).not.toContain('composer.noAccounts')
      const retry = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retry')!
      expect(retry).not.toBeNull()
      expect(retry.textContent).toBe('composer.retry')
      expect(usageCalls).toBe(1)
      await act(async () => { retry.click() })
      await waitTick(20)
      expect(usageCalls).toBeGreaterThanOrEqual(2)
      expect(panel.querySelector('table')).not.toBeNull()
      expect(panel.querySelector('.dsm-qoder-composer-panel-load-error')).toBeNull()
      expect(panel.textContent).toContain('acct-a')
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      document.body.innerHTML = ''
    }
  })

  it('打开面板与批次刷新账号表不再把 usage 时刻推新，旧 creditsAtMs 不误报未更新', async () => {
    const t0 = Date.UTC(2026, 0, 1, 12, 0, 0)
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(t0)
    const doc = signedInDoc({ creditsAtMs: t0 })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/account-credits')) return ok([])
      if (url.includes('/usage')) return ok(doc)
      return ok({ batch: { action: 'test', done: [] } })
    }))
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(ComposerCredits, { t, provider: 'qoder', region: 'cn' } as any))
      })
      await waitTick()
      nowSpy.mockReturnValue(t0 + 60_000)
      const trigger = container.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-credits-trigger')!
      await act(async () => { trigger.click() })
      await waitTick()
      const panel = document.querySelector('.dsm-qoder-composer-panel') as HTMLElement
      expect(panel).not.toBeNull()
      const foot = (): string => panel.querySelector('.dsm-qoder-composer-panel-foot')?.textContent ?? ''
      expect(foot()).toContain('composer.lastRefresh')
      expect(foot()).not.toContain('composer.dataStale')

      nowSpy.mockReturnValue(t0 + 120_000)
      const refresh = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!
      expect(refresh.disabled).toBe(false)
      await act(async () => { refresh.click() })
      await waitTick(20)
      // 账号表刷新完成（甚至过去更久）也不应把 usage 的“最后一次成功读”推到旧数据之后。
      expect(foot()).not.toContain('composer.dataStale')
    } finally {
      nowSpy.mockRestore()
      await act(async () => { root.unmount() })
      container.remove()
      document.body.innerHTML = ''
    }
  })

  it('usage 成功更新（新 creditsAtMs）后清除 stale 标记', async () => {
    const now = Date.now()
    const staleDoc = signedInDoc({
      creditsAtMs: now - 10 * 60_000,
      refreshError: 'credits read returned no data (timeout)',
    })
    const freshDoc = signedInDoc({ creditsAtMs: now })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/account-credits')) return ok([])
      if (url.includes('/usage')) return ok(url.includes('region=global') ? freshDoc : staleDoc)
      return ok({})
    }))
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(ComposerCredits, { t, provider: 'qoder', region: 'cn' } as any))
      })
      await waitTick()
      const trigger = container.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-credits-trigger')!
      await act(async () => { trigger.click() })
      await waitTick()
      const panel = document.querySelector('.dsm-qoder-composer-panel') as HTMLElement
      expect(panel.querySelector('.dsm-qoder-composer-panel-foot')?.textContent).toContain('composer.dataStale')
      expect(panel.querySelector('.dsm-qoder-composer-panel-error')?.textContent).toContain('composer.refreshFailed')

      // 切到另一区域读到新鲜 usage：不再 stale，旧失败提示也消失。
      await act(async () => {
        root.render(React.createElement(ComposerCredits, { t, provider: 'qoder', region: 'global' } as any))
      })
      await waitTick(20)
      const foot = (): string => panel.querySelector('.dsm-qoder-composer-panel-foot')?.textContent ?? ''
      expect(foot()).not.toContain('composer.dataStale')
      expect(panel.querySelector('.dsm-qoder-composer-panel-error')).toBeNull()
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      document.body.innerHTML = ''
    }
  })

  it('切区后旧区域批次失败不会污染新区状态，旧区 interval 停止轮询', async () => {
    const cnTest = deferred()
    const globalTest = deferred()
    let cnTestStarted = false
    let globalTestStarted = false
    const progressUrls: string[] = []
    const doc = signedInDoc()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/account-credits')) return ok([])
      if (url.includes('/usage')) return ok(doc)
      if (url.includes('action=test')) {
        if (url.includes('region=cn')) {
          cnTestStarted = true
          return cnTest.promise
        }
        if (url.includes('region=global')) {
          globalTestStarted = true
          return globalTest.promise
        }
      }
      if (url.includes('action=progress')) {
        progressUrls.push(url)
        return ok({ batch: { action: 'test', done: [] } })
      }
      return ok({})
    }))
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(ComposerCredits, { t, provider: 'qoder', region: 'cn' } as any))
      })
      await waitTick()
      const trigger = container.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-credits-trigger')!
      await act(async () => { trigger.click() })
      await waitTick()
      let panel = document.querySelector('.dsm-qoder-composer-panel') as HTMLElement
      await act(async () => {
        panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!.click()
      })
      await waitTick()
      expect(cnTestStarted).toBe(true)

      // 切区：旧批次仍在飞，新区域可以起自己的批次。
      await act(async () => {
        root.render(React.createElement(ComposerCredits, { t, provider: 'qoder', region: 'global' } as any))
      })
      await waitTick(20)
      panel = document.querySelector('.dsm-qoder-composer-panel') as HTMLElement
      expect(panel).not.toBeNull()
      const refreshAfterSwitch = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!
      expect(refreshAfterSwitch.disabled).toBe(false)
      await act(async () => { refreshAfterSwitch.click() })
      await waitTick()
      expect(globalTestStarted).toBe(true)
      expect(panel.querySelector('.dsm-qoder-composer-panel-error')).toBeNull()

      // 旧区 CN 批次失败：不能把失败显示在 Global，也不能把 Global 的 testing 清掉。
      const progressBefore = progressUrls.length
      await act(async () => {
        cnTest.resolve(failed(500))
        await Promise.resolve()
      })
      await waitTick(20)
      expect(panel.querySelector('.dsm-qoder-composer-panel-error')).toBeNull()
      expect(panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!.disabled).toBe(true)
      // 等过一个轮询周期：旧区 interval 已被切区清理，不会再请求 region=cn 的 progress。
      await waitTick(1_650)
      expect(progressUrls.slice(progressBefore).every(url => !url.includes('region=cn'))).toBe(true)

      await act(async () => {
        globalTest.resolve(ok({ ok: true }))
        await Promise.resolve()
      })
      await waitTick(30)
      expect(panel.querySelector('.dsm-qoder-composer-panel-error')).toBeNull()
      expect(panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!.disabled).toBe(false)
    } finally {
      cnTest.resolve(ok({ ok: true }))
      globalTest.resolve(ok({ ok: true }))
      await act(async () => { root.unmount() })
      container.remove()
      document.body.innerHTML = ''
    }
  })

  it('portal dialog：打开聚焦面板，Tab 在弹层内循环，Escape/外部点击归还触发器，设置跳转不抢焦点', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/account-credits')) return ok([])
      if (url.includes('/usage')) return ok(signedInDoc())
      return ok({})
    }))
    const openSettings = vi.fn()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(ComposerCredits, {
          t,
          provider: 'qoder',
          region: 'cn',
          openSettings,
        } as any))
      })
      await waitTick()
      const trigger = container.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-credits-trigger')!
      const openPanel = async (): Promise<HTMLElement> => {
        await act(async () => { trigger.click() })
        await waitTick()
        const panel = document.querySelector('.dsm-qoder-composer-panel') as HTMLElement
        expect(panel).not.toBeNull()
        return panel
      }
      const key = async (init: KeyboardEventInit): Promise<void> => {
        await act(async () => {
          document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
        })
      }

      let panel = await openPanel()
      expect(document.activeElement).toBe(panel)
      const first = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-reload')!
      const settings = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-settings')!
      const last = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-retest-button')!
      await key({ key: 'Tab' })
      expect(document.activeElement).toBe(first)
      expect(first).not.toBe(last)
      expect(settings).not.toBe(first)
      // 中间顺序由浏览器原生 Tab 负责；这里验证边界循环：最后一项 Tab 回第一项。
      await act(async () => { last.focus() })
      await key({ key: 'Tab' })
      expect(document.activeElement).toBe(first)
      // 第一项 Shift+Tab 回到最后一项。
      await act(async () => { first.focus() })
      await key({ key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(last)

      await key({ key: 'Escape' })
      await waitTick()
      expect(document.querySelector('.dsm-qoder-composer-panel')).toBeNull()
      expect(document.activeElement).toBe(trigger)

      // 外部 pointerdown 关闭也要归还焦点。
      panel = await openPanel()
      expect(document.activeElement).toBe(panel)
      await act(async () => {
        document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      })
      await waitTick()
      expect(document.querySelector('.dsm-qoder-composer-panel')).toBeNull()
      expect(document.activeElement).toBe(trigger)

      // 设置按钮先跳转：关闭面板但不要把焦点抢回 trigger。
      panel = await openPanel()
      expect(document.activeElement).toBe(panel)
      const settingsAgain = panel.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-panel-settings')!
      await act(async () => { settingsAgain.click() })
      await waitTick()
      expect(openSettings).toHaveBeenCalledTimes(1)
      expect(document.querySelector('.dsm-qoder-composer-panel')).toBeNull()
      expect(document.activeElement).not.toBe(trigger)
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      document.body.innerHTML = ''
    }
  })
})
