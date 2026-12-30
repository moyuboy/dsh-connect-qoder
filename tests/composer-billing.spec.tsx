// @vitest-environment jsdom
/**
 * 胶囊的数字必须跟着**此刻在计费的号**走，而不是跟着文档级总额走。
 *
 * 用户截图（2026-10-24）：面板高亮「当前选用 acct-b 777」，胶囊却读
 * 「QD AI · 888」——888 是已用量上限的 `ddd`（选中号）的余额。根因是胶囊读
 * usage 文档的文档级 `credits`，而那份文档是 `refreshUsage` 用**第一发目标**
 * （选中号）读上来的；池接管时真正计费的号另有其人，两个数必然分叉。
 *
 * 这里钉住四条：
 *   1. 表格给了 `current` 行 → 胶囊读**那一行**的余额，不读文档总额；
 *   2. 表格缺席但池视图给了 `current` 行 → 同上（composer 拉的是 full 文档，恒带）；
 *   3. 两者都缺席（旧宿主 / 池关）→ 退回选中号 = 文档总额（兼容面，行为不变）；
 *   4. 计费号哪都没有余额读数 → 显示「—」，不拿别的号的余额冒充。
 *
 * 参考：`tests/credit-position.spec.tsx`（同款挂载 harness）。
 */
import * as React from 'react'
import { act as actFromReact } from 'react'
import { act as actTestUtils } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComposerCredits } from '../src/client/ComposerCredits.tsx'

const act: typeof actFromReact = ((React as unknown as { act?: typeof actFromReact }).act
  ?? actTestUtils) as typeof actFromReact

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** Key-preserving translator：`{name}` 会被插进去，其余键名原样回显。 */
const t: any = (key: string, params?: Record<string, unknown>): string => {
  if (params === undefined || params === null) return key
  return [key, ...Object.entries(params).map(([k, v]) => `${k}=${String(v)}`)].join('|')
}

/** 截图同款现场：ddd 被排除（888）、acct-b接管（777）。 */
function takenOverDoc(poolAccounts: Array<Record<string, unknown>> | undefined): Record<string, unknown> {
  return {
    status: 'signed-in',
    accountId: 'ddd',
    accountName: 'ddd',
    credits: { total: 888 },
    creditsAtMs: Date.now(),
    accounts: [
      { id: 'ddd', accountName: 'ddd', selected: true },
      { id: 'ding', accountName: 'acct-b', selected: false },
    ],
    ...poolAccounts === undefined ? {} : { pool: { enabled: true, accounts: poolAccounts } },
    models: [],
    enabledModelKeys: [],
    offModelKeys: [],
    imageModelKeys: [],
  }
}

function stubFetch(input: {
  table: Array<Record<string, unknown>> | 'none'
  doc: Record<string, unknown>
}): void {
  vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
    if (String(url).includes('/account-credits')) {
      if (input.table === 'none') return { ok: true, status: 200, json: async () => [] } as Response
      return { ok: true, status: 200, json: async () => input.table } as Response
    }
    return { ok: true, status: 200, json: async () => input.doc } as Response
  }))
}

async function mountTrigger(): Promise<{ text: string, title: string | null, unmount: () => Promise<void> }> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root: Root = createRoot(container)
  await act(async () => {
    root.render(React.createElement(ComposerCredits, { t, provider: 'qoder', region: 'cn' } as any))
  })
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  const trigger = container.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-credits-trigger')
  const text = trigger?.textContent ?? ''
  const title = trigger?.getAttribute('title') ?? null
  return {
    text,
    title,
    async unmount() {
      await act(async () => { root.unmount() })
      container.remove()
      document.body.innerHTML = ''
    },
  }
}

/** 挂载并**点开面板**：表格（/account-credits）只在面板打开时才拉。 */
async function mountOpen(input: {
  table: Array<Record<string, unknown>>
  doc: Record<string, unknown>
}): Promise<{ triggerText: string, rowCredits: Map<string, string>, unmount: () => Promise<void> }> {
  stubFetch({ table: input.table, doc: input.doc })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root: Root = createRoot(container)
  await act(async () => {
    root.render(React.createElement(ComposerCredits, { t, provider: 'qoder', region: 'cn' } as any))
  })
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  const trigger = container.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-credits-trigger')!
  await act(async () => { trigger.click() })
  await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  const panel = document.querySelector('.dsm-qoder-composer-panel') as HTMLElement
  expect(panel).not.toBeNull()
  const rowCredits = new Map<string, string>()
  for (const tr of Array.from(panel.querySelectorAll('tbody tr'))) {
    // 名字在 `th[scope=row]` 里（可点切换按钮包着），余额在唯一的 `td` 里。
    const name = tr.querySelector('.dsm-qoder-composer-panel-name')?.textContent ?? ''
    rowCredits.set(name, tr.querySelector('td')?.textContent ?? '')
  }
  return {
    triggerText: trigger.textContent ?? '',
    rowCredits,
    async unmount() {
      await act(async () => { root.unmount() })
      container.remove()
      document.body.innerHTML = ''
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('胶囊数字跟着计费号走', () => {
  it('只轮询轻量 usage 文档，不请求按需对话历史', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
      urls.push(String(url))
      if (String(url).includes('/account-credits')) {
        return { ok: true, status: 200, json: async () => [] } as Response
      }
      return { ok: true, status: 200, json: async () => takenOverDoc(undefined) } as Response
    }))
    const mounted = await mountTrigger()
    expect(urls.length).toBeGreaterThan(0)
    expect(urls.some(url => url.includes('/plugins/dsh-connect-qoder/usage'))).toBe(true)
    expect(urls.every(url => !url.includes('credit-history'))).toBe(true)
    await mounted.unmount()
  })

  it('表格给了 current 行：读那一行的余额，不读文档总额（截图现场）', async () => {
    stubFetch({
      table: [
        { id: 'ddd', accountName: 'ddd', selected: true, current: false, credits: 888, excludedBy: 'out-of-credit' },
        { id: 'ding', accountName: 'acct-b', selected: false, current: true, credits: 777 },
      ],
      doc: takenOverDoc([
        { accountId: 'ddd', accountName: 'ddd', current: false, credits: 888 },
        { accountId: 'ding', accountName: 'acct-b', current: true, credits: 777 },
      ]),
    })
    const { text, title, unmount } = await mountTrigger()
    expect(text).toContain('777')
    expect(text).not.toContain('888')
    // 悬停说清 777 是谁的 —— 接管时「QD AI · 777」本身不说归属。
    expect(title).toContain('acct-b')
    await unmount()
  })

  it('表格缺席但池视图给了 current 行：读池视图那一行', async () => {
    stubFetch({
      table: 'none',
      doc: takenOverDoc([
        { accountId: 'ddd', accountName: 'ddd', current: false, credits: 888 },
        { accountId: 'ding', accountName: 'acct-b', current: true, credits: 777 },
      ]),
    })
    const { text, unmount } = await mountTrigger()
    expect(text).toContain('777')
    expect(text).not.toContain('888')
    await unmount()
  })

  it('计费号哪都没有余额读数：显示「—」，不拿别的号的余额冒充', async () => {
    stubFetch({
      table: 'none',
      doc: takenOverDoc([
        { accountId: 'ddd', accountName: 'ddd', current: false, credits: 888 },
        // current 行没有 credits（逐号读失败）—— 文档总额是 ddd 的，不能拿来顶。
        { accountId: 'ding', accountName: 'acct-b', current: true },
      ]),
    })
    const { text, unmount } = await mountTrigger()
    expect(text).toContain('—')
    expect(text).not.toContain('888')
    await unmount()
  })

  it('旧宿主 / 池关（无 current 行）：退回选中号 = 文档总额，行为不变', async () => {
    stubFetch({
      table: 'none',
      doc: takenOverDoc(undefined),
    })
    const { text, unmount } = await mountTrigger()
    expect(text).toContain('888')
    await unmount()
  })

  it('面板打开后表格给了 current 行：胶囊仍读计费号（表格路径）', async () => {
    const { triggerText, unmount } = await mountOpen({
      table: [
        { id: 'ddd', accountName: 'ddd', selected: true, current: false, credits: 888, excludedBy: 'out-of-credit' },
        { id: 'ding', accountName: 'acct-b', selected: false, current: true, credits: 777 },
      ],
      doc: takenOverDoc([
        { accountId: 'ddd', accountName: 'ddd', current: false, credits: 888 },
        { accountId: 'ding', accountName: 'acct-b', current: true, credits: 777 },
      ]),
    })
    expect(triggerText).toContain('777')
    expect(triggerText).not.toContain('888')
    await unmount()
  })

  it('选中行自己没有读数时回填**文档总额**，不回填胶囊显示值（否则 ddd 行会显示接管号的 777）', async () => {
    const { rowCredits, unmount } = await mountOpen({
      // 表格只给身份不给余额：回填必须走文档总额（ddd 自己的 888）。
      table: [
        { id: 'ddd', accountName: 'ddd', selected: true, current: false },
        { id: 'ding', accountName: 'acct-b', selected: false, current: true },
      ],
      doc: takenOverDoc([
        { accountId: 'ddd', accountName: 'ddd', current: false, credits: 888 },
        { accountId: 'ding', accountName: 'acct-b', current: true, credits: 777 },
      ]),
    })
    expect(rowCredits.get('ddd')).toContain('888')
    expect(rowCredits.get('ddd')).not.toContain('777')
    await unmount()
  })

  it('没有接管（current 就是选中号）：文档总额即计费号余额，两路同值', async () => {
    stubFetch({
      table: 'none',
      doc: takenOverDoc([
        { accountId: 'ddd', accountName: 'ddd', current: true, credits: 888 },
        { accountId: 'ding', accountName: 'acct-b', current: false, credits: 777 },
      ]),
    })
    const { text, unmount } = await mountTrigger()
    expect(text).toContain('888')
    await unmount()
  })

  it('servingUnavailable（所有 current=false）：胶囊显示 —，不把排除号宣称为当前计费', async () => {
    const doc = takenOverDoc([
        { accountId: 'ddd', accountName: 'ddd', current: false, credits: 888 },
        { accountId: 'ding', accountName: 'acct-b', current: false, credits: 777 },
      ])
    ;(doc['pool'] as Record<string, unknown>)['servingUnavailable'] = true
    stubFetch({ table: 'none', doc })
    const { text, title, unmount } = await mountTrigger()
    expect(text).toContain('—')
    expect(text).not.toContain('888')
    expect(title).toBeNull()
    await unmount()
  })

  it('有 current 字段但全为 false（无 servingUnavailable 标记）：不回退选中号，显示 —', async () => {
    const doc = takenOverDoc([
      { accountId: 'ddd', accountName: 'ddd', current: false, credits: 888 },
      { accountId: 'ding', accountName: 'acct-b', current: false, credits: 777 },
    ])
    ;(doc['pool'] as Record<string, unknown>)['servingUnavailable'] = false
    stubFetch({ table: 'none', doc })
    const { text, title, unmount } = await mountTrigger()
    expect(text).toContain('—')
    expect(text).not.toContain('888')
    expect(title).toBeNull()
    await unmount()
  })
})

/**
 * 面板形态（本地最终口径）：
 *   - 两列「账号 / 积分」，每行只放一个总额；没有独立专属积分列，也不在数字下常驻组成行。
 *   - 合计 = 基础 + 加量 + counted === true 的专属积分（团队包 counted:false 不计入）。
 *   - 明细走行悬停 title 与账号格 aria-label，二者同源：合计、逐桶（团队标不计入）、
 *     基础积分到期行（正常/临期/已过/未知）、逐条专属积分（各自有效期/未知；Qwen 计入
 *     不带后缀，其余带「不计入合计」）。
 * 金额/账号均为合成夹具。
 */
describe('composer 面板：两列总额与行悬停/aria 明细', () => {
  async function openPanel(input: {
    table: Array<Record<string, unknown>>
    doc: Record<string, unknown>
  }): Promise<{
    headers: string[]
    creditsByRow: Map<string, string>
    titlesByRow: Map<string, string | null>
    ariaByRow: Map<string, string | null>
    panelClass: string
    unmount: () => Promise<void>
  }> {
    stubFetch({ table: input.table, doc: input.doc })
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root: Root = createRoot(container)
    await act(async () => {
      root.render(React.createElement(ComposerCredits, { t, provider: 'qoder-global', region: 'global' } as any))
    })
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    const trigger = container.querySelector<HTMLButtonElement>('button.dsm-qoder-composer-credits-trigger')!
    await act(async () => { trigger.click() })
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
    const panel = document.querySelector('.dsm-qoder-composer-panel') as HTMLElement
    expect(panel).not.toBeNull()
    const headers = Array.from(panel.querySelectorAll('thead th')).map(th => th.textContent ?? '')
    const creditsByRow = new Map<string, string>()
    const titlesByRow = new Map<string, string | null>()
    const ariaByRow = new Map<string, string | null>()
    for (const tr of Array.from(panel.querySelectorAll('tbody tr'))) {
      const name = tr.querySelector('.dsm-qoder-composer-panel-name')?.textContent ?? ''
      creditsByRow.set(name, tr.querySelector('td.dsm-qoder-composer-panel-num')?.textContent ?? '')
      titlesByRow.set(name, tr.getAttribute('title'))
      ariaByRow.set(name, tr.querySelector('th[scope="row"]')?.getAttribute('aria-label') ?? null)
    }
    return {
      headers,
      creditsByRow,
      titlesByRow,
      ariaByRow,
      panelClass: panel.className,
      async unmount() {
        await act(async () => { root.unmount() })
        container.remove()
        document.body.innerHTML = ''
      },
    }
  }

  const docWith = (creditsTotal: number): Record<string, unknown> => ({
    ...takenOverDoc(undefined),
    accountId: 'a',
    accountName: 'acct-a',
    credits: { total: creditsTotal },
  })

  it('两列：即使有 creditPackages 与专属积分也不多出列，行里只显示一个总额', async () => {
    const view = await openPanel({
      table: [
        {
          id: 'a',
          accountName: 'acct-a',
          selected: true,
          current: true,
          credits: 900,
          creditPackages: [
            { packageName: 'base', remain: 500, size: 1000 },
            { packageName: 'addon', remain: 300, size: 300 },
            { packageName: 'org', remain: 400, size: 400, counted: false },
          ],
          dedicatedPackages: [
            { id: 'q', title: { zh: 'Qwen 专属积分', en: 'Qwen Exclusive Credits' }, remain: 100, size: 100, counted: true },
            { id: 'b', title: { zh: 'Qoder Bot 专属积分', en: 'Qoder Bot Exclusive Credits' }, remain: 50, size: 50, counted: false },
          ],
        },
      ],
      doc: docWith(900),
    })
    expect(view.headers).toEqual(['composer.account', 'composer.credits'])
    expect(view.creditsByRow.get('acct-a')).toBe('900')
    expect(view.panelClass).toBe('dsm-qoder-composer-panel')
    expect(document.querySelector('td.dsm-qoder-composer-panel-dedicated')).toBeNull()
    expect(document.querySelector('.dsm-qoder-composer-panel-composition')).toBeNull()
    expect(document.querySelector('.dsm-qoder-composer-panel-wide')).toBeNull()
    await view.unmount()
  })

  it('行悬停与账号格 aria-label 同源：合计、逐桶、团队标不计入、专属逐条（Qwen 无后缀 / Bot 有后缀）', async () => {
    const view = await openPanel({
      table: [
        {
          id: 'a',
          accountName: 'acct-a',
          selected: true,
          current: true,
          credits: 900,
          creditPackages: [
            { packageName: 'base', remain: 500, size: 1000 },
            { packageName: 'addon', remain: 300, size: 300 },
            { packageName: 'org', remain: 400, size: 400, counted: false },
          ],
          dedicatedPackages: [
            { id: 'q', title: { zh: 'Qwen 专属积分', en: 'Qwen Exclusive Credits' }, remain: 100, size: 100, counted: true },
            { id: 'b', title: { zh: 'Qoder Bot 专属积分', en: 'Qoder Bot Exclusive Credits' }, remain: 50, size: 50, counted: false },
          ],
        },
      ],
      doc: docWith(900),
    })
    const title = view.titlesByRow.get('acct-a') ?? ''
    const aria = view.ariaByRow.get('acct-a') ?? ''
    expect(title).toContain('composer.creditTotal|amount=900')
    expect(title).toContain('composer.packageBase: composer.creditRemain|amount=500')
    expect(title).toContain('composer.packageAddon: composer.creditRemain|amount=300')
    expect(title).toContain('composer.packageOrg: composer.creditRemain|amount=400')
    const lines = title.split('\n')
    const orgLine = lines.find(line => line.includes('composer.packageOrg')) ?? ''
    expect(orgLine).toContain('composer.creditNotCounted')
    const qwenLine = lines.find(line => line.includes('Qwen Exclusive Credits')) ?? ''
    const botLine = lines.find(line => line.includes('Qoder Bot Exclusive Credits')) ?? ''
    expect(qwenLine).not.toBe('')
    expect(botLine).not.toBe('')
    expect(qwenLine).not.toContain('composer.creditNotCounted')
    expect(botLine).toContain('composer.creditNotCounted')
    // aria-label 是同一份信息的单行版（不含换行，以 · 连接）。
    expect(aria).not.toContain('\n')
    expect(aria).toContain('composer.creditTotal|amount=900')
    expect(aria).toContain('Qwen Exclusive Credits')
    expect(aria).toContain('Qoder Bot Exclusive Credits')
    await view.unmount()
  })

  it('只有专属积分、没有 packages：悬停仍显示，回退合计只算 counted 的专属积分', async () => {
    const view = await openPanel({
      table: [
        {
          id: 'a',
          accountName: 'acct-a',
          selected: false,
          current: true,
          dedicatedPackages: [
            { id: 'q', title: { zh: 'Qwen 专属积分', en: 'Qwen Exclusive Credits' }, remain: 700, size: 700, counted: true },
            { id: 'b', title: { zh: 'Qoder Bot 专属积分', en: 'Qoder Bot Exclusive Credits' }, remain: 500, size: 500, counted: false },
          ],
        },
      ],
      doc: { ...docWith(700), accountId: 'doc', accountName: 'acct-doc' },
    })
    const title = view.titlesByRow.get('acct-a') ?? ''
    expect(view.creditsByRow.get('acct-a')).toBe('—')
    // 宿主没给 credits 时，回退合计 = 计入的 Qwen 700；Bot 的 500 不算进去。
    expect(title).toContain('composer.creditTotal|amount=700')
    expect(title).not.toContain('composer.creditTotal|amount=1,200')
    expect(title).toContain('Qwen Exclusive Credits')
    expect(title).toContain('Qoder Bot Exclusive Credits')
    await view.unmount()
  })

  it('回退合计：packages 非 counted:false 的 remain + 专属 counted:true 的 remain', async () => {
    const view = await openPanel({
      table: [
        {
          id: 'a',
          accountName: 'acct-a',
          selected: false,
          current: true,
          creditPackages: [
            { packageName: 'base', remain: 200, size: 1000 },
            { packageName: 'addon', remain: 100, size: 300 },
            { packageName: 'org', remain: 900, size: 900, counted: false },
          ],
          dedicatedPackages: [
            { id: 'q', title: { en: 'Qwen Exclusive Credits' }, remain: 50, size: 50, counted: true },
            { id: 'b', title: { en: 'Qoder Bot Exclusive Credits' }, remain: 900, size: 900, counted: false },
          ],
        },
      ],
      doc: { ...docWith(350), accountId: 'doc', accountName: 'acct-doc' },
    })
    const title = view.titlesByRow.get('acct-a') ?? ''
    expect(title).toContain('composer.creditTotal|amount=350')
    await view.unmount()
  })

  it('基础积分到期行：正常 / 3 天内临期 / 已过期 / 未知（哨兵与非有限值）', async () => {
    const DAY = 86_400_000
    const tableFor = (baseExpiresAtMs: unknown): Array<Record<string, unknown>> => [
      {
        id: 'a',
        accountName: 'acct-a',
        selected: true,
        current: true,
        credits: 888,
        creditPackages: [{ packageName: 'base', remain: 888, size: 888 }],
        ...typeof baseExpiresAtMs === 'number' ? { baseExpiresAtMs } : {},
      },
    ]
    const atTitle = async (baseExpiresAtMs: unknown): Promise<string> => {
      const view = await openPanel({ table: tableFor(baseExpiresAtMs), doc: docWith(888) })
      const title = view.titlesByRow.get('acct-a') ?? ''
      await view.unmount()
      return title
    }
    expect(await atTitle(Date.now() + 10 * DAY)).toContain('composer.creditBaseExpiryAt')
    const soon = await atTitle(Date.now() + 2 * DAY)
    expect(soon).toContain('composer.creditBaseExpirySoon')
    expect(soon).toContain('row.remainingDays|count=2')
    expect(await atTitle(Date.now() - DAY)).toContain('composer.creditBaseExpiryPast')
    // 缺失 / 9999 哨兵 / <=0 / 非有限：都按未知（不能显示 1970/9999/Invalid Date）。
    for (const value of [undefined, 253402214400000, Date.UTC(9000, 0, 1), 0, -1, Number.POSITIVE_INFINITY, '2027-01-13']) {
      const title = await atTitle(value)
      expect(title, `value=${String(value)}`).toContain('composer.creditBaseExpiryUnknown')
      expect(title).not.toContain('Invalid Date')
    }
  })

  it('没有基础积分时不追加基础到期行（即便上游给了 expiresAt）', async () => {
    const view = await openPanel({
      table: [
        {
          id: 'a',
          accountName: 'acct-a',
          selected: true,
          current: true,
          credits: 888,
          baseExpiresAtMs: Date.now() + 10 * 86_400_000,
          creditPackages: [{ packageName: 'addon', remain: 888, size: 888 }],
        },
      ],
      doc: docWith(888),
    })
    const title = view.titlesByRow.get('acct-a') ?? ''
    expect(title).not.toContain('composer.creditBaseExpiry')
    await view.unmount()
  })

  it('专属积分到期：有效有效期 / 缺失 / 哨兵 / 非正数都正确降级；remain/size 缺失画 —', async () => {
    const DAY = 86_400_000
    const view = await openPanel({
      table: [
        {
          id: 'a',
          accountName: 'acct-a',
          selected: true,
          current: true,
          credits: 0,
          dedicatedPackages: [
            { id: 'q1', title: { en: 'Qwen Exclusive Credits' }, remain: 888, size: 1000, expiresAtMs: Date.now() + 5 * DAY, counted: true },
            { id: 'q2', title: { en: 'Qwen Expired Sentinel' }, remain: 888, size: 1000, expiresAtMs: 253402214400000, counted: true },
            { id: 'q3', title: { en: 'Qoder Bot Exclusive Credits' }, counted: false },
          ],
        },
      ],
      doc: docWith(1776),
    })
    const lines = (view.titlesByRow.get('acct-a') ?? '').split('\n')
    const q1 = lines.find(line => line.includes('Qwen Exclusive Credits')) ?? ''
    const q2 = lines.find(line => line.includes('Qwen Expired Sentinel')) ?? ''
    const q3 = lines.find(line => line.includes('Qoder Bot Exclusive Credits')) ?? ''
    expect(q1).toContain('composer.creditDedicatedExpires')
    expect(q1).not.toContain('composer.creditNotCounted')
    expect(q2).toContain('composer.creditDedicatedExpiryUnknown')
    expect(q2).not.toContain('9999')
    expect(q3).toContain('composer.creditDedicatedExpiryUnknown')
    expect(q3).toContain('composer.creditNotCounted')
    // q3 没有 remain/size：画「—」，不写成 0（0 是「用完了」的断言）。
    expect(q3).toContain('composer.creditRemain|amount=—')
    expect(q3).not.toContain('amount=0')
    await view.unmount()
  })

  it('没有分桶也没有专属积分：行照常显示总额，不挂空的悬停明细', async () => {
    const view = await openPanel({
      table: [
        { id: 'a', accountName: 'acct-a', selected: true, current: true, credits: 300 },
      ],
      doc: docWith(300),
    })
    expect(view.creditsByRow.get('acct-a')).toBe('300')
    // 没有明细可挂：标题/读屏只保留抬头（账号名 · 当前选用），不挂空的「合计」段。
    expect(view.titlesByRow.get('acct-a')).toBe('acct-a · composer.currentPick')
    expect(view.ariaByRow.get('acct-a')).toBe('acct-a · composer.currentPick')
    expect(view.panelClass).not.toContain('dsm-qoder-composer-panel-wide')
    expect(document.querySelector('.dsm-qoder-composer-panel-composition')).toBeNull()
    await view.unmount()
  })
})
