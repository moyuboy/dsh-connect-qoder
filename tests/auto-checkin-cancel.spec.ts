/**
 * 自动签到的批次取消（问题 04）。
 *
 * 缺陷：`syncAutoCheckin` 只撤掉定时器、`runCheckinBatch` 不接 signal 也不在
 * 账号之间重新校验开关/成员资格。于是关闭开关、移出成员、改池配置或卸载插件
 * 时，已经开跑的批次仍会继续读凭据、发领取请求；取消还会被 catch 记成上游失败。
 *
 * 这里全部走真实 `apply()` + 真实路由 + 假 PAT / 假上游：不访问网络，也不碰
 * 任何真实配置或凭据。
 */
import { rm } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import * as Qoder from '../src/index.ts'
import { qoderAccountId } from '../src/credentials.ts'
import { qoderPoolStorePath, readPoolDocument } from '../src/account-pool-store.ts'
import { autoCheckinStorePath, readAutoCheckinState } from '../src/auto-checkin-store.ts'
import { cosyDecode } from '../src/cosy.ts'

class MemorySettings extends Service {
  readonly writable = true
  constructor(ctx: Context) {
    super(ctx, 'settings')
  }
  describe() {
    return []
  }
}

let context: Context | undefined
let liveConfig: Record<string, unknown> = {}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(cond: () => boolean | Promise<boolean>, timeoutMs = 3000, label = '条件'): Promise<void> {
  const started = Date.now()
  for (;;) {
    if (await cond()) return
    if (Date.now() - started > timeoutMs) throw new Error(`waitFor 超时：${label}`)
    await delay(10)
  }
}

async function mountQoder(ctx: Context, config: Record<string, unknown>): Promise<void> {
  liveConfig = config
  Qoder.apply(ctx, config as unknown as Qoder.Config)
  await waitFor(() => ctx.llm.listProviders().some(p => p.id === 'qoder'), 5000, 'provider 注册')
}

function emitVolatile(): void {
  ;(context as unknown as { emit(name: string): void }).emit('loader/volatile-update')
}

function cnPool(): Record<string, unknown> {
  const regions = liveConfig['regions'] as Record<string, Record<string, unknown>>
  return regions['cn']!['pool'] as Record<string, unknown>
}

/** 模拟宿主保存设置：原地改配置并广播 `loader/volatile-update`。 */
function volatileWrite(patch: (pool: Record<string, unknown>) => void): void {
  patch(cnPool())
  emitVolatile()
}

interface CapturedRoute {
  path: string
  handler: (req: unknown, res: unknown) => Promise<void> | void
}

/** Minimal ServerResponse stand-in: records status + body. */
function fakeResponse(): { node: Record<string, unknown>, status: () => number, body: () => unknown } {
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

const PAT_A = 'pt-cancel-a-aaaaaaaaaaaaaaaa'
const PAT_B = 'pt-cancel-b-aaaaaaaaaaaaaaaa'
const ID_A = qoderAccountId(PAT_A)
const ID_B = qoderAccountId(PAT_B)
/**
 * 与 `tests/index.spec.ts` 的自动签到用例共用同一个「上游说过的」关门时刻
 * （已过去，窗口退回日边界），避免窗口键在签到后从 boundary 翻成 upstream
 * 干扰对自动签到摘要的断言。
 */
const END_AT_SECONDS = 1791856740

function regionsConfig(
  members: readonly string[],
  poolPatch: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    cn: {
      pat: PAT_A,
      pool: {
        enabled: true,
        autoCheckin: true,
        memberAccountIds: [...members],
        ...poolPatch,
      },
    },
    global: { pat: '' },
  }
}

async function mount(regions: Record<string, unknown>): Promise<{ pool: CapturedRoute, usage: CapturedRoute }> {
  const routes: CapturedRoute[] = []
  const ctx = new Context()
  context = ctx
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(MemorySettings)
  ctx.provide('webServer', {
    register: (entry: CapturedRoute) => { routes.push(entry); return () => {} },
  } as never)
  await mountQoder(ctx, { regions })
  await waitFor(() => routes.some(r => r.path.includes('/pool')), 5000, '路由注册')
  return {
    pool: routes.find(r => r.path.includes('/pool'))!,
    usage: routes.find(r => r.path.includes('/usage'))!,
  }
}

interface UsagePool {
  autoCheckin?: boolean
  autoCheckinToday?: { done: number, total: number, pending: number, lastError?: string }
  accounts?: Array<{ accountId?: string, checkedInToday?: boolean, checkinRefreshAtMs?: number }>
}

async function readUsagePool(usage: CapturedRoute): Promise<UsagePool | undefined> {
  const res = fakeResponse()
  await usage.handler({ method: 'GET', url: `${usage.path}?region=cn`, headers: {} }, res.node)
  if (res.status() !== 200) throw new Error(`/usage 状态码 ${String(res.status())}`)
  return (JSON.parse(String(res.body())) as { pool?: UsagePool }).pool
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError')
}

function deferred<T>(): { promise: Promise<T>, resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(res => { resolve = res })
  return { promise, resolve }
}

interface UpstreamCall {
  kind: 'token' | 'campaigns' | 'claim' | 'usage' | 'other'
  url: string
  pat?: string
  signal?: AbortSignal
}

interface ClaimInput {
  pat: string | undefined
  signal: AbortSignal | undefined
  callIndex: number
}

interface UpstreamOptions {
  onClaim?: (input: ClaimInput) => Promise<Response> | Response
  claimStatus?: 'CLAIMABLE' | 'CLAIMED'
}

interface FakeUpstream {
  fetch: typeof fetch
  calls: UpstreamCall[]
  claimsFor: (pat: string) => UpstreamCall[]
}

/**
 * 假上游：只认本插件会打的几个端点，所有账号数据都是造的。
 *
 * 领取/活动请求的 `Authorization` 是每个假 PAT 各自的假令牌，据此把请求归回
 * 账号；`signal` 原样从 `fetch(url, init)` 上捕获，所以能断言取消真的传到了
 * `claimDailyCredits` 内部的 fetch。
 */
function createUpstream(options: UpstreamOptions = {}): FakeUpstream {
  const calls: UpstreamCall[] = []
  const tokensByPat = new Map<string, string>()
  const patByToken = new Map<string, string>()
  const claimedPats = new Set<string>()
  let accountSeq = 0

  const tokenFor = (pat: string): string => {
    const existing = tokensByPat.get(pat)
    if (existing !== undefined) return existing
    accountSeq += 1
    const token = `jt-fake-${accountSeq}`
    tokensByPat.set(pat, token)
    patByToken.set(token, pat)
    return token
  }

  const patFromBody = (body: unknown): string | undefined => {
    if (typeof body !== 'string') return undefined
    try {
      const outer = JSON.parse(new TextDecoder().decode(cosyDecode(body))) as { payload?: unknown }
      if (typeof outer.payload !== 'string') return undefined
      const inner = JSON.parse(outer.payload) as { personalToken?: unknown }
      return typeof inner.personalToken === 'string' && inner.personalToken !== ''
        ? inner.personalToken
        : undefined
    } catch {
      return undefined
    }
  }

  const patFromPlainBody = (body: unknown): string | undefined => {
    if (typeof body !== 'string') return undefined
    try {
      const raw = JSON.parse(body) as { personal_token?: unknown }
      return typeof raw.personal_token === 'string' ? raw.personal_token : undefined
    } catch {
      return undefined
    }
  }

  const record = (
    kind: UpstreamCall['kind'],
    url: string,
    pat: string | undefined,
    signal: AbortSignal | undefined,
  ): void => {
    calls.push({
      kind,
      url,
      ...(pat === undefined ? {} : { pat }),
      ...(signal === undefined ? {} : { signal }),
    })
  }

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const requestInput = typeof input === 'string' || input instanceof URL ? undefined : input
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const signal = init?.signal ?? requestInput?.signal ?? undefined
    if (signal?.aborted === true) throw abortError()
    const rawHeaders = (init?.headers ?? requestInput?.headers) as Record<string, unknown> | undefined
    let authorization = ''
    if (rawHeaders !== undefined) {
      for (const [key, value] of Object.entries(rawHeaders)) {
        if (key.toLowerCase() === 'authorization') authorization = String(value)
      }
    }
    const bearer = authorization.toLowerCase().startsWith('bearer ') ? authorization.slice(7) : ''
    const tokenPat = patByToken.get(bearer)

    if (url.includes('/api/v1/jobToken/exchange')) {
      const pat = patFromPlainBody(init?.body ?? requestInput?.body)
      record('token', url, pat, signal)
      if (pat === undefined) return jsonResponse({}, 400)
      return jsonResponse({
        token: tokenFor(pat),
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      })
    }
    if (url.includes('/jobToken')) {
      const pat = patFromBody(init?.body ?? requestInput?.body)
      record('token', url, pat, signal)
      return jsonResponse({
        id: pat === PAT_A ? 'u-1' : 'u-2',
        name: pat === PAT_A ? 'account-a' : 'account-b',
        expireTime: Date.now() + 86_400_000,
        securityOauthToken: pat === undefined ? 'jt-fake-unknown' : tokenFor(pat),
        refreshToken: 'rt-test',
      })
    }
    if (url.includes('/algo/api/v2/model/list')) {
      record('other', url, undefined, signal)
      return jsonResponse({ chat: [] })
    }
    if (url.includes('/sash/api/v2/me/usage')) {
      record('usage', url, tokenPat, signal)
      return jsonResponse({ data: { creditConsume: { total: 888, origin: 888, packages: [] } } })
    }
    if (url.includes('/claim')) {
      record('claim', url, tokenPat, signal)
      const callIndex = calls.filter(call => call.kind === 'claim').length - 1
      const response = options.onClaim !== undefined
        ? await options.onClaim({ pat: tokenPat, signal, callIndex })
        : jsonResponse({ status: 'CLAIMED' })
      try {
        const payload = await response.clone().json() as { status?: unknown }
        if (payload.status === 'CLAIMED' && tokenPat !== undefined) claimedPats.add(tokenPat)
      } catch {
        // 非 JSON 响应不影响测试桩继续工作。
      }
      return response
    }
    if (url.includes('/sash/api/v1/me/campaigns')) {
      record('campaigns', url, tokenPat, signal)
      const claimStatus = tokenPat !== undefined && claimedPats.has(tokenPat)
        ? 'CLAIMED'
        : options.claimStatus ?? 'CLAIMABLE'
      return jsonResponse({
        campaigns: [{
          campaignId: 'fake-campaign',
          campaignKey: 'act-fake',
          actionType: 'CLAIM_BENEFIT',
          claimStatus,
          startAt: END_AT_SECONDS - 86_340,
          endAt: END_AT_SECONDS,
          benefit: { kind: 'CREDITS', amount: 888, validity: { mode: 'RELATIVE_DAYS', days: 30 } },
        }],
      })
    }
    record('other', url, tokenPat, signal)
    return jsonResponse({})
  }) as typeof fetch

  return {
    fetch: fetchImpl,
    calls,
    claimsFor: pat => calls.filter(call => call.kind === 'claim' && call.pat === pat),
  }
}

beforeEach(async () => {
  delete process.env.QODER_PERSONAL_ACCESS_TOKEN
  delete process.env.QODERCN_PERSONAL_ACCESS_TOKEN
  liveConfig = {}
  for (const region of ['cn', 'global'] as const) {
    await rm(autoCheckinStorePath(region), { force: true })
    await rm(qoderPoolStorePath(region), { force: true })
  }
})

afterEach(async () => {
  const ctx = context
  context = undefined
  if (ctx !== undefined) await ctx.fiber.dispose()
  delete process.env.QODER_PERSONAL_ACCESS_TOKEN
  delete process.env.QODERCN_PERSONAL_ACCESS_TOKEN
})

describe('自动签到批次取消（问题 04）', () => {
  it('关闭自动签到会中止在途领取，不记为失败且不再处理后续账号', async () => {
    const started = deferred<AbortSignal | undefined>()
    const upstream = createUpstream({
      onClaim: async ({ pat, signal, callIndex }) => {
        if (pat === PAT_A && callIndex === 0) {
          started.resolve(signal)
          return await new Promise<Response>((_resolve, reject) => {
            if (signal !== undefined) {
              if (signal.aborted) {
                reject(abortError())
                return
              }
              signal.addEventListener('abort', () => reject(abortError()), { once: true })
              return
            }
            // 旧实现没有把 signal 传下来：让它像一次真实上游失败落地，
            // 好让断言同时看到「取消被记成失败」与「继续签下一个号」。
            setTimeout(() => reject(new TypeError('fetch failed')), 80)
          })
        }
        return jsonResponse({ status: 'CLAIMED' })
      },
    })
    process.env.QODERCN_PERSONAL_ACCESS_TOKEN = PAT_B
    const realFetch = globalThis.fetch
    globalThis.fetch = upstream.fetch
    try {
      const { usage } = await mount(regionsConfig([ID_A, ID_B]))
      const signal = await started.promise
      volatileWrite(pool => { pool['autoCheckin'] = false })
      await waitFor(() => signal?.aborted === true, 800, '关闭开关后 signal 中止')
      await delay(650)

      expect(signal).toBeInstanceOf(AbortSignal)
      expect(upstream.claimsFor(PAT_A)).toHaveLength(1)
      expect(upstream.claimsFor(PAT_B)).toHaveLength(0)
      const pool = await readUsagePool(usage)
      const rowA = pool?.accounts?.find(account => account.accountId === ID_A)
      expect(rowA?.checkedInToday).toBeUndefined()
      const state = await readAutoCheckinState('cn')
      expect(state?.lastError).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('取消后立刻重新启用能开新批次，未被旧请求阻挡', async () => {
    const firstStarted = deferred<AbortSignal | undefined>()
    let rejectFirst: ((error: Error) => void) | undefined
    const upstream = createUpstream({
      onClaim: async ({ signal, callIndex }) => {
        if (callIndex === 0) {
          firstStarted.resolve(signal)
          return await new Promise<Response>((_resolve, reject) => {
            // 故意不随 abort 自动结束：旧批次还没收尾也必须立刻释放运行状态，
            // 让重新启用后的新批次能开跑。
            rejectFirst = reject
          })
        }
        return jsonResponse({ status: 'CLAIMED' })
      },
    })
    process.env.QODERCN_PERSONAL_ACCESS_TOKEN = PAT_B
    const realFetch = globalThis.fetch
    globalThis.fetch = upstream.fetch
    try {
      const { usage } = await mount(regionsConfig([ID_A, ID_B]))
      const firstSignal = await firstStarted.promise
      volatileWrite(pool => { pool['autoCheckin'] = false })
      volatileWrite(pool => { pool['autoCheckin'] = true })

      await waitFor(async () => {
        const state = await readAutoCheckinState('cn')
        return state !== undefined
          && state.doneAccountIds.includes(ID_A)
          && state.doneAccountIds.includes(ID_B)
      }, 4000, '重新启用后的新批次完成')

      expect(firstSignal).toBeInstanceOf(AbortSignal)
      expect(firstSignal?.aborted).toBe(true)
      expect(upstream.claimsFor(PAT_A)).toHaveLength(2)
      expect(upstream.claimsFor(PAT_B)).toHaveLength(1)

      rejectFirst?.(abortError())
      await delay(120)
      const summary = (await readUsagePool(usage))?.autoCheckinToday
      expect(summary).toMatchObject({ done: 2, total: 2, pending: 0 })
      expect(summary?.lastError).toBeUndefined()
      expect(upstream.claimsFor(PAT_A)).toHaveLength(2)
      expect(upstream.claimsFor(PAT_B)).toHaveLength(1)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('移出成员会中止等待中的批次，已成功账号保留且不再为旧成员领取', async () => {
    const upstream = createUpstream()
    process.env.QODERCN_PERSONAL_ACCESS_TOKEN = PAT_B
    const realFetch = globalThis.fetch
    globalThis.fetch = upstream.fetch
    try {
      const { usage } = await mount(regionsConfig([ID_A, ID_B]))
      await waitFor(async () => {
        const doc = await readPoolDocument('cn')
        return (doc.credits[ID_A]?.length ?? 0) === 1
      }, 4000, '第一个账号领取落盘')

      volatileWrite(pool => { pool['memberAccountIds'] = [ID_A] })
      await delay(700)

      expect(upstream.claimsFor(PAT_A)).toHaveLength(1)
      expect(upstream.claimsFor(PAT_B)).toHaveLength(0)
      const pool = await readUsagePool(usage)
      expect(pool?.accounts?.find(account => account.accountId === ID_A)?.checkedInToday).toBe(true)
      expect(pool?.autoCheckinToday?.lastError).toBeUndefined()
      await waitFor(async () => {
        const state = await readAutoCheckinState('cn')
        return state !== undefined && state.doneAccountIds.includes(ID_A)
      }, 3000, '已成功账号写入自动签到状态')
      const state = await readAutoCheckinState('cn')
      expect(state?.lastError).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('未收到配置变更回调时，也会在等待后重新校验成员资格并不再请求被移出的账号', async () => {
    const upstream = createUpstream()
    process.env.QODERCN_PERSONAL_ACCESS_TOKEN = PAT_B
    const realFetch = globalThis.fetch
    globalThis.fetch = upstream.fetch
    try {
      await mount(regionsConfig([ID_A, ID_B]))
      await waitFor(async () => {
        const doc = await readPoolDocument('cn')
        return (doc.credits[ID_A]?.length ?? 0) === 1
      }, 4000, '第一个账号领取落盘')

      // 直接改 live config、不广播事件：线程在等待后、发请求前必须自己核对。
      cnPool()['memberAccountIds'] = [ID_A]
      await delay(700)

      expect(upstream.claimsFor(PAT_A)).toHaveLength(1)
      expect(upstream.claimsFor(PAT_B)).toHaveLength(0)
      const state = await readAutoCheckinState('cn')
      expect(state?.doneAccountIds).toContain(ID_A)
      expect(state?.lastError).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('池配置变化（成员与开关都没动）也会中止在途领取', async () => {
    const started = deferred<AbortSignal | undefined>()
    const upstream = createUpstream({
      onClaim: async ({ signal, callIndex }) => {
        if (callIndex === 0) {
          started.resolve(signal)
          return await new Promise<Response>((_resolve, reject) => {
            if (signal !== undefined) {
              if (signal.aborted) {
                reject(abortError())
                return
              }
              signal.addEventListener('abort', () => reject(abortError()), { once: true })
              return
            }
            setTimeout(() => reject(new TypeError('fetch failed')), 80)
          })
        }
        return jsonResponse({ status: 'CLAIMED' })
      },
    })
    process.env.QODERCN_PERSONAL_ACCESS_TOKEN = PAT_B
    const realFetch = globalThis.fetch
    globalThis.fetch = upstream.fetch
    try {
      const { usage } = await mount(regionsConfig([ID_A, ID_B]))
      const signal = await started.promise
      volatileWrite(pool => { pool['probeInputTokens'] = 888 })
      await waitFor(() => signal?.aborted === true, 800, '池配置变化后 signal 中止')
      // 开关没关、成员也没变：取消旧批次后，新配置下应能立刻开新批次签完两人。
      await waitFor(async () => {
        const state = await readAutoCheckinState('cn')
        return state !== undefined
          && state.doneAccountIds.includes(ID_A)
          && state.doneAccountIds.includes(ID_B)
      }, 4000, '新配置下的新批次完成')

      const claimsA = upstream.claimsFor(PAT_A)
      expect(claimsA).toHaveLength(2)
      expect(claimsA[0]?.signal?.aborted).toBe(true)
      expect(claimsA[1]?.signal?.aborted).toBe(false)
      expect(upstream.claimsFor(PAT_B)).toHaveLength(1)
      const pool = await readUsagePool(usage)
      const rowA = pool?.accounts?.find(account => account.accountId === ID_A)
      expect(rowA?.checkedInToday).toBe(true)
      expect(pool?.autoCheckinToday?.lastError).toBeUndefined()
      const state = await readAutoCheckinState('cn')
      expect(state?.lastError).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('手动签到不受影响：后台关闭与成员配置变化不会中止手动批次', async () => {
    const aStarted = deferred<AbortSignal | undefined>()
    let releaseA: (() => void) | undefined
    const gate = new Promise<void>(resolve => { releaseA = resolve })
    const upstream = createUpstream({
      onClaim: async ({ pat, signal, callIndex }) => {
        if (pat === PAT_A && callIndex === 0) {
          aStarted.resolve(signal)
          await gate
          return jsonResponse({ status: 'CLAIMED' })
        }
        return jsonResponse({ status: 'CLAIMED' })
      },
    })
    process.env.QODERCN_PERSONAL_ACCESS_TOKEN = PAT_B
    const realFetch = globalThis.fetch
    globalThis.fetch = upstream.fetch
    try {
      const { pool } = await mount(regionsConfig([ID_A, ID_B], { autoCheckin: false }))
      const res = fakeResponse()
      const manual = pool.handler(
        {
          method: 'POST',
          url: `${pool.path}?region=cn&action=checkin`,
          headers: { origin: 'http://127.0.0.1:19387' },
        },
        res.node,
      )
      const manualSignal = await aStarted.promise
      volatileWrite(pool_ => { pool_['memberAccountIds'] = [ID_A] })
      releaseA?.()
      await manual

      expect(res.status()).toBe(200)
      const answer = JSON.parse(String(res.body())) as {
        rows?: Array<{ accountId: string, status: string }>
      }
      expect(answer.rows?.map(row => row.accountId).sort()).toEqual([ID_A, ID_B].sort())
      expect(answer.rows?.every(row => row.status === 'claimed')).toBe(true)
      expect(manualSignal).toBeUndefined()
      expect(upstream.claimsFor(PAT_A)).toHaveLength(1)
      expect(upstream.claimsFor(PAT_B)).toHaveLength(1)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('插件卸载会中止在途自动签到，不再请求后续账号', async () => {
    const started = deferred<AbortSignal | undefined>()
    const upstream = createUpstream({
      onClaim: async ({ signal, callIndex }) => {
        if (callIndex === 0) {
          started.resolve(signal)
          return await new Promise<Response>((_resolve, reject) => {
            if (signal !== undefined) {
              if (signal.aborted) {
                reject(abortError())
                return
              }
              signal.addEventListener('abort', () => reject(abortError()), { once: true })
              return
            }
            setTimeout(() => reject(new TypeError('fetch failed')), 80)
          })
        }
        return jsonResponse({ status: 'CLAIMED' })
      },
    })
    process.env.QODERCN_PERSONAL_ACCESS_TOKEN = PAT_B
    const realFetch = globalThis.fetch
    globalThis.fetch = upstream.fetch
    try {
      await mount(regionsConfig([ID_A, ID_B]))
      const signal = await started.promise
      const ctx = context!
      context = undefined
      await ctx.fiber.dispose()
      await waitFor(() => signal?.aborted === true, 800, '卸载后 signal 中止')
      await delay(650)

      expect(upstream.claimsFor(PAT_A)).toHaveLength(1)
      expect(upstream.claimsFor(PAT_B)).toHaveLength(0)
      const state = await readAutoCheckinState('cn')
      expect(state?.lastError).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
    }
  })
})
