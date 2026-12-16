/**
 * 宿主核心审查修复（1.29.1）的回归测试。
 *
 * 覆盖：
 *   - 两个区域的 `/usage` 刷新代次互不抢占（cn 的在飞刷新不会被 global 的刷新丢弃）；
 *   - 删除当前选中且属于池的账号时，`accountId` 与 `memberAccountIds` 都真正落盘、不复活；
 *   - 批量测试每条探针保留真实观测时刻，收尾不重新 `Date.now()` 覆盖更新的 live 观测；
 *   - 自动档删除 vault 首账号后，`/usage?detail=fast` 不把旧账号的余额挂到新账号；
 *   - 池接管候选过滤无凭据的幽灵成员；
 *   - 导入去重计数 + 写入中途失败的部分进度消息。
 *
 * 测试用假 PAT / 假账号名 / 假余额；`DSH_HOME` 由 vitest setup 隔离到临时目录。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import * as Qoder from '../src/index.ts'
import { QoderAccountStore, type QoderStoredAccount } from '../src/accounts.ts'
import { qoderAccountId } from '../src/credentials.ts'
import { readPoolDocument, writePoolProbes } from '../src/account-pool-store.ts'

interface CapturedRoute {
  kind?: string
  path: string
  handler: (req: RequestLike, res: Record<string, unknown>) => Promise<void> | void
}

interface RequestLike {
  method: string
  url: string
  headers: Record<string, string>
  on: (event: string, listener: (chunk?: unknown) => void) => void
}

let context: Context | undefined

class MemorySettings extends Service {
  readonly writable = true
  constructor(ctx: Context) {
    super(ctx, 'settings')
  }
  describe() {
    return []
  }
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function waitFor(cond: () => boolean, timeoutMs = 10_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const tick = (): void => {
      try {
        if (cond()) {
          resolve()
          return
        }
      } catch { /* 继续等 */ }
      if (Date.now() - started > timeoutMs) {
        reject(new Error('waitFor timeout'))
        return
      }
      setTimeout(tick, 20)
    }
    tick()
  })
}

function fakeResponse(): { node: Record<string, unknown>, status: () => number, body: () => string } {
  let code = 0
  let payload = ''
  const node: Record<string, unknown> = {
    statusCode: 0,
    setHeader: () => {},
    end(chunk?: unknown) { if (chunk !== undefined) payload = String(chunk); node.writableEnded = true },
    writeHead(code_: number) { code = code_; (node as { statusCode: number }).statusCode = code_ },
    writableEnded: false,
    destroyed: false,
    get headersSent() { return false },
  }
  return { node, status: () => code, body: () => payload }
}

function fakeRequest(method: string, url: string, body?: unknown): RequestLike {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
  return {
    method,
    url,
    headers: { origin: 'http://127.0.0.1:19387' },
    on: (event: string, listener: (chunk?: unknown) => void) => {
      if (payload !== undefined && event === 'data') listener(payload)
      if (event === 'end') listener()
    },
  }
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** A settings service with one row whose value is the same object as the plugin's config. */
function makeRowSettings(live: Record<string, unknown>, delayRef: { current: number }) {
  return class extends Service {
    readonly writable = true
    constructor(ctx: Context) {
      super(ctx, 'settings')
    }
    describe(): Array<{ ns: string, value: unknown }> {
      return [{ ns: 'dsh-connect-qoder', value: live }]
    }
    async mutate(_ns: string, ops: Array<{ op: 'set', path: string[], value: unknown }>): Promise<void> {
      if (delayRef.current > 0) await delay(delayRef.current)
      for (const op of ops) live[op.path[0]!] = op.value
    }
  }
}

async function mountPlugin(
  config: Record<string, unknown>,
  options: { rowSettings?: boolean, delayRef?: { current: number } } = {},
): Promise<CapturedRoute[]> {
  const routes: CapturedRoute[] = []
  const ctx = new Context()
  context = ctx
  await ctx.plugin(LlmRuntime)
  if (options.rowSettings === true) {
    await ctx.plugin(makeRowSettings(config, options.delayRef ?? { current: 0 }))
  } else {
    await ctx.plugin(MemorySettings)
  }
  ctx.provide('webServer', {
    register: (entry: CapturedRoute) => { routes.push(entry); return () => {} },
  } as never)
  Qoder.apply(ctx, config as unknown as Qoder.Config)
  await waitFor(() => ctx.llm.listProviders().some(p => p.id === 'qoder'))
  await waitFor(() => routes.some(route => route.path.includes('/usage')))
  return routes
}

function routeOf(routes: CapturedRoute[], needle: string): CapturedRoute {
  const route = routes.find(entry => entry.path.includes(needle))
  if (route === undefined) throw new Error(`route not found: ${needle}`)
  return route
}

const MODEL_LIST = {
  chat: [
    {
      key: 'qfmodel', display_name: 'Qwen3.8-Flash', price_factor: 0,
      is_vl: true, is_reasoning: true, is_free: true,
      thinking_config: { enabled: { efforts: { low: {}, medium: {}, xhigh: {} } } },
      context_config: { c200k: { token_count: 200_000 } },
    },
  ],
}

function sseAnswer(): Response {
  const body = `data: ${JSON.stringify({ body: JSON.stringify({ content: 'ok' }) })}\n\n`
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function defaultUpstream(url: string): Response | undefined {
  if (url.includes('/algo/api/v2/model/list')) return jsonResponse(MODEL_LIST)
  if (url.includes('/jobToken')) {
    return jsonResponse({
      id: 'demo-user', name: 'acct-demo', expireTime: Date.now() + 86_400_000,
      securityOauthToken: 'jt-fixture', refreshToken: 'rt-fixture',
    })
  }
  if (url.includes('/sash/api/v2/me/usage')) return jsonResponse({ userQuota: { total: 888, used: 0 } })
  if (url.includes('/sash/api/v1/me/campaigns')) return jsonResponse({})
  return undefined
}

beforeEach(async () => {
  await new QoderAccountStore('cn').clear()
  await new QoderAccountStore('global').clear()
})

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

describe('1.29.1 宿主核心修复', () => {
  it('cn 与 global 并发刷新 /usage 时各自保留结果，互不抢占代次', async () => {
    const realFetch = globalThis.fetch
    const cnPat = 'pt-fixture-cn-review-0001'
    const globalPat = 'pt-fixture-global-review-0002'
    let cnUsage = 800
    let globalUsage = 700
    let blockCn = false
    let releaseCn: (() => void) | undefined
    let cnStarted: (() => void) | undefined
    const cnStartedPromise = new Promise<void>((resolve) => { cnStarted = resolve })
    const cnGate = new Promise<void>((resolve) => { releaseCn = resolve })
    let inFlight = 0
    let calls = 0

    globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
      const url = String(input)
      if (url.includes('/sash/api/v2/me/usage')) {
        const isCn = url.includes('qoder.com.cn')
        calls += 1
        inFlight += 1
        try {
          if (isCn && blockCn) {
            cnStarted?.()
            await cnGate
          }
          return jsonResponse({ userQuota: { total: isCn ? cnUsage : globalUsage, used: 0 } })
        } finally {
          inFlight -= 1
        }
      }
      return defaultUpstream(url) ?? jsonResponse({})
    }) as typeof fetch

    try {
      const config = { regions: { cn: { pat: cnPat }, global: { pat: globalPat } } }
      const routes = await mountPlugin(config)
      const usage = routeOf(routes, '/usage')
      // 等挂载期自动触发的 usage 读全部落定，避免它们混进下面的受控请求。
      await waitFor(() => calls >= 1 && inFlight === 0)
      let lastCalls = calls
      let stableSince = Date.now()
      while (Date.now() - stableSince < 250) {
        await delay(25)
        if (calls !== lastCalls || inFlight > 0) {
          lastCalls = calls
          stableSince = Date.now()
        }
      }

      cnUsage = 111
      globalUsage = 222
      blockCn = true
      const cnResponse = fakeResponse()
      const cnRequest = usage.handler(
        fakeRequest('GET', `${usage.path}?region=cn`),
        cnResponse.node,
      )
      await cnStartedPromise
      const globalResponse = fakeResponse()
      await usage.handler(
        fakeRequest('GET', `${usage.path}?region=global`),
        globalResponse.node,
      )
      releaseCn?.()
      await cnRequest

      const cnDoc = JSON.parse(cnResponse.body()) as { credits?: { total: number }, refreshError?: string }
      const globalDoc = JSON.parse(globalResponse.body()) as { credits?: { total: number }, refreshError?: string }
      expect(globalResponse.status()).toBe(200)
      expect(cnDoc.refreshError).toBeUndefined()
      expect(cnDoc.credits?.total).toBe(111)
      // global 区域在无设备风控组件的测试机上可能取不到用量（credits 缺席）；这里
      // 只要求它完成了一次刷新且没有干扰 cn 的代次。若环境有风控组件则读到 222。
      expect(globalDoc.credits?.total === undefined || globalDoc.credits.total === 222).toBe(true)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('删除当前选中且属于池的账号：accountId 与池成员真正落盘，不复活', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
      return defaultUpstream(String(input)) ?? jsonResponse({})
    }) as typeof fetch
    const store = new QoderAccountStore('cn')
    const patA = 'pt-fixture-delete-a'
    const patB = 'pt-fixture-delete-b'
    await store.add(patA, 'acct-a')
    await store.add(patB, 'acct-b')
    const idA = qoderAccountId(patA)
    const idB = qoderAccountId(patB)
    const live: Record<string, unknown> = {
      regions: {
        cn: {
          pat: '',
          accountId: idA,
          pool: {
            enabled: true,
            targetModelId: 'qfmodel',
            autoCheckin: true,
            probeInputTokens: 1234,
            memberAccountIds: [idA, idB],
            orderAccountIds: [idB, idA],
          },
        },
      },
    }
    const delayRef = { current: 30 }

    try {
      const routes = await mountPlugin(live, { rowSettings: true, delayRef })
      const pool = routeOf(routes, '/pool')
      const response = fakeResponse()
      await pool.handler(
        fakeRequest('POST', `${pool.path}?region=cn&action=remove&accountId=${encodeURIComponent(idA)}`),
        response.node,
      )
      expect(response.status()).toBe(200)
      const readState = (): { accountId?: string, pool?: Record<string, unknown> } => {
        const regions = live['regions'] as Record<string, Record<string, unknown>>
        return regions['cn'] as { accountId?: string, pool?: Record<string, unknown> }
      }
      expect(readState().accountId).toBe('')
      expect(readState().pool?.['memberAccountIds']).toEqual([idB])
      // 其余 pool 字段必须保留（局部 pool 补丁不能把它们吃掉）。
      expect(readState().pool?.['targetModelId']).toBe('qfmodel')
      expect(readState().pool?.['autoCheckin']).toBe(true)
      expect(readState().pool?.['probeInputTokens']).toBe(1234)
      expect(readState().pool?.['orderAccountIds']).toEqual([idB, idA])

      // 等过延迟写入窗口再确认：不存在第二个并发写入把旧 accountId 写回来。
      await delay(120)
      expect(readState().accountId).toBe('')
      expect(readState().pool?.['memberAccountIds']).toEqual([idB])
      expect((await store.vaultAccounts()).map(account => account.id)).toEqual([idB])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('批量测试收尾不重打时间戳，早期行的探针保留完成时刻而不是整批结束时刻', async () => {
    const realFetch = globalThis.fetch
    const patA = 'pt-fixture-batch-a'
    const patB = 'pt-fixture-batch-b'
    const store = new QoderAccountStore('cn')
    await store.add(patA, 'acct-a')
    await store.add(patB, 'acct-b')
    const idA = qoderAccountId(patA)
    const idB = qoderAccountId(patB)
    const chatFinishedAt: number[] = []
    let chatCalls = 0

    globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
      const url = String(input)
      if (url.includes('/agent_chat_generation')) {
        chatCalls += 1
        const call = chatCalls
        if (call === 2) await delay(750)
        chatFinishedAt.push(Date.now())
        return sseAnswer()
      }
      return defaultUpstream(url) ?? jsonResponse({})
    }) as typeof fetch

    try {
      const config = {
        regions: {
          cn: {
            pat: '',
            accountId: idA,
            enabledModelKeys: ['qfmodel'],
            pool: {
              enabled: true,
              targetModelId: 'qfmodel',
              memberAccountIds: [idA, idB],
              orderAccountIds: [idA, idB],
            },
          },
        },
      }
      const routes = await mountPlugin(config)
      const pool = routeOf(routes, '/pool')
      const response = fakeResponse()
      await pool.handler(fakeRequest('POST', `${pool.path}?region=cn&action=test`), response.node)
      expect(response.status()).toBe(200)
      const answer = JSON.parse(response.body()) as { rows?: Array<{ accountId: string }> }
      expect(answer.rows?.map(row => row.accountId)).toEqual([idA, idB])
      expect(chatFinishedAt).toHaveLength(2)

      let document = await readPoolDocument('cn')
      const deadline = Date.now() + 3000
      while (document.probes[idA] === undefined || document.probes[idB] === undefined) {
        if (Date.now() > deadline) throw new Error('pool probes not written in time')
        await delay(20)
        document = await readPoolDocument('cn')
      }
      const probeA = document.probes[idA]!
      const probeB = document.probes[idB]!
      // A 行完成后立刻定型；B 还延迟了 750ms + 账号间隔。旧实现会在整批结束时
      // 用新的 Date.now() 重打 A 的 atMs，使 A 与自身完成时刻相差约一个 B 的耗时。
      expect(Math.abs(probeA.atMs - chatFinishedAt[0]!)).toBeLessThan(350)
      expect(Math.abs(probeB.atMs - chatFinishedAt[1]!)).toBeLessThan(350)
      expect(probeA.atMs).toBeLessThan(probeB.atMs - 300)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('自动档外部删除首个 vault 账号后，fast 文档不把旧账号余额挂到新账号', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
      const url = String(input)
      if (url.includes('/sash/api/v2/me/usage')) return jsonResponse({ userQuota: { total: 111, used: 0 } })
      return defaultUpstream(url) ?? jsonResponse({})
    }) as typeof fetch
    const store = new QoderAccountStore('cn')
    const patA = 'pt-fixture-auto-a'
    const patB = 'pt-fixture-auto-b'
    await store.add(patA, 'acct-a')
    await store.add(patB, 'acct-b')
    const idA = qoderAccountId(patA)
    const idB = qoderAccountId(patB)

    try {
      const config = { regions: { cn: { pat: '' } } }
      const routes = await mountPlugin(config)
      const usage = routeOf(routes, '/usage')
      const fullResponse = fakeResponse()
      await usage.handler(fakeRequest('GET', `${usage.path}?region=cn`), fullResponse.node)
      const fullDoc = JSON.parse(fullResponse.body()) as { accountId?: string, credits?: { total: number } }
      expect(fullDoc.accountId).toBe(idA)
      expect(fullDoc.credits?.total).toBe(111)

      // 直接改 vault（外部/别的进程），不经过会等待 refreshUsage 的删除路由：
      // serving 已经变成 B，但内存里的缓存仍属于 A。
      await store.remove(idA)

      const fastResponse = fakeResponse()
      await usage.handler(fakeRequest('GET', `${usage.path}?region=cn&detail=fast`), fastResponse.node)
      const fastDoc = JSON.parse(fastResponse.body()) as { accountId?: string, credits?: { total: number } }
      expect(fastDoc.accountId).toBe(idB)
      expect(fastDoc.credits).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('池接管候选过滤无凭据幽灵成员，不把 current 判给不存在的成员', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
      return defaultUpstream(String(input)) ?? jsonResponse({})
    }) as typeof fetch
    const store = new QoderAccountStore('cn')
    const patA = 'pt-fixture-ghost-a'
    const patB = 'pt-fixture-ghost-b'
    await store.add(patA, 'acct-a')
    await store.add(patB, 'acct-b')
    const idA = qoderAccountId(patA)
    const idB = qoderAccountId(patB)
    const ghostId = 'pat-0000000000000000'
    await writePoolProbes('cn', {
      [idA]: { outcome: 'out-of-credit', atMs: Date.now(), source: 'test-batch' },
    })

    try {
      const config = {
        regions: {
          cn: {
            pat: '',
            accountId: idA,
            pool: {
              enabled: true,
              targetModelId: 'qfmodel',
              memberAccountIds: [ghostId, idB],
              orderAccountIds: [ghostId, idB],
            },
          },
        },
      }
      const routes = await mountPlugin(config)
      await delay(50)
      const credits = routeOf(routes, '/account-credits')
      const response = fakeResponse()
      await credits.handler(fakeRequest('GET', `${credits.path}?region=cn`), response.node)
      expect(response.status()).toBe(200)
      const rows = JSON.parse(response.body()) as Array<{ id: string, current?: boolean }>
      const rowB = rows.find(row => row.id === idB)
      const rowA = rows.find(row => row.id === idA)
      expect(rowB?.current).toBe(true)
      expect(rowA?.current).toBe(false)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('导入重复 PAT 只计一条；写入中途失败时报告已写数量', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
      return defaultUpstream(String(input)) ?? jsonResponse({})
    }) as typeof fetch
    const routes = await mountPlugin({ regions: { cn: { pat: '' } } })
    const transfer = routeOf(routes, '/transfer')
    const record = (pat: string, nickname: string, uid: string): Record<string, unknown> => ({
      access_token: pat,
      uid,
      nickname,
      email: 'acct-a@example.com',
      domain: 'qoder.com.cn',
    })

    const duplicatePat = 'pt-fixture-import-duplicate'
    const duplicateText = JSON.stringify([
      record(duplicatePat, 'acct-old', 'uid-1'),
      record(duplicatePat, 'acct-new', 'uid-2'),
    ])
    const duplicateResponse = fakeResponse()
    await transfer.handler(
      fakeRequest('POST', `${transfer.path}?region=cn&action=import`, { text: duplicateText, indexes: [0, 1] }),
      duplicateResponse.node,
    )
    expect(duplicateResponse.status()).toBe(200)
    expect(JSON.parse(duplicateResponse.body())).toMatchObject({ imported: 1, skipped: 0 })
    const saved = await new QoderAccountStore('cn').vaultAccounts()
    expect(saved).toHaveLength(1)
    expect(saved[0]?.accountName).toBe('acct-new')

    // 第二个账号写入时模拟 vault 拒绝（例如磁盘/锁失败）：错误里必须交代已写 1 条。
    await new QoderAccountStore('cn').clear()
    const storeProto = QoderAccountStore.prototype
    const originalAdd = storeProto.add
    let addCalls = 0
    storeProto.add = async function (this: QoderAccountStore, pat: string, accountName: string): Promise<QoderStoredAccount> {
      addCalls += 1
      if (addCalls === 2) throw new Error('simulated vault write failure')
      return originalAdd.call(this, pat, accountName)
    }
    try {
      const partialText = JSON.stringify([
        record('pt-fixture-import-first', 'acct-first', 'uid-3'),
        record('pt-fixture-import-second', 'acct-second', 'uid-4'),
      ])
      const failureResponse = fakeResponse()
      await transfer.handler(
        fakeRequest('POST', `${transfer.path}?region=cn&action=import`, { text: partialText, indexes: [0, 1] }),
        failureResponse.node,
      )
      expect(failureResponse.status()).not.toBe(200)
      const failure = JSON.parse(failureResponse.body()) as { error?: string }
      expect(failure.error).toContain('import stopped after 1 of 2 account(s)')
    } finally {
      storeProto.add = originalAdd
    }
  })
})
