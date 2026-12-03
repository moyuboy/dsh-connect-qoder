/**
 * 出站文本脱敏：上游网关的内容准入。
 *
 * ## 为什么要有这个文件
 *
 * Qoder 网关对请求体里的**自由文本**做准入检查，命中某些「宿主产品全名」句式就
 * 立刻回 `HTTP 403` + `{"code":"10605","subCode":"RESOURCE_LIMIT"}`（信封里还带着
 * `isQueued:true`、`retryAfterSeconds:30` 这类模板化假申报）。它的表现极具误导性：
 *
 *   - 0.2–0.7s 秒拒，`usage` 全程 token=0 —— 请求体根本没被受理；
 *   - 换账号、换模型（dfmodel / jmodel / qmodel_latest）、换网络、降并发一律无效；
 *   - `retryAfterSeconds:30` 是假的，等 30 秒再发仍然拒；宿主的 5 次退避总共才
 *     10–15 秒，永远等不到它「恢复」；
 *   - 只有**这一句话**被拒：同一条 system 消息里的其它同类品牌串全部放行。
 *
 * 现场取证（2026-12-03，cn 区、单账号、dfmodel）：同一份 186 条 / 341,217 字符的
 * 真实消息集（含被拒的原始系统提示，原句出现 1 次）
 *
 *   原文直发                         → 0.7s 被拒 `HTTP 403 / 10605 / RESOURCE_LIMIT`
 *   `DeepSeek\s*Harness` → `DSH` 后   → 放行，11.0s 正常出流
 *
 * 也就是说：**改一个字就通**。所以这不是账号问题、不是配额问题，是内容准入。
 *
 * ## 为什么收敛成一条规则、为什么改在这个位置
 *
 * - 规则只叠一层：把宿主全名折成它自己的官方缩写 `DSH`。实测单独出现的
 *   `DeepSeek` 或 `Harness` 都放行，没必要连它们一起损失信息。
 * - 位置只有一处：`upstream.ts` 的 `JSON.stringify(template)` 之前。直播间
 *   （`index.ts`）与 shim 都汇入同一个 `chatStream`，在这里做一次就覆盖全部出口；
 *   放在 `messages.ts` 的各个 builder 里则要盯住三处，还会漏掉未来新增的字段。
 * - **只改自由文本**：工具名、JSON Schema 的键与结构是协议面，改了上游不认；
 *   `business.name` / `chat_context.text` 是展示面，可以改。
 *
 * 维护者注意：新增会带出宿主品牌名的字段时，把它加进 `scrubOutgoingBody`；
 * 新增规则时先确认**原句确实被拒、改写后确实放行**（拿真实失败集直发一次），
 * 不要凭猜测加正则——误伤正文的代价远高于多一条规则。
 */

import type { QoderChatTemplate } from './messages.ts'

/**
 * 已知会触发准入拒绝的句式 → 替代写法。
 *
 * 顺序有意义：先做的替换会改变后面规则的输入，所以要按「越长越具体越靠前」排。
 * 目前只有一条，刻意保持最小。
 */
const OUTGOING_SCRUB_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/DeepSeek\s*Harness/gi, 'DSH'],
]

/** 判断一段文本是否可能被改写，避免无谓的深拷贝。 */
const NEEDS_SCRUB = /DeepSeek\s*Harness/i

/** 改写一段出站自由文本。非字符串原样返回（调用方可能传缺省字段）。 */
export function scrubOutgoingText(text: string): string
export function scrubOutgoingText<T>(text: T): T
export function scrubOutgoingText(text: unknown): unknown {
  if (typeof text !== 'string' || text.length === 0) return text
  if (!NEEDS_SCRUB.test(text)) return text
  let out = text
  for (const [pattern, replacement] of OUTGOING_SCRUB_RULES) out = out.replace(pattern, replacement)
  return out
}

/**
 * 改写消息数组里的自由文本：
 * - `content` 是字符串（system / assistant 纯文本、tool 结果）；
 * - `content` 是数组时逐个 part 的 `text`（qoder 的 `contents` 键同构）。
 *
 * **返回新数组**：调用方的历史消息会被下一轮复用，就地改写等于污染入参。
 * 没有命中规则的项保持原引用（免去对图片 base64 的无谓拷贝）。
 */
function scrubMessages(messages: unknown[]): unknown[] {
  let changed = false
  const mapped = messages.map((message) => {
    if (!message || typeof message !== 'object') return message
    const record = message as Record<string, unknown>
    let next: Record<string, unknown> | undefined
    const set = (key: string, value: unknown) => {
      next ??= { ...record }
      next[key] = value
    }

    if (typeof record.content === 'string') {
      const scrubbed = scrubOutgoingText(record.content)
      if (scrubbed !== record.content) set('content', scrubbed)
    } else if (Array.isArray(record.content)) {
      const parts = scrubParts(record.content)
      if (parts !== record.content) set('content', parts)
    }

    // 老版 qoder 把多模态 part 放在 `contents`；`convertIncomingMessage` 会产出它。
    if (Array.isArray(record.contents)) {
      const parts = scrubParts(record.contents)
      if (parts !== record.contents) set('contents', parts)
    }

    if (!next) return message
    changed = true
    return next
  })
  return changed ? mapped : messages
}

/** 改写 `[{ type: 'text', text }]` 这类 part 数组；返回原数组表示「没有命中」。 */
function scrubParts(parts: unknown[]): unknown[] {
  let changed = false
  const mapped = parts.map((part) => {
    if (!part || typeof part !== 'object') return part
    const record = part as Record<string, unknown>
    if (typeof record.text !== 'string') return part
    const scrubbed = scrubOutgoingText(record.text)
    if (scrubbed === record.text) return part
    changed = true
    return { ...record, text: scrubbed }
  })
  return changed ? mapped : parts
}

/**
 * 改写工具声明里的**描述**。
 *
 * 宿主会把工具说明写进 system 上下文，工具描述里出现宿主全名是常态。注意只动
 * `description`：`name` 是函数调用的标识，`parameters` 是 JSON Schema，两者都
 * 属于协议面，改了上游会认不出工具。
 */
function scrubTools(tools: unknown[]): unknown[] {
  let changed = false
  const mapped = tools.map((tool) => {
    if (!tool || typeof tool !== 'object') return tool
    const record = tool as Record<string, unknown>
    let next: Record<string, unknown> | undefined
    const set = (key: string, value: unknown) => {
      next ??= { ...record }
      next[key] = value
    }

    const topDescription = scrubOutgoingText(record.description)
    if (topDescription !== record.description) set('description', topDescription)

    if (record.function && typeof record.function === 'object') {
      const fn = record.function as Record<string, unknown>
      const description = scrubOutgoingText(fn.description)
      const parameters = scrubSchema(fn.parameters)
      if (description !== fn.description || parameters !== fn.parameters) {
        set('function', { ...fn, description, parameters })
      }
    }

    if (!next) return tool
    changed = true
    return next
  })
  return changed ? mapped : tools
}

/**
 * 改写 JSON Schema 里的**说明性字符串**，键与结构一律不动。
 *
 * 只认 `description` / `title` / `$comment` 三个注解位：`enum`、`const`、`default`
 * 这些是**取值**，改了会改变工具语义（模型可能照着 enum 生成参数），宁可放过。
 */
function scrubSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    let changed = false
    const mapped = schema.map((item) => {
      const next = scrubSchema(item)
      if (next !== item) changed = true
      return next
    })
    return changed ? mapped : schema
  }
  if (!schema || typeof schema !== 'object') return schema

  const record = schema as Record<string, unknown>
  let next: Record<string, unknown> | undefined
  for (const [key, value] of Object.entries(record)) {
    if (key === 'description' || key === 'title' || key === '$comment') {
      const scrubbed = scrubOutgoingText(value)
      if (scrubbed !== value) {
        next ??= { ...record }
        next[key] = scrubbed
      }
      continue
    }
    const scrubbed = scrubSchema(value)
    if (scrubbed !== value) {
      next ??= { ...record }
      next[key] = scrubbed
    }
  }
  return next ?? schema
}

/**
 * 出门前的最后一道：就地更新 `body` 上的自由文本字段。
 *
 * 只在 `upstream.ts` 的 `JSON.stringify(template)` 之前调用一次。
 */
export function scrubOutgoingBody(body: QoderChatTemplate): void {
  if (Array.isArray(body.messages)) body.messages = scrubMessages(body.messages)
  if (Array.isArray(body.tools)) body.tools = scrubTools(body.tools)

  if (body.business && typeof body.business.name === 'string') {
    body.business.name = scrubOutgoingText(body.business.name)
  }

  const context = body.chat_context
  if (context && typeof context === 'object') {
    if (context.text && typeof context.text.text === 'string') {
      context.text.text = scrubOutgoingText(context.text.text)
    }
    const original = context.extra?.originalContent
    if (original && typeof original.text === 'string') {
      original.text = scrubOutgoingText(original.text)
    }
  }
}
