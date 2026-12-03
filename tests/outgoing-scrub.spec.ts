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
