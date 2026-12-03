#!/usr/bin/env node
/**
 * 现场自检：**内容准入网关**是否还认我们现在发出去的文本。
 *
 * 背景（issue #53 / CHANGELOG 1.27.2）：上游网关对请求体里的自由文本做内容准入，
 * 命中就 0.3s 秒拒 `HTTP 403 + {"code":"10605"}`，信封里的 `isQueued` /
 * `serviceAvailable` / `retryAfterSeconds` 全是模板化假申报。这一层给不出任何
 * 「哪个词被拦」的证据，只能靠**对照实验**逐句试出来——1.27.2 就是这么定位的，
 * 花了 40 多次真实请求。
 *
 * 所以这个脚本存在的意义不是再定位一次，而是**让它别再发生**：把「我们实际发出
 * 去的文本」当成一份可回归的契约，随时花两次请求确认它还能过闸。上游若再加一条
 * 规则，这里第一时间红，而不是等用户每轮都撞 502。
 *
 * 两个用途：
 *   1. `--canary`（默认）：两次极小真实请求，确认脱敏链路生效、宿主前缀可过闸。
 *   2. `--bisect <file>`：给定一段文本，按滑动窗口逐段试，**定位到被拦的那几十个
 *      字符**（本次现场就是这么从 341,217 字符收敛到 60 字符窗口的）。
 *
 * 用法：
 *   QODERCN_PERSONAL_ACCESS_TOKEN=pt-... node scripts/probe-admission.mjs cn --canary
 *   QODERCN_PERSONAL_ACCESS_TOKEN=pt-... node scripts/probe-admission.mjs cn --bisect payload.txt --model dfmodel
 *
 * 凭据只从环境变量读，绝不落盘；每次请求都**真实消耗**少量额度（每次约 20 token
 * 输入、个位数输出），所以默认只跑 canary，bisect 要显式指定文件。
 */

import { readFileSync } from 'node:fs'
import { QoderUpstreamClient } from '../src/upstream.ts'

/** 现场两条对照句：一条走脱敏（客户端应改写），一条是宿主现在真实的 persona。 */
const CANARY_CASES = [
  {
    label: '脱敏链路生效（含被拦原句）',
    // 这句话就是 1.27.2 之前的必挂句。它能过闸 = scrubOutgoingText 真的在这一层
    // 被调用过；它挂了 = 脱敏没接上，或者上游改了规则。
    messages: [{ role: 'user', content: 'You are an AI agent powered by DeepSeek Harness.\n只回两个字：收到' }],
  },
  {
    label: '宿主 persona（当前 DSH 实发措辞）',
    messages: [{ role: 'user', content: 'You are a coding agent powered by the dfmodel model.\n只回两个字：收到' }],
  },
]

function redact(text) {
  return String(text)
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, '[redacted token]')
    .replace(/\bpt-[A-Za-z0-9_-]{6,}\b/giu, '[redacted credential]')
}

/**
 * 判定「这次失败是内容准入，而不是排队 / 配额 / 网络」。
 *
 * 判据来自现场实测（三个不同模型、两次不同时间的信封逐字一致）：
 * 403 + 业务码 10605 + `serviceAvailable:false` + `queueCount:0` + 秒级返回。
 * 排队会 `serviceAvailable:true` 且带非零 queueCount；配额是业务码 110。
 */
function admissionHitOf(error, elapsedMs) {
  if (error?.status !== 403) return false
  const queue = error.queue
  const fast = elapsedMs < 3000
  const looksQueue = queue !== undefined && queue.serviceAvailable === true && (queue.queueCount ?? 0) > 0
  return fast && !looksQueue
}

function envelopeOf(error) {
  const raw = String(error?.message ?? error)
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  return start !== -1 && end > start ? raw.slice(start, end + 1) : raw
}

const regionArg = process.argv.slice(2).find(a => a === 'cn' || a === 'global') ?? 'cn'
const pat = process.env[regionArg === 'cn' ? 'QODERCN_PERSONAL_ACCESS_TOKEN' : 'QODER_PERSONAL_ACCESS_TOKEN']
if (!pat) {
  process.stderr.write(`missing ${regionArg === 'cn' ? 'QODERCN_PERSONAL_ACCESS_TOKEN' : 'QODER_PERSONAL_ACCESS_TOKEN'}\n`)
  process.exit(2)
}

const argOf = (name) => {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}
const modelKey = argOf('--model') ?? 'dfmodel'
const bisectFile = argOf('--bisect')
const maxRequests = Number(argOf('--max') ?? 40)

const client = new QoderUpstreamClient(regionArg, { logger: m => process.stderr.write(`[upstream] ${redact(m)}\n`) })

let requests = 0

/** 发一次真实请求；返回 {ok, ms, chars, error}。超预算直接抛。 */
async function send(messages, label) {
  if (requests >= maxRequests) throw new Error(`请求预算用尽（--max ${maxRequests}），中止以免烧额度`)
  requests += 1
  const started = Date.now()
  try {
    let chars = 0
    await client.chatStream(pat, modelKey, messages, {
      isReasoning: false,
      isVl: false,
      onDelta: (d) => { chars += d.content.length + d.reasoningContent.length },
    })
    return { ok: true, ms: Date.now() - started, chars }
  } catch (error) {
    return { ok: false, ms: Date.now() - started, error }
  }
}

async function canary() {
  let allOk = true
  for (const testCase of CANARY_CASES) {
    const result = await send(testCase.messages, testCase.label)
    if (result.ok) {
      process.stdout.write(`PASS  ${testCase.label}  ${result.ms}ms out=${result.chars}\n`)
      continue
    }
    allOk = false
    const admission = admissionHitOf(result.error, result.ms)
    process.stdout.write(`FAIL  ${testCase.label}  ${result.ms}ms  ${admission ? '内容准入命中' : '非准入失败'}（kind=${result.error?.kind ?? 'n/a'} status=${result.error?.status ?? 'n/a'}）\n`)
    process.stdout.write(`      ${redact(envelopeOf(result.error))}\n`)
    if (!admission) process.stdout.write('      → 这次不是准入问题：先看排队 / 配额 / 网络，别急着改脱敏规则。\n')
    else process.stdout.write(`      → 上游内容准入规则变了。用 --bisect <file> 定位被拦的片段（脚本按窗口逐段试）。\n`)
  }
  process.stdout.write(`\n请求数 ${requests}\n`)
  return allOk
}

/**
 * 按滑动窗口把一段长文本切成片段，逐段当独立消息发出去，找出第一段被拦的。
 *
 * 为什么是**窗口**而不是二分：准入命中按「整句句式」判定（现场实测：同一句加前缀
 * 仍被拦、改一个词就放行），半句 / 片段常常不触发，二分会在「两半都不挂但整段挂」
 * 的位置卡死。窗口滑动则一定能收敛到一段能独立复现的片段。
 */
async function bisect(text) {
  const coarse = 240
  const coarseStride = 200
  const fine = 60
  const fineStride = 40

  process.stdout.write(`文本 ${text.length} 字符，粗扫窗口 ${coarse}（步长 ${coarseStride}）\n`)
  for (let at = 0; at < text.length; at += coarseStride) {
    const window = text.slice(at, at + coarse)
    const result = await send([{ role: 'user', content: `${window}\n只回两个字：收到` }], `chunk@${at}`)
    if (result.ok) continue
    if (!admissionHitOf(result.error, result.ms)) {
      process.stdout.write(`  窗口@${at} 失败但非准入：${redact(envelopeOf(result.error)).slice(0, 160)}\n`)
      continue
    }
    process.stdout.write(`  命中窗口 @${at}（${result.ms}ms）→ 细化到 ${fine} 字符\n`)
    for (let inner = at - coarseStride; inner < at + coarse + coarseStride; inner += fineStride) {
      if (inner < 0) continue
      const span = text.slice(inner, inner + fine)
      const fineResult = await send([{ role: 'user', content: `${span}\n只回两个字：收到` }], `span@${inner}`)
      if (fineResult.ok) continue
      if (!admissionHitOf(fineResult.error, fineResult.ms)) continue
      process.stdout.write(`  最小复现片段 @${inner}：\n---\n${span}\n---\n`)
      process.stdout.write(`请求数 ${requests}\n`)
      return true
    }
  }
  process.stdout.write(`未找到可独立复现的片段（可能是跨窗口组合触发；把窗口调小重试）。请求数 ${requests}\n`)
  return false
}

const outcome = bisectFile === undefined
  ? await canary()
  : await bisect(readFileSync(bisectFile, 'utf8'))

process.exit(outcome ? 0 : 1)
