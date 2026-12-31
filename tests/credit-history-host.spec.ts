/**
 * 宿主接线回归：轻量 /usage、按需历史路由、标题去重与账本版本缓存失效。
 *
 * 从 `Qoder.apply` 挂真实插件与真实路由，只替换上游 fetch、账号选择与
 * sessionTitle 服务，避免把缓存/标题计数测成内部实现细节。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import * as Qoder from '../src/index.ts'
import { qoderAccountId } from '../src/credentials.ts'
import { writePoolDocument } from '../src/account-pool-store.ts'
import { localDayStartMs } from '../src/credit-ledger.ts'
import {
  validateConversationCreditStoreForWrite,
  type QoderConversationBucketAggregate,
  type QoderConversationCreditStore,
  type QoderConversationCreditSummary,
} from '../src/conversation-credit.ts'
import { QODER_CREDIT_USAGE_PATH, QODER_ROUND_CREDITS_PATH, QODER_USAGE_PATH, type QoderWebUsage } from '../src/status-paths.ts'

interface CapturedRoute {
  path: string
  handler: (req: unknown, res: unknown) => Promise<void> | void
}

interface RequestLike {
  method: string
  url: string
  headers: Record<string, string>
}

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

async function waitFor(cond: () => boolean, timeoutMs = 10_000): Promise<void> {
  const started = Date.now()
  while (!cond()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout')
    await delay(20)
  }
}

function fakeResponse(): { node: Record<string, unknown>, status: () => number, body: () => string } {
  let code = 0
  let payload = ''
  const node: Record<string, unknown> = {
    statusCode: 0,
    setHeader: () => {},
    end(chunk?: unknown) {
      if (chunk !== undefined) payload = String(chunk)
      node.writableEnded = true
    },
    writeHead(code_: number) {
      code = code_
      ;(node as { statusCode: number }).statusCode = code_
    },
    writableEnded: false,
    destroyed: false,
    get headersSent() { return false },
  }
  return { node, status: () => code, body: () => payload }
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const PAT = 'pt-credit-history-fixture'
const ACCOUNT_ID = qoderAccountId(PAT)
const MODEL_LIST = {
  chat: [
    {
      key: 'qfmodel', display_name: 'Qwen3.8-Flash', price_factor: 0,
      is_vl: true, is_reasoning: true, is_free: true,
    },
  ],
}

function aggregateOf(input: {
  dayStartMs: number
  sessionId: string
  eventId: string
  atMs: number
  estimatedCredits: number
  modelKey?: string
}): QoderConversationBucketAggregate {
  const modelKey = input.modelKey ?? 'model-x'
  return {
    dayStartMs: input.dayStartMs,
    sessionId: input.sessionId,
    accountIds: ['acct-a'],
    firstAtMs: input.atMs,
    lastAtMs: input.atMs,
    turns: 1,
    inputTokens: 1000,
    outputTokens: 100,
    cachedTokens: 0,
    estimatedCredits: input.estimatedCredits,
    unmeasuredTurns: 0,
    models: { [modelKey]: 1 },
    eventIds: [input.eventId],
    recentTurns: [{
      key: input.eventId,
      atMs: input.atMs,
      accountId: 'acct-a',
      modelKey,
      inputTokens: 1000,
      outputTokens: 100,
      cachedTokens: 0,
      estimatedCredits: input.estimatedCredits,
      weight: 100,
    }],
  }
}

function seededStore(dateTodayStart: number, dateYesterdayStart: number): QoderConversationCreditStore {
  const raw: QoderConversationCreditStore = {
    version: 2,
    startedAtMs: dateYesterdayStart + 9 * 3_600_000,
    accounts: {},
    buckets: [],
    aggregates: [
      aggregateOf({
        dayStartMs: dateYesterdayStart,
        sessionId: 'sess-alpha',
        eventId: 'evt-y-alpha',
        atMs: dateYesterdayStart + 10 * 3_600_000,
        estimatedCredits: 2,
      }),
      aggregateOf({
        dayStartMs: dateTodayStart,
        sessionId: 'sess-alpha',
        eventId: 'evt-t-alpha',
        atMs: dateTodayStart + 10 * 3_600_000,
        estimatedCredits: 3,
        modelKey: 'model-y',
      }),
      aggregateOf({
        dayStartMs: dateTodayStart,
        sessionId: 'sess-beta',
        eventId: 'evt-t-beta',
        atMs: dateTodayStart + 11 * 3_600_000,
        estimatedCredits: 4,
      }),
      aggregateOf({
        dayStartMs: dateTodayStart,
        sessionId: '__unassigned__',
        eventId: 'evt-t-unassigned',
        atMs: dateTodayStart + 12 * 3_600_000,
        estimatedCredits: 1,
      }),
    ],
    unattributed: [],
  }
  const clean = validateConversationCreditStoreForWrite(raw)
  if (clean === undefined) throw new Error('fixture conversation store is invalid')
  return clean
}

function emptyStore(dateNow: number): QoderConversationCreditStore {
  const raw: QoderConversationCreditStore = {
    version: 2,
    startedAtMs: dateNow - 60_000,
    accounts: {
      [ACCOUNT_ID]: {
        lastBalanceAtMs: dateNow - 60_000,
        lastBalanceTotal: 100,
        lastExpiringSoon: 0,
        lastAttemptAtMs: dateNow - 60_000,
      },
    },
    buckets: [],
    aggregates: [],
    unattributed: [],
  }
  const clean = validateConversationCreditStoreForWrite(raw)
  if (clean === undefined) throw new Error('fixture conversation store is invalid')
  return clean
}

let context: Context | undefined
let realFetch: typeof fetch | undefined

interface HostHarness {
  routes: CapturedRoute[]
  up: (total: number) => void
  usageReads: () => number
  setUsageGate: (gate: Promise<void> | undefined) => void
  setTitle: (sessionId: string, title: string) => void
  titleLookups: () => number
  getUsage: (region?: string, detail?: string) => Promise<QoderWebUsage>
  getHistory: (region?: string) => Promise<Record<string, unknown>>
  callRoute: (path: string, url: string) => Promise<{ status: number, body: unknown }>
}

async function mountHost(seed: QoderConversationCreditStore, initialTotal: number): Promise<HostHarness> {
  await writePoolDocument('cn', { conversationCredit: seed })
  let currentTotal = initialTotal
  let usageReads = 0
  let usageGate: Promise<void> | undefined
  const titles = new Map<string, string>([
    ['sess-alpha', '对话甲'],
    ['sess-beta', '对话乙'],
  ])
  let lookups = 0

  realFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
    const url = String(input)
    if (url.includes('/jobToken') || url.includes('/algo/api/v3/user/jobToken')) {
      return jsonResponse({
        id: 'uid-fixture', name: 'acct-demo', expireTime: Date.now() + 86_400_000,
        securityOauthToken: 'jt-fixture', refreshToken: 'rt-fixture',
      })
    }
    if (url.includes('/sash/api/v2/me/usage')) {
      usageReads += 1
      if (usageGate !== undefined) await usageGate
      return jsonResponse({ userQuota: { total: currentTotal + 10, used: 10, remaining: currentTotal } })
    }
    if (url.includes('/algo/api/v2/model/list')) return jsonResponse(MODEL_LIST)
    if (url.includes('/sash/api/v1/me/campaigns')) return jsonResponse({})
    return jsonResponse({})
  }) as typeof fetch

  const routes: CapturedRoute[] = []
  const ctx = new Context()
  context = ctx
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(MemorySettings)
  ctx.provide('webServer', {
    register: (entry: CapturedRoute) => { routes.push(entry); return () => {} },
  } as never)
  ctx.provide('sessions', {
    get: (sessionId: string) => ({ id: sessionId }),
  } as never)
  ctx.provide('sessionTitle', {
    get: (session: { id: string }) => {
      lookups += 1
      return { title: titles.get(session.id) }
    },
  } as never)
  Qoder.apply(ctx, { regions: { cn: { pat: PAT } } } as unknown as Qoder.Config)
  await waitFor(() => ctx.llm.listProviders().some(provider => provider.id === 'qoder'))
  await waitFor(() => routes.some(route => route.path === QODER_USAGE_PATH))
  // 等挂载期那次 usage 采样落定，避免它混进后面的显式请求。
  await delay(80)

  const call = async (path: string, url: string): Promise<{ status: number, body: unknown }> => {
    const route = routes.find(entry => entry.path === path)
    if (route === undefined) throw new Error(`route not registered: ${path}`)
    const res = fakeResponse()
    await route.handler({ method: 'GET', url, headers: {} } satisfies RequestLike, res.node)
    return { status: res.status(), body: JSON.parse(res.body()) as unknown }
  }

  return {
    routes,
    up: (total: number) => { currentTotal = total },
    usageReads: () => usageReads,
    setUsageGate: (gate: Promise<void> | undefined) => { usageGate = gate },
    setTitle: (sessionId: string, title: string) => { titles.set(sessionId, title) },
    titleLookups: () => lookups,
    getUsage: async (region = 'cn', detail) => {
      const url = `${QODER_USAGE_PATH}?region=${region}${detail === undefined ? '' : `&detail=${detail}`}`
      const answer = await call(QODER_USAGE_PATH, url)
      if (answer.status !== 200) throw new Error(`usage route status ${answer.status}`)
      return answer.body as QoderWebUsage
    },
    getHistory: async (region = 'cn') => {
      const answer = await call(QODER_CREDIT_USAGE_PATH, `${QODER_CREDIT_USAGE_PATH}?region=${region}`)
      if (answer.status !== 200) throw new Error(`credit history route status ${answer.status}`)
      return answer.body as Record<string, unknown>
    },
    callRoute: call,
  }
}

beforeEach(() => {
  context = undefined
  realFetch = undefined
  delete process.env.QODER_PERSONAL_ACCESS_TOKEN
  delete process.env.QODERCN_PERSONAL_ACCESS_TOKEN
})

afterEach(async () => {
  const ctx = context
  context = undefined
  if (realFetch !== undefined) {
    globalThis.fetch = realFetch
    realFetch = undefined
  }
  await ctx?.fiber.dispose()
})

describe('host credit history wiring', () => {
  it('keeps /usage light, serves history on demand and looks up each title once per request', async () => {
    const now = Date.now()
    const todayStart = localDayStartMs(now)
    const yesterdayStart = new Date(new Date(todayStart).getFullYear(), new Date(todayStart).getMonth(), new Date(todayStart).getDate() - 1).getTime()
    const host = await mountHost(seededStore(todayStart, yesterdayStart), 100)

    const full = await host.getUsage('cn')
    const fast = await host.getUsage('cn', 'fast')
    for (const doc of [full, fast]) {
      if (doc.status !== 'signed-in') throw new Error('expected signed-in')
      expect(doc.creditUsage?.ledger).toBeDefined()
      expect(doc.creditUsage?.alerts).toBeDefined()
      expect(doc.creditUsage).not.toHaveProperty('conversation')
      expect(JSON.stringify(doc.creditUsage)).not.toContain('byPeriod')
    }
    expect(host.titleLookups()).toBe(0)

    const history = await host.getHistory('cn') as {
      conversation?: {
        byPeriod: { today: QoderConversationCreditSummary, '7d': QoderConversationCreditSummary, '30d': QoderConversationCreditSummary }
        days: Array<QoderConversationCreditSummary & { dayStartMs: number }>
      }
    }
    expect(history.conversation).toBeDefined()
    const todayRows = history.conversation!.byPeriod.today.rows
    expect(todayRows.map(row => row.sessionId).sort()).toEqual(['__unassigned__', 'sess-alpha', 'sess-beta'])
    expect(todayRows.find(row => row.sessionId === 'sess-alpha')?.title).toBe('对话甲')
    expect(todayRows.find(row => row.sessionId === 'sess-beta')?.title).toBe('对话乙')
    expect(todayRows.find(row => row.sessionId === '__unassigned__')?.title).toBeUndefined()
    expect(history.conversation!.byPeriod['7d'].rows.find(row => row.sessionId === 'sess-alpha')?.title).toBe('对话甲')
    const yesterdayDay = history.conversation!.days.find(day => day.dayStartMs === yesterdayStart)
    expect(yesterdayDay?.rows.find(row => row.sessionId === 'sess-alpha')?.title).toBe('对话甲')
    // sess-alpha 跨周期/跨日只查一次，sess-beta 跨周期只查一次，未分组不查标题服务。
    expect(host.titleLookups()).toBe(2)

    host.setTitle('sess-alpha', '更新后的对话甲')
    const refreshed = await host.getHistory('cn') as typeof history
    expect(refreshed.conversation!.byPeriod.today.rows.find(row => row.sessionId === 'sess-alpha')?.title).toBe('更新后的对话甲')
    expect(refreshed.conversation!.days.find(day => day.dayStartMs === yesterdayStart)?.rows.find(row => row.sessionId === 'sess-alpha')?.title).toBe('更新后的对话甲')
    expect(host.titleLookups()).toBe(4)
  })

  it('invalidates the cached report after a real balance sample changes the conversation ledger', async () => {
    const now = Date.now()
    const host = await mountHost(emptyStore(now), 100)
    const before = await host.getHistory('cn') as {
      conversation: { byPeriod: { today: QoderConversationCreditSummary } }
    }
    expect(before.conversation.byPeriod.today.unattributedSpent).toBe(0)

    host.up(90)
    const usage = await host.getUsage('cn')
    if (usage.status !== 'signed-in') throw new Error('expected signed-in')
    expect(usage.creditUsage).not.toHaveProperty('conversation')

    const after = await host.getHistory('cn') as typeof before
    expect(after.conversation.byPeriod.today.unattributedSpent).toBeCloseTo(10, 6)
    expect(after.conversation.byPeriod.today.totalMeasuredSpent).toBeCloseTo(10, 6)
  })

  it('resolves a pending reply ref through one on-demand balance sample', async () => {
    const now = Date.now()
    const baselineAt = now - 60_000
    // 上一轮测试也会写同一份池文档；给总账一个同样的基线，避免恢复时
    // 用更晚的旧读数覆盖本用例的对话起点（那不是生产路径）。
    await writePoolDocument('cn', {
      creditLedger: {
        version: 1,
        startedAtMs: now - 120_000,
        lastAttemptAtMs: baselineAt,
        lastSuccessAtMs: baselineAt,
        accounts: {
          [ACCOUNT_ID]: {
            baseline: { atMs: baselineAt, total: 100, expiringSoon: 0 },
            lastAttemptAtMs: baselineAt,
            lastSuccessAtMs: baselineAt,
          },
        },
        buckets: [],
      },
    })
    const eventAt = now + 500
    const seed = emptyStore(now)
    seed.startedAtMs = now - 120_000
    seed.buckets = [{
      dayStartMs: localDayStartMs(eventAt),
      events: [{
        id: 'evt-pending-reply',
        ref: 'qcr-reply-1',
        // 挂载期的自动 usage 采样发生在 now 附近；把待结算请求放在它之后，
        // 这样本用例测到的是 /round-credits 自己触发的那一次补读。
        atMs: eventAt,
        sessionId: 'sess-alpha',
        accountId: ACCOUNT_ID,
        modelKey: 'qfmodel',
        inputTokens: 1000,
        outputTokens: 100,
        priceFactor: 1,
      }],
    }]
    const host = await mountHost(seed, 100)
    await delay(Math.max(0, eventAt + 20 - Date.now()))
    host.up(90)
    const answer = await host.callRoute(
      QODER_ROUND_CREDITS_PATH,
      `${QODER_ROUND_CREDITS_PATH}?refs=qcr-reply-1,qcr-unknown`,
    )
    expect(answer.status).toBe(200)
    expect(answer.body).toEqual({
      refs: {
        'qcr-reply-1': { state: 'settled', credits: 10 },
        'qcr-unknown': { state: 'unknown' },
      },
    })
  })

  it('two chats finishing together coalesce the on-demand balance read and keep their refs separate', async () => {
    const now = Date.now()
    const baselineAt = now - 60_000
    await writePoolDocument('cn', {
      creditLedger: {
        version: 1,
        startedAtMs: now - 120_000,
        lastAttemptAtMs: baselineAt,
        lastSuccessAtMs: baselineAt,
        accounts: {
          [ACCOUNT_ID]: {
            baseline: { atMs: baselineAt, total: 100, expiringSoon: 0 },
            lastAttemptAtMs: baselineAt,
            lastSuccessAtMs: baselineAt,
          },
        },
        buckets: [],
      },
    })
    const eventAt = now + 500
    const seed = emptyStore(now)
    seed.startedAtMs = now - 120_000
    seed.buckets = [{
      dayStartMs: localDayStartMs(eventAt),
      events: [
        {
          id: 'evt-chat-a', ref: 'qcr-chat-a', atMs: eventAt, sessionId: 'sess-alpha',
          accountId: ACCOUNT_ID, modelKey: 'qfmodel', inputTokens: 1000, outputTokens: 100, priceFactor: 1,
        },
        {
          id: 'evt-chat-b', ref: 'qcr-chat-b', atMs: eventAt, sessionId: 'sess-beta',
          accountId: ACCOUNT_ID, modelKey: 'qfmodel', inputTokens: 1000, outputTokens: 100, priceFactor: 1,
        },
      ],
    }]
    const host = await mountHost(seed, 100)
    await delay(Math.max(0, eventAt + 20 - Date.now()))
    host.up(90)

    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    host.setUsageGate(gate)
    const readsBefore = host.usageReads()
    const first = host.callRoute(QODER_ROUND_CREDITS_PATH, `${QODER_ROUND_CREDITS_PATH}?refs=qcr-chat-a`)
    const second = host.callRoute(QODER_ROUND_CREDITS_PATH, `${QODER_ROUND_CREDITS_PATH}?refs=qcr-chat-b`)
    await delay(50)
    // 两个页脚都在等同一个待结算账号时，只能发出一笔余额读数。
    expect(host.usageReads()).toBe(readsBefore + 1)
    release()
    const [a, b] = await Promise.all([first, second])
    host.setUsageGate(undefined)

    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    // 同一窗口 10 积分按等权重分给两个会话，各自只看得见自己的引用。
    expect(a.body).toEqual({ refs: { 'qcr-chat-a': { state: 'settled', credits: 5 } } })
    expect(b.body).toEqual({ refs: { 'qcr-chat-b': { state: 'settled', credits: 5 } } })
    expect(host.usageReads()).toBe(readsBefore + 1)
  })
})
