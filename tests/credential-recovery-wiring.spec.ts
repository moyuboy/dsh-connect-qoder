/**
 * 凭据恢复接线（宿主 -> 路由 -> 响应 `recovery.usableAccount`）。
 *
 * 回归起点：`credentialRecoveryOf` 早已存在，但路由依赖里没传 `credentialRecovery`，
 * 正式 `/usage` 永远走保守回退；而且它每次调用都新建探测实例，TTL 缓存随请求蒸发。
 *
 * 这里从宿主入口（`Qoder.apply`）走真实 `/usage` 路由，只替换上游 fetch 与假账号：
 *   - fast 首屏不探测（冷缓存下也不打备用账号）；
 *   - 完整文档仅在 `credentialRejected` 时探测，并把实测可用的备用账号写进
 *     `recovery.usableAccount`，不改选择、不自动切号；
 *   - 第二次请求复用探测缓存，不重复打上游；
 *   - 备用账号 5xx / 无结果时不被误判为可用。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import * as Qoder from '../src/index.ts'
import { QoderAccountStore } from '../src/accounts.ts'
import { qoderAccountId } from '../src/credentials.ts'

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

interface UsageDocument {
  accountId?: string
  credentialRejected?: boolean
  credits?: { total?: number }
  recovery?: {
    usableAccount?: { accountId: string, accountName: string }
    reloginRequired: boolean
  }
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

const PAT_A = 'pt-fixture-recovery-a'
const PAT_B = 'pt-fixture-recovery-b'
const ID_A = qoderAccountId(PAT_A)
const ID_B = qoderAccountId(PAT_B)

interface MockState {
  /** 所有 `/sash/api/v2/me/usage` 请求数（含被拒账号的重试与直连回退）。 */
  usageAttempts: number
  /** 仅备用账号（B）的用量请求数；探测缓存是否命中就看它。 */
  alternativeUsage: number
}

interface MockOptions {
  /** 选中账号 A 是否被上游拒绝（401）。 */
  rejectSelected: boolean
  /** 备用账号 B 的用量查询是否返回 500（“这次没读到”不等于凭据可用）。 */
  alternativeFails?: boolean
}

function installUpstreamMock(options: MockOptions): { state: MockState, restore: () => void } {
  const realFetch = globalThis.fetch
  const state: MockState = { usageAttempts: 0, alternativeUsage: 0 }
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    const headers = (init?.headers ?? {}) as Record<string, string>
    const bodyText = typeof init?.body === 'string' ? init.body : ''
    if (url.includes('/api/v1/jobToken/exchange')) {
      let pat = ''
      try {
        pat = String((JSON.parse(bodyText) as { personal_token?: string }).personal_token ?? '')
      } catch {
        pat = ''
      }
      // 只有本测试的两个假凭据能换到 sash 令牌；其余（含未知值）一律 401。
      const token = pat === PAT_B ? 'st-fixture-b' : pat === PAT_A ? 'st-fixture-a' : ''
      if (token === '') return jsonResponse({}, 401)
      return jsonResponse({ token, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
    }
    if (url.includes('/algo/api/v3/user/jobToken')) {
      return jsonResponse({
        id: 'uid-fixture', name: 'acct-demo', expireTime: Date.now() + 86_400_000,
        securityOauthToken: 'jt-fixture', refreshToken: 'rt-fixture',
      })
    }
    if (url.includes('/sash/api/v2/me/usage')) {
      state.usageAttempts += 1
      if (headers.authorization === 'Bearer st-fixture-b') {
        state.alternativeUsage += 1
        if (options.alternativeFails === true) {
          return jsonResponse({ message: 'upstream unavailable' }, 500)
        }
        return jsonResponse({ userQuota: { total: 888, used: 0 } })
      }
      if (headers.authorization === 'Bearer st-fixture-a' && !options.rejectSelected) {
        return jsonResponse({ userQuota: { total: 777, used: 0 } })
      }
      return jsonResponse({ code: 'TOKEN_EXPIRE', message: 'token is not active' }, 401)
    }
    if (url.includes('/algo/api/v2/model/list')) return jsonResponse(MODEL_LIST)
    if (url.includes('/sash/api/v1/me/campaigns')) return jsonResponse({})
    return jsonResponse({})
  }) as typeof fetch
  return { state, restore: () => { globalThis.fetch = realFetch } }
}

async function mountPlugin(config: Record<string, unknown>): Promise<CapturedRoute[]> {
  const routes: CapturedRoute[] = []
  const ctx = new Context()
  context = ctx
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(MemorySettings)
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

async function seedTwoAccounts(): Promise<void> {
  const store = new QoderAccountStore('cn')
  await store.add(PAT_A, 'acct-a')
  await store.add(PAT_B, 'acct-b')
}

beforeEach(async () => {
  await new QoderAccountStore('cn').clear()
  await new QoderAccountStore('global').clear()
})

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

describe('/usage credential recovery wiring', () => {
  it('fast 不探测；完整文档实测出可用备用账号，第二次请求复用缓存且不改选择', async () => {
    await seedTwoAccounts()
    const mock = installUpstreamMock({ rejectSelected: true })
    try {
      const config = { regions: { cn: { pat: '', accountId: ID_A } } }
      const routes = await mountPlugin(config)
      const usage = routeOf(routes, '/usage')
      // 启动时那次积分读会先失败（401 主路径 + 直连回退），等它写完缓存再发请求。
      await waitFor(() => mock.state.usageAttempts >= 2)
      await delay(100)

      // 1) fast 首屏：即便探测缓存是冷的，也绝不触发备用账号的上游探测。
      const fast = fakeResponse()
      await usage.handler(fakeRequest('GET', `${usage.path}?region=cn&detail=fast`), fast.node)
      expect(fast.status()).toBe(200)
      const fastDoc = JSON.parse(fast.body()) as UsageDocument
      expect(fastDoc.credentialRejected).toBe(true)
      expect(fastDoc.recovery).toBeDefined()
      expect(fastDoc.recovery?.usableAccount).toBeUndefined()
      expect(mock.state.alternativeUsage).toBe(0)

      // 2) 完整文档：只在真正 credentialRejected 时探测，并给出实测可用的备用账号。
      const first = fakeResponse()
      await usage.handler(fakeRequest('GET', `${usage.path}?region=cn`), first.node)
      expect(first.status()).toBe(200)
      const firstDoc = JSON.parse(first.body()) as UsageDocument
      expect(firstDoc.credentialRejected).toBe(true)
      expect(firstDoc.accountId).toBe(ID_A)
      expect(firstDoc.recovery).toEqual({
        usableAccount: { accountId: ID_B, accountName: 'acct-b' },
        reloginRequired: false,
      })
      expect(mock.state.alternativeUsage).toBe(1)
      // 恢复建议只是建议：配置里的选择不变，不自动切号。
      const cnConfig = (config.regions as { cn: { accountId: string } }).cn
      expect(cnConfig.accountId).toBe(ID_A)

      // 3) 第二次完整请求：命中同一区域的探测缓存，不再打备用账号的上游。
      const second = fakeResponse()
      await usage.handler(fakeRequest('GET', `${usage.path}?region=cn`), second.node)
      expect(second.status()).toBe(200)
      const secondDoc = JSON.parse(second.body()) as UsageDocument
      expect(secondDoc.credentialRejected).toBe(true)
      expect(secondDoc.accountId).toBe(ID_A)
      expect(secondDoc.recovery?.usableAccount).toEqual({ accountId: ID_B, accountName: 'acct-b' })
      expect(mock.state.alternativeUsage).toBe(1)
      expect(cnConfig.accountId).toBe(ID_A)
    } finally {
      mock.restore()
    }
  })

  it('凭据正常时不探测备用账号，也不带恢复建议', async () => {
    await seedTwoAccounts()
    const mock = installUpstreamMock({ rejectSelected: false })
    try {
      const config = { regions: { cn: { pat: '', accountId: ID_A } } }
      const routes = await mountPlugin(config)
      const usage = routeOf(routes, '/usage')
      const answer = fakeResponse()
      await usage.handler(fakeRequest('GET', `${usage.path}?region=cn`), answer.node)
      expect(answer.status()).toBe(200)
      const doc = JSON.parse(answer.body()) as UsageDocument
      expect(doc.accountId).toBe(ID_A)
      expect(doc.credits?.total).toBe(777)
      expect(doc.credentialRejected).toBeUndefined()
      expect(doc.recovery).toBeUndefined()
      expect(mock.state.alternativeUsage).toBe(0)
    } finally {
      mock.restore()
    }
  })

  it('备用账号的网络/5xx 无结果不被误判为可用', async () => {
    await seedTwoAccounts()
    const mock = installUpstreamMock({ rejectSelected: true, alternativeFails: true })
    try {
      const config = { regions: { cn: { pat: '', accountId: ID_A } } }
      const routes = await mountPlugin(config)
      const usage = routeOf(routes, '/usage')
      const answer = fakeResponse()
      await usage.handler(fakeRequest('GET', `${usage.path}?region=cn`), answer.node)
      expect(answer.status()).toBe(200)
      const doc = JSON.parse(answer.body()) as UsageDocument
      expect(doc.credentialRejected).toBe(true)
      // 备用账号确实被问过一次，但 500 只说明“这次没读到”，不能推荐给用户。
      expect(mock.state.alternativeUsage).toBe(1)
      expect(doc.recovery).toEqual({ reloginRequired: false })
    } finally {
      mock.restore()
    }
  })
})
