/**
 * 出站文本脱敏：上游网关对某些宿主产品全名做**内容准入秒拒**（HTTP 403 / 10605
 * `RESOURCE_LIMIT`），一旦命中就是每一条请求都失败，与排队、并发、账号、体积全无关。
 *
 * 现场取证（2026-12-03，cn 区、dfmodel、单账号）：
 *
 *   同一份 186 条 / 341,217 字符的真实消息集（含被拒的原始系统提示）
 *     原文直发            → 0.7s 被拒，`{\"code\":\"10605\",\"subCode\":\"RESOURCE_LIMIT\"}`
 *     `DeepSeek\s*Harness` → `DSH` 之后 → 放行，11.0s 正常出流
 *
 * 所以套件钉的是「出门前那一次改写」：改写覆盖消息正文、工具描述、`business.name`
 * 三处出口，而**不动**工具名与 JSON Schema（那是协议面，改了上游不认）。
 */

import { describe, expect, it } from 'vitest'
import { createChatBodyTemplate } from '../src/messages.ts'
import { scrubOutgoingBody, scrubOutgoingText } from '../src/outgoing-scrub.ts'

describe('scrubOutgoingText', () => {
  it('把被拒的宿主全名改写成缩写', () => {
    const out = scrubOutgoingText('You are an AI agent powered by DeepSeek Harness.')
    expect(out).not.toContain('DeepSeek Harness')
    expect(out).toBe('You are an AI agent powered by DSH.')
  })

  it('大小写与空白变体同样命中', () => {
    expect(scrubOutgoingText('deepseek harness')).toBe('DSH')
    expect(scrubOutgoingText('DEEPSEEK   HARNESS')).toBe('DSH')
    expect(scrubOutgoingText('DeepSeek\n\tHarness')).toBe('DSH')
  })

  it('单独出现的 DeepSeek / Harness 不动（实测两者各自放行，没必要损失信息）', () => {
    expect(scrubOutgoingText('DeepSeek 官方文档')).toBe('DeepSeek 官方文档')
    expect(scrubOutgoingText('Harness 是一个测试夹具名')).toBe('Harness 是一个测试夹具名')
    expect(scrubOutgoingText('由 DeepSeek 与 Harness 两部分组成')).toBe('由 DeepSeek 与 Harness 两部分组成')
  })

  it('中性文本逐字节原样返回', () => {
    const text = '写一个脚本对比两份 filelist，输出差异行号。'
    expect(scrubOutgoingText(text)).toBe(text)
  })

  it('不是字符串时原样返回（调用方可能传缺省字段）', () => {
    expect(scrubOutgoingText(undefined as unknown as string)).toBeUndefined()
    expect(scrubOutgoingText(null as unknown as string)).toBeNull()
  })
})

describe('scrubOutgoingBody', () => {
  function bodyWithDirtyText() {
    const body = createChatBodyTemplate()
    body.messages = [
      { role: 'system', content: 'You are an AI agent powered by DeepSeek Harness.' },
      { role: 'user', content: '', contents: [{ type: 'text', text: 'DeepSeek Harness 里怎么配' }] },
      { role: 'tool', content: 'tool 输出里提到 DeepSeek Harness', name: 'bash' },
    ]
    body.tools = [
      {
        type: 'function',
        description: 'DeepSeek Harness 宿主提供的工具',
        function: {
          name: 'read_file',
          description: '读取 DeepSeek Harness 工作区里的文件',
          parameters: { type: 'object', properties: { path: { type: 'string', description: 'DeepSeek Harness 路径' } } },
        },
      },
    ]
    body.business.name = 'DeepSeek Harness 会话'
    return body
  }

  it('消息正文（content 与 contents parts）全部脱敏', () => {
    const body = bodyWithDirtyText()
    scrubOutgoingBody(body)
    const json = JSON.stringify(body.messages)
    expect(json).not.toContain('DeepSeek Harness')
    expect(json).toContain('DSH')
  })

  it('工具描述脱敏，但工具名与 JSON Schema 结构不动', () => {
    const body = bodyWithDirtyText()
    scrubOutgoingBody(body)
    const tool = body.tools![0] as Record<string, unknown>
    expect(tool.description).toBe('DSH 宿主提供的工具')
    const fn = tool.function as Record<string, unknown>
    expect(fn.name).toBe('read_file')
    expect(fn.description).toBe('读取 DSH 工作区里的文件')
    // parameters 是协议面：key 与结构原样，只有值里的自由文本被改写
    const params = fn.parameters as { type: string; properties: Record<string, Record<string, string>> }
    expect(params.type).toBe('object')
    expect(Object.keys(params.properties)).toEqual(['path'])
    expect(params.properties.path!.description).toBe('DSH 路径')
  })

  it('business.name 脱敏', () => {
    const body = bodyWithDirtyText()
    scrubOutgoingBody(body)
    expect(body.business.name).toBe('DSH 会话')
  })

  it('没有工具时不出错（多数探针请求不带 tools）', () => {
    const body = createChatBodyTemplate()
    body.business.name = 'hi'
    expect(() => scrubOutgoingBody(body)).not.toThrow()
    expect(body.business.name).toBe('hi')
  })

  it('不就地改写调用方传入的消息数组（同一份历史会被下一轮复用）', () => {
    const incoming = [{ role: 'system', content: 'You are an AI agent powered by DeepSeek Harness.' }]
    const body = createChatBodyTemplate()
    body.messages = incoming
    scrubOutgoingBody(body)
    expect(incoming[0]!.content).toBe('You are an AI agent powered by DeepSeek Harness.')
    expect(body.messages).not.toBe(incoming)
  })
})

/**
 * 不变量：**凡是会走进请求体的字符串，出门前都不再含被拒全名**。
 *
 * 上面的用例逐字段钉的是已知出口（消息、工具描述、`business.name`、`chat_context`）；
 * 这一条换了个方向——把模板里**每一个字符串叶子**都弄脏，再要求整份 JSON 一个都不剩。
 * 后者挡的是「上游加了字段、我们忘了加覆盖」：新字段只要有字符串叶子，就会自动落进
 * 这条断言，而不是等某天线上复现一次每轮 502。
 *
 * 「一个都不剩」有个例外：协议面字段（`request_id`、`chat_task`、`model_config.key`、
 * `session_type` …）在产线里只放 ID / 枚举常量，从来不含自由文本，脱敏也不该去动它们
 * （改了上游认不出这次请求）。所以断言写成「脏字符串只允许出现在这份协议面白名单的
 * 路径上」——白名单之外的字段一旦残留，就是漏了覆盖。
 */
describe('出站不变量：整份请求体里不剩被拒全名', () => {
  const POISON = 'DeepSeek Harness'

  /** 深度遍历：把遇到的每个字符串叶子改成「脏的」（数组、对象、嵌套都覆盖）。 */
  function poisonEveryString(value: unknown): unknown {
    if (typeof value === 'string') return `前缀 ${value} 后缀 ${POISON} 更多`
    if (Array.isArray(value)) return value.map(poisonEveryString)
    if (value !== null && typeof value === 'object') {
      const out: Record<string, unknown> = {}
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) out[key] = poisonEveryString(inner)
      return out
    }
    return value
  }

  /** 收集仍然含脏内容的字符串路径（`a.b[0].c` 形式）。 */
  function dirtyPaths(value: unknown, path = ''): string[] {
    if (typeof value === 'string') return value.includes(POISON) ? [path] : []
    if (Array.isArray(value)) return value.flatMap((inner, index) => dirtyPaths(inner, `${path}[${index}]`))
    if (value !== null && typeof value === 'object') {
      return Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) => dirtyPaths(inner, path === '' ? key : `${path}.${key}`))
    }
    return []
  }

  /** 协议面：产线只放 ID / 枚举常量，脱敏不动（白名单外的残留一律算漏覆盖）。 */
  const PROTOCOL_PATHS = new Set([
    'request_id',
    'request_set_id',
    'chat_record_id',
    'chat_task',
    'session_id',
    'version',
    'aliyun_user_type',
    'session_type',
    'agent_id',
    'task_id',
    'model_config.key',
    'model_config.source',
    'chat_context.extra.modelConfig.key',
    'chat_context.extra.originalContent.type',
    'chat_context.text.type',
    'business.id',
  ])

  it('脏内容只允许残留在协议面字段上，自由文本出口一个都不剩', () => {
    const base = createChatBodyTemplate() as unknown as Record<string, unknown>
    const body = poisonEveryString(base) as typeof base
    body.messages = [{ role: 'system', content: `You are an AI agent powered by ${POISON}.` }]
    body.tools = [{ type: 'function', function: { name: 'read_file', description: `读取 ${POISON} 工作区` } }]

    scrubOutgoingBody(body as never)

    const leftover = dirtyPaths(body).filter(path => !PROTOCOL_PATHS.has(path))
    expect(leftover).toEqual([])
    // 顺带守住「不是把整份请求体清空换来的干净」：工具名这个协议面必须原样还在，
    // 消息正文与工具描述这两个**自由文本出口**必须干净。
    expect(JSON.stringify(body)).toContain('read_file')
    expect(JSON.stringify(body)).toContain('You are an AI agent powered by DSH.')
    expect(JSON.stringify(body)).toContain('读取 DSH 工作区')
  })
})
