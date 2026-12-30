import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'

/**
 * 积分两本账（总账 + 对话账本）的启动恢复与写入原子性。
 *
 * 包装真实的 account-pool-store：`readPoolDocument` 可以被闸门挡住，用来模拟
 * 「磁盘读还没完成时，上游余额读数已经返回」；`writePoolDocument` 记录每次
 * 调用的补丁形状，用来证明同一采样只产生一次同时带两本账的写入。
 */
const storeHooks = vi.hoisted(() => ({
  writes: [] as Array<Record<string, unknown>>,
  readGate: undefined as Promise<void> | undefined,
}))

vi.mock('../src/account-pool-store.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/account-pool-store.ts')>()
  return {
    ...actual,
    readPoolDocument: async (region: Parameters<typeof actual.readPoolDocument>[0]) => {
      const gate = storeHooks.readGate
      if (gate !== undefined) await gate
      return actual.readPoolDocument(region)
    },
    writePoolDocument: async (
      region: Parameters<typeof actual.writePoolDocument>[0],
      updates: Parameters<typeof actual.writePoolDocument>[1],
    ) => {
      storeHooks.writes.push(updates as unknown as Record<string, unknown>)
      return actual.writePoolDocument(region, updates)
    },
  }
})

import * as Qoder from '../src/index.ts'
import { qoderAccountId } from '../src/credentials.ts'
import { readPoolDocument, writePoolDocument } from '../src/account-pool-store.ts'
import { localDayStartMs, type QoderCreditLedger } from '../src/credit-ledger.ts'
import type { QoderConversationCreditStore } from '../src/conversation-credit.ts'
import type { QoderPoolProbe } from '../src/account-pool.ts'

class MemorySettings extends Service {
  readonly writable = true
  constructor(ctx: Context) {
    super(ctx, 'settings')
  }
  describe() {
    return []
  }
}

interface CapturedRoute {
  path: string
  handler: (req: unknown, res: unknown) => Promise<void> | void
}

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

function deferred(): { promise: Promise<void>, resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(cond: () => boolean, timeoutMs = 8000): Promise<void> {
  const started = Date.now()
  while (!cond()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout')
    await delay(20)
  }
}

const BASE = new Date(2026, 11, 25, 10, 0, 0).getTime()
const PAT = 'pt-credit-recovery-demo'
const ACCOUNT_ID = qoderAccountId(PAT)

let context: Context | undefined
let realFetch: typeof fetch | undefined
let fetchCalls = 0

function stubUsageFetch(total: number): void {
  realFetch = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
    const url = String(input)
    if (url.includes('/jobToken')) {
      return new Response(JSON.stringify({
        id: 'u1', name: 'Tester', expireTime: Date.now() + 86_400_000,
        securityOauthToken: 'jt-test', refreshToken: 'rt-test',
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/sash/api/v2/me/usage')) {
      fetchCalls += 1
      return new Response(JSON.stringify({
        userQuota: { total: total + 62, used: 62, remaining: total },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return realFetch!(input as Parameters<typeof fetch>[0])
  }) as typeof fetch
}

async function mountPlugin(): Promise<CapturedRoute> {
  const routes: CapturedRoute[] = []
  const ctx = new Context()
  context = ctx
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(MemorySettings)
  ctx.provide('webServer', {
    register: (entry: CapturedRoute) => { routes.push(entry); return () => {} },
  } as never)
  Qoder.apply(ctx, { regions: { cn: { pat: PAT } } } as unknown as Qoder.Config)
  await waitFor(() => routes.some(route => route.path.includes('/usage')))
  return routes.find(route => route.path.includes('/usage'))!
}

async function readUsage(route: CapturedRoute): Promise<Record<string, unknown>> {
  const res = fakeResponse()
  await route.handler({ method: 'GET', url: `${route.path}?region=cn`, headers: {} }, res.node)
  return JSON.parse(String(res.body())) as Record<string, unknown>
}

async function waitQuiescent(quietMs = 200, timeoutMs = 8000): Promise<void> {
  const started = Date.now()
  let lastCalls = -1
  let lastWrites = -1
  let stableSince = Date.now()
  while (Date.now() - started < timeoutMs) {
    await delay(20)
    if (fetchCalls !== lastCalls || storeHooks.writes.length !== lastWrites) {
      lastCalls = fetchCalls
      lastWrites = storeHooks.writes.length
      stableSince = Date.now()
    } else if (Date.now() - stableSince >= quietMs) {
      return
    }
  }
  throw new Error('credit activity did not become quiescent')
}

function ledgerAtBaseline(total: number, atMs: number): QoderCreditLedger {
  return {
    version: 1,
    startedAtMs: atMs,
    lastAttemptAtMs: atMs,
    lastSuccessAtMs: atMs,
    accounts: {
      [ACCOUNT_ID]: {
        baseline: { atMs, total, expiringSoon: 0 },
        lastAttemptAtMs: atMs,
        lastSuccessAtMs: atMs,
      },
    },
    buckets: [{
      dayStartMs: localDayStartMs(atMs),
      accountId: ACCOUNT_ID,
      spent: 0,
      granted: 0,
      expired: 0,
      unknown: 0,
      samples: 1,
    }],
  }
}

function conversationAtBaseline(total: number, atMs: number): QoderConversationCreditStore {
  return {
    version: 2,
    startedAtMs: atMs,
    accounts: {
      [ACCOUNT_ID]: {
        lastBalanceAtMs: atMs,
        lastBalanceTotal: total,
        lastExpiringSoon: 0,
        lastAttemptAtMs: atMs,
      },
    },
    buckets: [],
    aggregates: [],
    unattributed: [],
  }
}

describe('credit ledger recovery and persistence', () => {
  beforeEach(() => {
    context = undefined
    realFetch = undefined
    fetchCalls = 0
    storeHooks.writes.length = 0
    storeHooks.readGate = undefined
    delete process.env.QODER_PERSONAL_ACCESS_TOKEN
    delete process.env.QODERCN_PERSONAL_ACCESS_TOKEN
  })

  afterEach(async () => {
    const ctx = context
    context = undefined
    storeHooks.readGate = undefined
    if (realFetch !== undefined) {
      globalThis.fetch = realFetch
      realFetch = undefined
    }
    await ctx?.fiber.dispose()
  })

  it('writes creditLedger and conversationCredit from one sample in a single atomic document update', async () => {
    const baselineAt = Date.now() - 120_000
    const probes: Record<string, QoderPoolProbe> = {
      [ACCOUNT_ID]: { outcome: 'ok', atMs: baselineAt, source: 'live-request' },
    }
    const credits = { [ACCOUNT_ID]: [{ atMs: baselineAt, validityDays: 30, amount: 5 }] }
    const windows = { [ACCOUNT_ID]: baselineAt + 3_600_000 }
    const creditSnapshot = { atMs: baselineAt, readings: { [ACCOUNT_ID]: { total: 1000, expiringSoon: 0 } } }
    await writePoolDocument('cn', {
      probes,
      credits,
      windows,
      creditSnapshot,
      creditLedger: ledgerAtBaseline(1000, baselineAt),
      conversationCredit: conversationAtBaseline(1000, baselineAt),
    })
    stubUsageFetch(990)
    try {
      const usage = await mountPlugin()
      await waitFor(() => fetchCalls >= 1)
      await waitQuiescent()
      // 从一次干净的单次采样开始计数。
      storeHooks.writes.length = 0
      await readUsage(usage)
      await waitFor(() => storeHooks.writes.some(write => 'creditLedger' in write || 'conversationCredit' in write))
      await waitQuiescent(120)
      const creditWrites = storeHooks.writes.filter(write => 'creditLedger' in write || 'conversationCredit' in write)
      expect(creditWrites.length).toBeGreaterThan(0)
      // 每次积分写都必须同时带上两本账；旧实现是 ledger / conversation 各写一次。
      expect(creditWrites.every(write => 'creditLedger' in write && 'conversationCredit' in write)).toBe(true)
      // 其他写入没有被这次原子替换抹掉。
      const document = await readPoolDocument('cn')
      expect(document.probes[ACCOUNT_ID]?.outcome).toBe('ok')
      expect(document.credits[ACCOUNT_ID]).toEqual(credits[ACCOUNT_ID])
      expect(document.windows[ACCOUNT_ID]).toBe(windows[ACCOUNT_ID])
      expect(document.creditSnapshot).toEqual(creditSnapshot)
      expect(document.creditLedger?.buckets.reduce((sum, bucket) => sum + bucket.spent, 0)).toBe(10)
      expect(document.conversationCredit?.unattributed.reduce((sum, entry) => sum + entry.spent, 0)).toBe(10)
    } finally {
      await waitQuiescent(100).catch(() => {})
    }
  })

  it('replays samples that arrive before the disk read finishes against the persisted ledger baseline', async () => {
    const baselineAt = Date.now() - 60_000
    await writePoolDocument('cn', {
      probes: { [ACCOUNT_ID]: { outcome: 'ok' as const, atMs: baselineAt, source: 'live-request' as const } },
      creditLedger: ledgerAtBaseline(1000, baselineAt),
    })
    const gate = deferred()
    storeHooks.readGate = gate.promise
    stubUsageFetch(990)
    try {
      const usage = await mountPlugin()
      // 磁盘读仍被挡住时，挂载期的 usage 读已经返回 990（相对磁盘基线 1000 少 10）。
      await waitFor(() => fetchCalls >= 1)
      await delay(80)
      storeHooks.readGate = undefined
      gate.resolve()
      await waitFor(() => storeHooks.writes.length > 0)
      await expect.poll(async () => {
        const document = await readPoolDocument('cn')
        return document.creditLedger?.buckets.reduce((sum, bucket) => sum + bucket.spent, 0) ?? -1
      }, { timeout: 4000, interval: 40 }).toBe(10)
      const document = await readPoolDocument('cn')
      expect(document.creditLedger?.accounts[ACCOUNT_ID]?.baseline?.total).toBe(990)
      expect(document.conversationCredit?.unattributed.reduce((sum, entry) => sum + entry.spent, 0)).toBe(10)
      expect(document.conversationCredit?.accounts[ACCOUNT_ID]?.lastBalanceTotal).toBe(990)
    } finally {
      gate.resolve()
    }
  })
})
