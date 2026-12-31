// @vitest-environment jsdom
import React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QoderTurnCredits, encodeTurnCredits, turnCreditsForMessage } from '../src/client/TurnCredits.tsx'
import { en, zh } from '../src/client/locales.ts'
import { QODER_ROUND_CREDITS_PATH } from '../src/status-paths.ts'

const t = ((key: string, params?: Record<string, unknown>): string => {
  const raw = (zh as Record<string, string>)[key] ?? key
  return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
}) as never

function translatorFor(dict: Record<string, string>) {
  return ((key: string, params?: Record<string, unknown>): string => {
    const raw = dict[key] ?? key
    return raw.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`))
  }) as never
}

function assistantStep(input: {
  turn: number
  messageId?: string
  status?: string
  usage?: Record<string, unknown>
  interrupted?: boolean
}): Record<string, unknown> {
  return {
    kind: 'assistant-step',
    data: {
      status: input.status ?? 'settled',
      turn: input.turn,
      ...(input.usage === undefined ? {} : { usage: input.usage }),
      finalNode: {
        kind: 'assistant',
        messageId: input.messageId ?? `msg-${input.turn}`,
        usage: input.usage,
        ...(input.interrupted === true ? { interrupted: true } : {}),
      },
    },
  }
}

function snapshotOf(nodes: Array<Record<string, unknown>>) {
  return {
    nodes: new Map(nodes.map((node, index) => [`n${index}`, node])),
    order: nodes.map((_, index) => `n${index}`),
  }
}

function fetchReturning(body: unknown, status = 200) {
  return vi.fn(async (_input?: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }) as unknown as Response)
}

async function settleAsync(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function render(messageId: string, snapshot: unknown, translate = t): Promise<void> {
  const useChat = ((selector: (snap: unknown) => unknown) => selector(snapshot)) as never
  await act(async () => {
    root.render(React.createElement(QoderTurnCredits, {
      messageId,
      useChat,
      t: translate,
    } as never))
  })
}

describe('回复页脚积分摘要', () => {
  it('按 turn 汇总全部 assistant-step（含折叠步骤）、按 messageId 建索引并按请求引用去重', () => {
    const nodes = [
      assistantStep({ turn: 1, messageId: 'm1', usage: { qoderCredits: 1.2, qoderCreditRef: 'qcr-a' } }),
      assistantStep({ turn: 1, messageId: 'm2', usage: { qoderCredits: 0.5, qoderCreditRef: 'qcr-b' } }),
      // 同一引用的重复节点（例如直播/历史双份）只计一次。
      assistantStep({ turn: 1, messageId: 'm3', usage: { qoderCredits: 0.5, qoderCreditRef: 'qcr-b' } }),
      // 其他 turn 不应混入。
      assistantStep({ turn: 2, messageId: 'm4', usage: { qoderCredits: 5, qoderCreditRef: 'qcr-other' } }),
      // 还在运行中的步骤不发布。
      assistantStep({ turn: 3, messageId: 'm5', status: 'running', usage: { qoderCredits: 3, qoderCreditRef: 'qcr-running' } }),
    ]
    const snapshot = snapshotOf(nodes)
    expect(turnCreditsForMessage(snapshot, 'm1')).toEqual({
      entries: [
        { ref: 'qcr-a', amount: 1.2 },
        { ref: 'qcr-b', amount: 0.5 },
      ],
    })
    expect(turnCreditsForMessage(snapshot, 'm2')).toEqual(turnCreditsForMessage(snapshot, 'm1'))
    expect(turnCreditsForMessage(snapshot, 'm4')).toEqual({ entries: [{ ref: 'qcr-other', amount: 5 }] })
    expect(turnCreditsForMessage(snapshot, 'm5')).toBeUndefined()
    expect(turnCreditsForMessage(snapshot, 'missing')).toBeUndefined()
    expect(encodeTurnCredits(turnCreditsForMessage(snapshot, 'missing'))).toBeUndefined()
  })

  it('兼容 legacy.nodes 与告警式的空 JSON 字符串', () => {
    const legacy = {
      legacy: {
        nodes: [
          assistantStep({ turn: 1, messageId: 'legacy-msg', usage: { qoderCreditRef: 'qcr-legacy' } }),
        ],
      },
    }
    expect(turnCreditsForMessage(legacy, 'legacy-msg')).toEqual({
      entries: [{ ref: 'qcr-legacy', amount: null }],
    })
    expect(turnCreditsForMessage({ nodes: [] }, 'x')).toBeUndefined()
  })
})

describe('QoderTurnCredits', () => {
  it('内嵌结算金额直接展示，不发 Host 查询', async () => {
    const fetchMock = fetchReturning({ refs: {} })
    vi.stubGlobal('fetch', fetchMock)
    const snapshot = snapshotOf([
      assistantStep({ turn: 1, messageId: 'm1', usage: { qoderCreditRef: 'qcr-a', qoderCredits: 1.25 } }),
      assistantStep({ turn: 1, messageId: 'm2', usage: { qoderCreditRef: 'qcr-b', qoderCredits: 0.75 } }),
      assistantStep({ turn: 2, messageId: 'm-other', usage: { qoderCreditRef: 'qcr-other', qoderCredits: 9 } }),
    ])
    await render('m1', snapshot)
    expect(container.querySelector('.dsm-qoder-turn-footer-credits')?.textContent)
      .toBe('Qoder · 本轮估算 2 积分')
    expect(container.querySelector('.dsm-qoder-turn-footer-credits')?.getAttribute('title'))
      .toBe(zh['row.footerCreditsHint'])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('待结算引用向 Host 查询，合并本轮多次模型请求的估算额', async () => {
    const fetchMock = fetchReturning({
      refs: {
        'qcr-a': { state: 'settled', credits: 1.2 },
        'qcr-b': { state: 'settled', credits: 0.8 },
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    const snapshot = snapshotOf([
      assistantStep({ turn: 1, messageId: 'm1', usage: { qoderCreditRef: 'qcr-a', qoderCredits: null } }),
      assistantStep({ turn: 1, messageId: 'm2', usage: { qoderCreditRef: 'qcr-b', qoderCredits: null } }),
    ])
    await render('m1', snapshot)
    await settleAsync()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const requested = String(fetchMock.mock.calls[0]?.[0])
    expect(requested.startsWith(`${QODER_ROUND_CREDITS_PATH}?refs=`)).toBe(true)
    expect(decodeURIComponent(requested)).toBe(`${QODER_ROUND_CREDITS_PATH}?refs=qcr-a,qcr-b`)
    expect(container.querySelector('.dsm-qoder-turn-footer-credits')?.textContent)
      .toBe('Qoder · 本轮估算 2 积分')
  })

  it('部分结算与部分待结算时明确标注，部分未计量同理', async () => {
    vi.stubGlobal('fetch', fetchReturning({
      refs: {
        'qcr-a': { state: 'settled', credits: 1 },
        'qcr-b': { state: 'pending' },
      },
    }))
    const snapshot = snapshotOf([
      assistantStep({ turn: 1, messageId: 'm1', usage: { qoderCreditRef: 'qcr-a', qoderCredits: null } }),
      assistantStep({ turn: 1, messageId: 'm2', usage: { qoderCreditRef: 'qcr-b', qoderCredits: null } }),
    ])
    await render('m1', snapshot)
    await settleAsync()
    expect(container.querySelector('.dsm-qoder-turn-footer-credits')?.textContent)
      .toBe('Qoder · 本轮已估算 1 积分（其余待结算）')
  })

  it('Host 首次仍待结算时，有限重试后更新为已结算金额', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn()
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ refs: { 'qcr-a': { state: 'pending' } } }) })
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ refs: { 'qcr-a': { state: 'settled', credits: 2.5 } } }) })
      vi.stubGlobal('fetch', fetchMock)
      const snapshot = snapshotOf([
        assistantStep({ turn: 1, messageId: 'm1', usage: { qoderCreditRef: 'qcr-a', qoderCredits: null } }),
      ])
      await render('m1', snapshot)
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(container.querySelector('.dsm-qoder-turn-footer-credits')?.textContent)
        .toBe('Qoder · 本轮积分待结算')
      await act(async () => {
        vi.advanceTimersByTime(1500)
        await Promise.resolve()
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(container.querySelector('.dsm-qoder-turn-footer-credits')?.textContent)
        .toBe('Qoder · 本轮估算 2.5 积分')
    } finally {
      vi.useRealTimers()
    }
  })

  it('未计量不冒充 0 分，全部未计量时显示未计量文案', async () => {
    vi.stubGlobal('fetch', fetchReturning({
      refs: { 'qcr-a': { state: 'unmeasured' } },
    }))
    const snapshot = snapshotOf([
      assistantStep({ turn: 1, messageId: 'm1', usage: { qoderCreditRef: 'qcr-a', qoderCredits: null } }),
    ])
    await render('m1', snapshot)
    await settleAsync()
    expect(container.querySelector('.dsm-qoder-turn-footer-credits')?.textContent)
      .toBe('Qoder · 本轮积分未计量')
  })

  it('极小额使用 <0.001，零额明确显示为 0 估算', async () => {
    const snapshotZero = snapshotOf([
      assistantStep({ turn: 1, messageId: 'm1', usage: { qoderCreditRef: 'qcr-zero', qoderCredits: 0 } }),
    ])
    await render('m1', snapshotZero)
    expect(container.querySelector('.dsm-qoder-turn-footer-credits')?.textContent)
      .toBe('Qoder · 本轮估算 0 积分')

    const snapshotSmall = snapshotOf([
      assistantStep({ turn: 2, messageId: 'm2', usage: { qoderCreditRef: 'qcr-small', qoderCredits: 0.0004 } }),
    ])
    await render('m2', snapshotSmall)
    expect(container.querySelector('.dsm-qoder-turn-footer-credits')?.textContent)
      .toBe('Qoder · 本轮估算 <0.001 积分')
  })

  it('不含 Qoder 引用的消息不渲染页脚', async () => {
    const fetchMock = fetchReturning({ refs: {} })
    vi.stubGlobal('fetch', fetchMock)
    const snapshot = snapshotOf([
      assistantStep({ turn: 1, messageId: 'm1', usage: { inputTokens: 1, outputTokens: 2 } }),
    ])
    await render('m1', snapshot)
    expect(container.querySelector('.dsm-qoder-turn-footer-credits')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('Host 返回未知引用时不渲染，支持明确定义的英文文案', async () => {
    vi.stubGlobal('fetch', fetchReturning({ refs: { 'qcr-gone': { state: 'unknown' } } }))
    const snapshot = snapshotOf([
      assistantStep({ turn: 1, messageId: 'm1', usage: { qoderCreditRef: 'qcr-gone', qoderCredits: null } }),
      assistantStep({ turn: 2, messageId: 'm2', usage: { qoderCreditRef: 'qcr-zero', qoderCredits: 0 } }),
    ])
    await render('m1', snapshot)
    await settleAsync()
    expect(container.querySelector('.dsm-qoder-turn-footer-credits')).toBeNull()

    await render('m2', snapshot, translatorFor(en))
    expect(container.querySelector('.dsm-qoder-turn-footer-credits')?.textContent)
      .toBe('Qoder · 0 credits estimated this turn')
  })

  it('两个聊天同时展示时各用各的引用查询与结算状态', async () => {
    const fetchMock = fetchReturning({
      refs: {
        'qcr-chat-a': { state: 'settled', credits: 1 },
        'qcr-chat-b': { state: 'settled', credits: 2 },
      },
    })
    vi.stubGlobal('fetch', fetchMock)
    const snapshotA = snapshotOf([
      assistantStep({ turn: 1, messageId: 'msg-a', usage: { qoderCreditRef: 'qcr-chat-a', qoderCredits: null } }),
    ])
    const snapshotB = snapshotOf([
      assistantStep({ turn: 1, messageId: 'msg-b', usage: { qoderCreditRef: 'qcr-chat-b', qoderCredits: null } }),
    ])
    const useChatA = ((selector: (snap: unknown) => unknown) => selector(snapshotA)) as never
    const useChatB = ((selector: (snap: unknown) => unknown) => selector(snapshotB)) as never
    await act(async () => {
      root.render(React.createElement(React.Fragment, null,
        React.createElement(QoderTurnCredits, { messageId: 'msg-a', useChat: useChatA, t } as never),
        React.createElement(QoderTurnCredits, { messageId: 'msg-b', useChat: useChatB, t } as never),
      ))
    })
    await settleAsync()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const labels = Array.from(container.querySelectorAll('.dsm-qoder-turn-footer-credits'))
      .map(node => node.textContent)
    expect(labels).toEqual([
      'Qoder · 本轮估算 1 积分',
      'Qoder · 本轮估算 2 积分',
    ])
  })

  it('同一轮混有已结算与不可查引用时整条不渲染', async () => {
    vi.stubGlobal('fetch', fetchReturning({
      refs: {
        'qcr-a': { state: 'settled', credits: 1 },
        'qcr-gone': { state: 'unknown' },
      },
    }))
    const snapshot = snapshotOf([
      assistantStep({ turn: 1, messageId: 'm-a', usage: { qoderCreditRef: 'qcr-a', qoderCredits: null } }),
      assistantStep({ turn: 1, messageId: 'm-b', usage: { qoderCreditRef: 'qcr-gone', qoderCredits: null } }),
    ])
    await render('m-a', snapshot)
    await settleAsync()
    expect(container.querySelector('.dsm-qoder-turn-footer-credits')).toBeNull()
  })

  it('超过 64 个引用时分批查询并汇总同一轮结果', async () => {
    const fetchMock = vi.fn(async (input?: unknown) => {
      const url = String(input)
      const refs = decodeURIComponent(url.split('refs=')[1] ?? '').split(',')
      return {
        ok: true,
        status: 200,
        json: async () => ({
          refs: Object.fromEntries(refs.map(ref => [ref, { state: 'settled', credits: 1 }])),
        }),
      } as unknown as Response
    })
    vi.stubGlobal('fetch', fetchMock)
    const nodes = Array.from({ length: 65 }, (_, index) => assistantStep({
      turn: 1,
      messageId: `m-${index}`,
      usage: { qoderCreditRef: `qcr-${index}`, qoderCredits: null },
    }))
    await render('m-0', snapshotOf(nodes))
    await settleAsync()
    await settleAsync()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const sizes = fetchMock.mock.calls.map(call => decodeURIComponent(String(call[0]).split('refs=')[1] ?? '').split(',').length)
    expect(sizes).toEqual([64, 1])
    expect(container.querySelector('.dsm-qoder-turn-footer-credits')?.textContent)
      .toBe('Qoder · 本轮估算 65 积分')
  })
})
