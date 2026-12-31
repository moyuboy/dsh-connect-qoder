/**
 * Qoder 回复页脚：按「本轮（turn）」汇总该轮所有已记录的模型请求。
 *
 * 与 WorkBuddy 的 `WorkBuddyTurnCredits` 同一槽位（assistant-actions）与同一
 * 读取路径：从 useChat 快照里取全部 assistant / assistant-step 节点，按 turn
 * 汇总、按 messageId 建索引；所以工具调用链里的多次模型请求也合并到同一条
 * 回复页脚。
 *
 * 口径差异：Qoder 上游没有逐请求积分，使用的是插件自己的「真实余额差 +
 * token 权重」估算。因此适配器写进 usage 的只有请求引用与 `qoderCredits:
 * null`（真实金额要等下一次余额读数），本组件通过 Host 路由补查并按引用触发
 * 合流余额采样；金额始终标注「估算」，待结算/未计量不冒充免费。
 */

import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { QODER_ROUND_CREDITS_PATH, type QoderRoundCreditView } from '../status-paths.ts'
import type { Translate } from './locales.ts'
import { installPluginStyle } from './style-injector.ts'

/**
 * 回复页脚积分读数。视觉与 WorkBuddy 的 `.dsm-workbuddy-turn-footer-credits`
 * 对齐（同一 12px/等宽数字/次级文字色），但金额是我们自己的余额差估算，
 * 因此文案使用「估算」与待结算/未计量状态，不冒充上游账单。
 */
const QODER_TURN_CREDITS_CSS = `
.dsm-qoder-turn-footer-credits{white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:12px;font-variant-numeric:tabular-nums}
`
installPluginStyle('dsh-connect-qoder/turn-credits.css', QODER_TURN_CREDITS_CSS)

const creditFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 })

function formatCredits(amount: number): string {
  if (amount > 0 && amount < 0.001) return '<0.001'
  return creditFormat.format(amount)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export interface QoderTurnCreditEntry {
  ref?: string
  /** 已内嵌的结算金额；null/缺失表示需要向 Host 查询（待结算或未计量）。 */
  amount: number | null
}

export interface QoderTurnCreditsSummary {
  entries: QoderTurnCreditEntry[]
  interrupted?: true
}

interface AssistantMessage {
  messageId?: unknown
  turn?: unknown
  usage?: unknown
  interrupted?: unknown
}

/** Same tolerant reader as WorkBuddy: old Web hosts expose legacy.nodes. */
function chatNodes(snapshot: unknown): Iterable<unknown> | undefined {
  if (!isRecord(snapshot)) return undefined
  const legacy = snapshot['legacy']
  if (isRecord(legacy) && legacy['nodes'] !== undefined
    && typeof (legacy['nodes'] as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function') {
    return legacy['nodes'] as Iterable<unknown>
  }
  const store = snapshot['nodes']
  if (!isRecord(store)) return undefined
  if (typeof store['values'] === 'function') return (store as unknown as { values(): Iterable<unknown> }).values()
  if (typeof store['get'] === 'function' && Array.isArray(snapshot['order'])) {
    const get = (store['get'] as (key: unknown) => unknown).bind(store)
    return snapshot['order'].flatMap(key => {
      const value = get(key)
      return value === undefined ? [] : [value]
    })
  }
  return undefined
}

function assistantMessage(value: unknown): AssistantMessage | undefined {
  if (!isRecord(value) || typeof value['kind'] !== 'string') return undefined
  if (value['kind'] === 'assistant') return value as AssistantMessage
  if (value['kind'] !== 'assistant-step' || !isRecord(value['data'])) return undefined
  const data = value['data']
  const final = data['finalNode']
  if (!isRecord(final) || data['status'] === 'running') return undefined
  return {
    messageId: final['messageId'],
    turn: data['turn'],
    usage: final['usage'] ?? data['usage'],
    interrupted: data['status'] === 'interrupted' || final['interrupted'] === true,
  }
}

function buildTurnIndex(snapshot: unknown): Map<string, QoderTurnCreditsSummary> | undefined {
  const nodes = chatNodes(snapshot)
  if (nodes === undefined) return undefined
  const turns = new Map<number, { summary: QoderTurnCreditsSummary; seen: Set<string> }>()
  const index = new Map<string, QoderTurnCreditsSummary>()
  for (const value of nodes) {
    const message = assistantMessage(value)
    if (message === undefined || typeof message.turn !== 'number') continue
    let turn = turns.get(message.turn)
    if (turn === undefined) {
      turn = { summary: { entries: [] }, seen: new Set() }
      turns.set(message.turn, turn)
    }
    if (typeof message.messageId === 'string') {
      if (index.has(message.messageId)) continue
      index.set(message.messageId, turn.summary)
    }
    if (message.interrupted === true) turn.summary.interrupted = true
    const usage = isRecord(message.usage) ? message.usage : undefined
    const rawRef = usage?.['qoderCreditRef']
    const ref = typeof rawRef === 'string' && rawRef !== '' ? rawRef : undefined
    const rawAmount = usage?.['qoderCredits']
    if (ref === undefined && rawAmount === undefined) continue
    if (ref !== undefined && turn.seen.has(ref)) continue
    if (ref !== undefined) turn.seen.add(ref)
    let amount: number | null = null
    if (typeof rawAmount === 'number' && Number.isFinite(rawAmount) && rawAmount >= 0) amount = rawAmount
    turn.summary.entries.push({ ...(ref === undefined ? {} : { ref }), amount })
  }
  return index
}

/** 纯读取：测试可直接传快照；与 WorkBuddy 的 turnCreditsForMessage 同口径。 */
export function turnCreditsForMessage(snapshot: unknown, messageId: string): QoderTurnCreditsSummary | undefined {
  const summary = buildTurnIndex(snapshot)?.get(messageId)
  if (summary === undefined || summary.entries.length === 0) return undefined
  return {
    entries: summary.entries.map(entry => ({ ...entry })),
    ...(summary.interrupted === true ? { interrupted: true } : {}),
  }
}

/** 把摘要序列化成稳定字符串，避免 useChat 选择器每次返回新对象导致重渲染循环。 */
export function encodeTurnCredits(summary: QoderTurnCreditsSummary | undefined): string | undefined {
  return summary === undefined ? undefined : JSON.stringify(summary)
}

function decodeTurnCredits(raw: string | undefined): QoderTurnCreditsSummary | undefined {
  if (raw === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !Array.isArray(parsed['entries'])) return undefined
    const entries: QoderTurnCreditEntry[] = []
    for (const value of parsed['entries']) {
      if (!isRecord(value)) continue
      const ref = typeof value['ref'] === 'string' && value['ref'] !== '' ? value['ref'] : undefined
      const amount = typeof value['amount'] === 'number' && Number.isFinite(value['amount']) && value['amount'] >= 0
        ? value['amount']
        : null
      entries.push({ ...(ref === undefined ? {} : { ref }), amount })
    }
    if (entries.length === 0) return undefined
    return {
      entries,
      ...(parsed['interrupted'] === true ? { interrupted: true } : {}),
    }
  } catch {
    return undefined
  }
}

function readRoundCreditStates(raw: unknown, wanted: readonly string[]): Record<string, QoderRoundCreditView> | undefined {
  if (!isRecord(raw) || !isRecord(raw['refs'])) return undefined
  const refs = raw['refs']
  const out: Record<string, QoderRoundCreditView> = {}
  for (const ref of wanted) {
    const entry = refs[ref]
    if (!isRecord(entry)) continue
    const state = entry['state']
    if (state === 'settled') {
      const credits = entry['credits']
      if (typeof credits === 'number' && Number.isFinite(credits) && credits >= 0) {
        out[ref] = { state: 'settled', credits }
      }
    } else if (state === 'pending' || state === 'unmeasured' || state === 'unknown') {
      out[ref] = { state }
    }
  }
  return out
}

export interface QoderTurnCreditsProps {
  messageId?: string
  useChat?: <T>(selector: (snapshot: unknown) => T) => T
  t: Translate
}

/** Older Web hosts can declare the actions slot without providing the Chat reader. */
export function QoderTurnCredits(props: QoderTurnCreditsProps): ReactElement | null {
  if (props.useChat === undefined) return null
  return <TurnCreditReading {...props} useChat={props.useChat} />
}

function TurnCreditReading({ messageId, useChat, t }: QoderTurnCreditsProps & {
  useChat: <T>(selector: (snapshot: unknown) => T) => T
}): ReactElement | null {
  // Hook calls must not depend on messageId changing across renders; the
  // selector itself decides whether this message has a turn to read.
  const raw = useChat((snapshot) => messageId === undefined
    ? undefined
    : encodeTurnCredits(turnCreditsForMessage(snapshot, messageId)))
  const summary = decodeTurnCredits(raw)
  const pendingRefs = summary === undefined
    ? []
    : [...new Set(summary.entries
      .filter(entry => entry.amount === null && entry.ref !== undefined)
      .map(entry => entry.ref as string))]
  const pendingKey = pendingRefs.join(',')
  const [resolved, setResolved] = useState<Record<string, QoderRoundCreditView>>({})

  useEffect(() => {
    if (pendingKey === '') return
    const allRefs = pendingKey.split(',')
    const chunks: string[][] = []
    for (let index = 0; index < allRefs.length; index += 64) chunks.push(allRefs.slice(index, index + 64))
    const controller = new AbortController()
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const retryDelays = [1500, 4000, 10000, 20000, 30000]

    const scheduleRetry = (nextAttempt: number, chunksToRetry: string[][]): void => {
      const index = nextAttempt - 1
      if (cancelled || index < 0 || index >= retryDelays.length) return
      retryTimer = setTimeout(() => { void run(nextAttempt, chunksToRetry) }, retryDelays[index])
    }

    interface ChunkResult {
      chunk: string[]
      states: Record<string, QoderRoundCreditView> | undefined
      retryable: boolean
    }

    const fetchChunk = async (chunk: string[]): Promise<ChunkResult> => {
      const url = `${QODER_ROUND_CREDITS_PATH}?refs=${encodeURIComponent(chunk.join(','))}`
      let response: Response
      try {
        response = await fetch(url, { signal: controller.signal })
      } catch {
        return { chunk, states: undefined, retryable: !cancelled }
      }
      if (cancelled) return { chunk, states: undefined, retryable: false }
      if (!response.ok) {
        // 4xx 或旧 Host 的 503/404 重试不会让它变好；其余 5xx 才值得重试。
        const retryable = response.status >= 500 && response.status !== 503
        return { chunk, states: undefined, retryable }
      }
      let body: unknown
      try {
        body = await response.json()
      } catch {
        return { chunk, states: undefined, retryable: !cancelled }
      }
      if (cancelled) return { chunk, states: undefined, retryable: false }
      return { chunk, states: readRoundCreditStates(body, chunk), retryable: true }
    }

    const run = async (attempt: number, chunksToRun: string[][]): Promise<void> => {
      const results = await Promise.all(chunksToRun.map(fetchChunk))
      if (cancelled) return
      const updates: Record<string, QoderRoundCreditView> = {}
      for (const result of results) {
        if (result.states !== undefined) Object.assign(updates, result.states)
      }
      if (Object.keys(updates).length > 0) {
        setResolved(previous => ({ ...previous, ...updates }))
      }
      const retryChunks = results
        .filter(result => result.retryable
          && result.chunk.some(ref => (result.states?.[ref]?.state ?? 'pending') === 'pending'))
        .map(result => result.chunk)
      if (retryChunks.length > 0) scheduleRetry(attempt + 1, retryChunks)
    }

    void run(0, chunks)
    return () => {
      cancelled = true
      controller.abort()
      if (retryTimer !== undefined) clearTimeout(retryTimer)
    }
  }, [pendingKey])

  if (summary === undefined) return null

  let total = 0
  let settled = 0
  let pending = 0
  let unmeasured = 0
  let unknown = 0
  for (const entry of summary.entries) {
    if (entry.amount !== null) {
      total += entry.amount
      settled += 1
      continue
    }
    const state = entry.ref === undefined ? undefined : resolved[entry.ref]
    if (state?.state === 'settled') {
      total += state.credits
      settled += 1
    } else if (state?.state === 'unmeasured') {
      unmeasured += 1
    } else if (state?.state === 'unknown') {
      unknown += 1
    } else {
      pending += 1
    }
  }
  // 引用记录不可查（例如超过保留上限）时无法诚实还原整轮金额；渲染部分和
  // 会让用户以为那就是本轮全部，所以整条页脚不显示。
  if (unknown > 0) return null

  const restUnmeasured = unmeasured
  let label: string | undefined
  if (settled > 0) {
    const amount = formatCredits(total)
    if (pending > 0 && restUnmeasured > 0) label = t('row.footerCreditsPartialMixed', { amount })
    else if (pending > 0) label = t('row.footerCreditsPartialPending', { amount })
    else if (restUnmeasured > 0) label = t('row.footerCreditsPartialUnmeasured', { amount })
    else label = total === 0 ? t('row.footerCreditsZero') : t('row.footerCredits', { amount })
  } else if (pending > 0) {
    label = restUnmeasured > 0 ? t('row.footerCreditsPendingUnmeasured') : t('row.footerCreditsPending')
  } else if (restUnmeasured > 0) {
    label = t('row.footerCreditsUnmeasured')
  }
  if (label === undefined) return null
  return <span className="dsm-qoder-turn-footer-credits" title={t('row.footerCreditsHint')}>{label}</span>
}
