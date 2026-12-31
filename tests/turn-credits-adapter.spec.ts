import { afterEach, describe, expect, it } from 'vitest'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { createQoderAdapter, QODER_PROVIDER } from '../src/adapter.ts'
import { QoderCatalog, type QoderModelInfo } from '../src/catalog.ts'
import { createQoderShim, type QoderShim, type QoderShimOptions } from '../src/shim.ts'
import type { QoderUpstreamClient } from '../src/upstream.ts'

const MODEL: QoderModelInfo = {
  key: 'qmodel',
  displayName: 'Fixture Model',
  priceFactor: 1,
  contextWindow: 1_048_576,
  maxOutputTokens: 32_768,
  supportsImages: false,
  supportsThinking: false,
  canDisableThinking: false,
  isDefault: true,
  isFree: false,
  isNew: false,
}

interface Delta {
  role: string
  content: string
  reasoningContent: string
  toolCalls: unknown[] | undefined
  inputTokens: number
  outputTokens: number
}

const shims: QoderShim[] = []

function stubUpstream(delayOf: (sessionId: string | undefined) => Promise<void> = async () => {}): QoderUpstreamClient {
  return {
    chatStream: async (_credential: string, _modelKey: string, _messages: unknown[], options: {
      onDelta: (delta: Delta) => void
      sessionId?: string
    }) => {
      await delayOf(options.sessionId)
      options.onDelta({
        role: 'assistant',
        content: 'Fixture reply',
        reasoningContent: '',
        toolCalls: undefined,
        inputTokens: 120,
        outputTokens: 30,
      })
    },
  } as unknown as QoderUpstreamClient
}

function startShim(overrides: Partial<QoderShimOptions> = {}): Promise<QoderShim> {
  const shim = createQoderShim({
    upstream: stubUpstream(),
    credential: () => 'pt-fixture',
    modelKeyOf: name => (name === MODEL.key ? MODEL.key : undefined),
    supportsImagesOf: () => false,
    logger: () => {},
    ...overrides,
  })
  shims.push(shim)
  return shim.ready.then(() => shim)
}

function adapterFor(shim: QoderShim) {
  return createQoderAdapter({
    shim,
    catalog: new QoderCatalog([MODEL]),
    provider: QODER_PROVIDER,
    piAiGeneration: 'modern',
  }).adapter
}

function optionsOf(sessionId?: string, purpose?: string): GenerateOptions {
  return {
    provider: QODER_PROVIDER,
    model: MODEL.key,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'fixture prompt' }] }],
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(purpose === undefined ? {} : { purpose }),
  } as unknown as GenerateOptions
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

afterEach(async () => {
  while (shims.length > 0) await shims.pop()!.close()
})

describe('回复页脚的请求引用', () => {
  it('普通会话请求把唯一引用同时放进 usage 与 shim 报告', async () => {
    const reports: Array<Record<string, unknown>> = []
    const shim = await startShim({
      onConversationRequest: report => { reports.push(report as unknown as Record<string, unknown>) },
    })
    const adapter = adapterFor(shim)
    const call = await adapter.prepareCall(QODER_PROVIDER, MODEL.key)
    const chunks = await collect(call.stream(optionsOf('session-fixture')))
    const usage = chunks.find(chunk => chunk.type === 'usage')
    expect(usage?.type).toBe('usage')
    const ref = (usage?.usage as unknown as Record<string, unknown>)['qoderCreditRef']
    expect(typeof ref).toBe('string')
    expect(String(ref)).toMatch(/^qcr-/)
    expect((usage?.usage as unknown as Record<string, unknown>)['qoderCredits']).toBeNull()
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ ref, sessionId: 'session-fixture' })
  })

  it('辅助用途与无会话请求不写回复引用', async () => {
    const reports: Array<Record<string, unknown>> = []
    const shim = await startShim({
      onConversationRequest: report => { reports.push(report as unknown as Record<string, unknown>) },
    })
    const adapter = adapterFor(shim)
    const auxiliary = await collect(adapter.stream(optionsOf('session-fixture', 'title')))
    const noSession = await collect(adapter.stream(optionsOf()))
    for (const chunks of [auxiliary, noSession]) {
      const usage = chunks.find(chunk => chunk.type === 'usage')
      expect(usage?.type).toBe('usage')
      expect(usage?.usage).not.toHaveProperty('qoderCreditRef')
      expect(usage?.usage).not.toHaveProperty('qoderCredits')
    }
    expect(reports.every(report => !('ref' in report))).toBe(true)
  })

  it('并发请求的引用互不串号', async () => {
    const reports: Array<Record<string, unknown>> = []
    const shim = await startShim({
      upstream: stubUpstream(async (sessionId) => {
        await new Promise(resolve => setTimeout(resolve, sessionId === 'session-a' ? 35 : 5))
      }),
      onConversationRequest: report => { reports.push(report as unknown as Record<string, unknown>) },
    })
    const adapter = adapterFor(shim)
    const [a, b] = await Promise.all([
      collect(adapter.stream(optionsOf('session-a'))),
      collect(adapter.stream(optionsOf('session-b'))),
    ])
    const refOf = (chunks: StreamChunk[]): unknown => {
      const usage = chunks.find(chunk => chunk.type === 'usage')
      return (usage?.usage as unknown as Record<string, unknown> | undefined)?.['qoderCreditRef']
    }
    const refA = refOf(a)
    const refB = refOf(b)
    expect(refA).not.toBe(refB)
    expect(reports.find(report => report['sessionId'] === 'session-a')?.['ref']).toBe(refA)
    expect(reports.find(report => report['sessionId'] === 'session-b')?.['ref']).toBe(refB)
  })
})
