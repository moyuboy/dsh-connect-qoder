/**
 * P0-3：自动换号必须按**当前请求的模型**判断账号是否被排除，而不是按
 * 「测试用模型」（pool.targetModelId）。
 *
 * 现场路径：真实 /v1/chat/completions → shim 把当前模型 key 传给
 * failoverAccount / isAccountExcluded / onServingFailure → 宿主写回带 modelId 的
 * live-request 探针。本用例覆盖整条接线，不只测 rankPool 纯函数 —— 后者已有
 * tests/account-pool.spec.ts 的 modelId scope 断言。
 *
 * 测试用假 PAT / 假账号名 / 假余额；DSH_HOME 由 vitest setup 隔离到临时目录。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import * as Qoder from '../src/index.ts'
import { QoderAccountStore } from '../src/accounts.ts'
import { qoderAccountId } from '../src/credentials.ts'
import { readPoolDocument, writePoolProbes } from '../src/account-pool-store.ts'
import { QoderUpstreamClient, QoderUpstreamError, type QoderChatDelta } from '../src/upstream.ts'

let context: Context | undefined

class MemorySettings extends Service {
  readonly writable = true
  constructor(ctx: Context) { super(ctx, 'settings') }
  describe() { return [] }
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(cond: () => boolean, timeoutMs = 10_000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      if (cond()) return
    } catch { /* keep waiting */ }
    await delay(20)
  }
  throw new Error('waitFor timeout')
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

const MODEL_LIST = {
  chat: [
    {
      key: 'qfmodel', display_name: 'Qwen3.8-Flash', price_factor: 0,
      is_vl: true, is_reasoning: true, is_free: true,
      thinking_config: { enabled: { efforts: { low: {}, medium: {} } } },
      context_config: { c200k: { token_count: 200_000 } },
    },
    {
      key: 'dfmodel', display_name: 'DeepSeek-Flash', price_factor: 0.5,
      is_vl: true, is_reasoning: true, is_free: false,
      thinking_config: { enabled: { efforts: { low: {}, high: {} } } },
      context_config: { c200k: { token_count: 200_000 } },
    },
  ],
}

function upstreamStub(url: string): Response {
  if (url.includes('/algo/api/v2/model/list')) return jsonResponse(MODEL_LIST)
  if (url.includes('/jobToken')) {
    return jsonResponse({
      id: 'demo-user', name: 'acct-demo', expireTime: Date.now() + 86_400_000,
      securityOauthToken: 'jt-fixture', refreshToken: 'rt-fixture',
    })
  }
  if (url.includes('/sash/api/v2/me/usage')) return jsonResponse({ userQuota: { total: 888, used: 0 } })
  if (url.includes('/sash/api/v1/me/campaigns')) return jsonResponse({})
  return jsonResponse({})
}

beforeEach(async () => {
  await new QoderAccountStore('cn').clear()
  await new QoderAccountStore('global').clear()
})

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
})

describe('P0-3 failover model scope', () => {
  it('uses the current request model (not the pool test target) for exclusion and writes live probes with it', async () => {
    const patA = 'pt-fixture-model-scope-a'
    const patB = 'pt-fixture-model-scope-b'
    const patC = 'pt-fixture-model-scope-c'
    const store = new QoderAccountStore('cn')
    await store.add(patA, 'acct-a')
    await store.add(patB, 'acct-b')
    await store.add(patC, 'acct-c')
    const idA = qoderAccountId(patA)
    const idB = qoderAccountId(patB)
    const idC = qoderAccountId(patC)

    // B is excluded for **dfmodel** (the model this request asks for) but its
    // probe must not be treated as a verdict on qfmodel (the pool test target).
    await writePoolProbes('cn', {
      [idB]: {
        outcome: 'rate-limited',
        atMs: Date.now(),
        retryAtMs: Date.now() + 10 * 60_000,
        source: 'test-batch',
        modelId: 'dfmodel',
      },
    })

    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request): Promise<Response> => {
      return upstreamStub(String(input))
    }) as typeof fetch

    const originalChatStream = QoderUpstreamClient.prototype.chatStream
    const chatCalls: Array<{ credential: string, modelKey: string }> = []
    QoderUpstreamClient.prototype.chatStream = async (
      ...args: Parameters<QoderUpstreamClient['chatStream']>
    ): Promise<void> => {
      const [credential, modelKey, , options] = args
      chatCalls.push({ credential, modelKey })
      if (credential === patA) throw new QoderUpstreamError('rate-limited', '429 upstream', 429)
      const delta: QoderChatDelta = {
        role: 'assistant',
        content: 'Hello',
        reasoningContent: '',
        toolCalls: undefined,
        inputTokens: 5,
        outputTokens: 2,
      }
      options.onDelta(delta)
    }

    try {
      const ctx = new Context()
      context = ctx
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(MemorySettings)
      ctx.provide('webServer', { register: () => () => {} } as never)
      Qoder.apply(ctx, {
        regions: {
          cn: {
            pat: '',
            accountId: idA,
            enabledModelKeys: ['qfmodel', 'dfmodel'],
            pool: {
              enabled: true,
              targetModelId: 'qfmodel',
              memberAccountIds: [idA, idB, idC],
              orderAccountIds: [idB, idC],
            },
          },
        },
      } as unknown as Qoder.Config)
      await waitFor(() => ctx.llm.listProviders().some(p => p.id === 'qoder'))
      // Mount reads the pool document without awaiting it. Let the seeded probe
      // merge before the chat request asks the host for the next candidate.
      await delay(120)

      // Reach the loopback shim through the real adapter config: that is the
      // same endpoint the host's model call uses.
      const internals = ctx.llm as unknown as {
        adapters: Map<string, {
          adapter: {
            config: {
              profiles: () => Map<string, { piProvider: { getModels: () => Array<{ baseUrl: string }> } }>
              resolveApiKey: () => Promise<string>
            }
          }
        }>
      }
      const adapterConfig = internals.adapters.get('qoder')!.adapter.config
      const modelBase = adapterConfig.profiles().get('qoder')!.piProvider.getModels()[0]!.baseUrl
      const secret = await adapterConfig.resolveApiKey()
      const resp = await realFetch(`${modelBase}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify({
          model: 'dfmodel',
          messages: [{ role: 'user', content: 'hi' }],
          stream: true,
        }),
      })
      expect(resp.status).toBe(200)
      await resp.text()

      // A failed → B has a live probe for dfmodel (excluded) → C must take over.
      // Old wiring ranked by pool.targetModelId (qfmodel), treated B's dfmodel
      // probe as "not about qfmodel" and retried B — observed [A, B].
      expect(chatCalls.map(call => call.credential)).toEqual([patA, patC])
      expect(chatCalls.every(call => call.modelKey === 'dfmodel')).toBe(true)

      // onServingFailure → liveRequestProbe must persist the model of this request.
      let document = await readPoolDocument('cn')
      const deadline = Date.now() + 2_000
      while (document.probes[idA]?.modelId === undefined && Date.now() < deadline) {
        await delay(20)
        document = await readPoolDocument('cn')
      }
      expect(document.probes[idA]?.modelId).toBe('dfmodel')
    } finally {
      QoderUpstreamClient.prototype.chatStream = originalChatStream
      globalThis.fetch = realFetch
    }
  })
})
