// @vitest-environment jsdom
/**
 * AccountTransfer 导出面板：只列 vault 账号、只提交选中 id、不回退全量。
 */
import * as React from 'react'
import { act as actFromReact } from 'react'
import { act as actTestUtils } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountTransfer } from '../src/client/AccountTransfer.tsx'

const act: typeof actFromReact = ((React as unknown as { act?: typeof actFromReact }).act
  ?? actTestUtils) as typeof actFromReact
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean | undefined }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const t: any = (key: string, params?: Record<string, unknown>): string => {
  if (params === undefined || params === null) return key
  return [key, ...Object.entries(params).map(([k, v]) => `${k}=${String(v)}`)].join('|')
}

let root: Root | undefined
let container: HTMLDivElement | undefined
const fetchMock = vi.fn()
const downloadClick = vi.fn()

async function mount(accounts: { id: string, accountName: string, source?: string }[]): Promise<HTMLDivElement> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(React.createElement(AccountTransfer as never, {
      t,
      region: 'cn',
      accounts,
      onChanged: async () => {},
    }))
  })
  return container
}

async function openExport(el: HTMLElement): Promise<HTMLElement> {
  const button = el.querySelector<HTMLButtonElement>('.dsm-qoder-bar-actions button')
  expect(button).not.toBeNull()
  await act(async () => { button!.click() })
  const dialog = el.querySelector<HTMLElement>('.dsm-qoder-transfer-dialog')
  expect(dialog).not.toBeNull()
  return dialog!
}

beforeEach(() => {
  fetchMock.mockReset()
  downloadClick.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  const urlStatics = URL as unknown as { createObjectURL?: unknown, revokeObjectURL?: unknown }
  urlStatics.createObjectURL = vi.fn(() => 'blob:test')
  urlStatics.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => { downloadClick() })
})

afterEach(async () => {
  if (root !== undefined) await act(async () => { root!.unmount() })
  container?.remove()
  root = undefined
  container = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('AccountTransfer 导出', () => {
  it('只列 source === vault 的账号，提交只带选中的 accountIds', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ accounts: [{ access_token: 'pt-example', uid: 'a1', domain: 'qoder.com.cn' }] }),
    } as Response)
    const el = await mount([
      { id: 'a1', accountName: 'A1', source: 'vault' },
      { id: 's1', accountName: 'Settings', source: 'settings' },
      { id: 'e1', accountName: 'Env', source: 'env' },
    ])
    const dialog = await openExport(el)
    expect(dialog.textContent).toContain('A1')
    expect(dialog.textContent).not.toContain('Settings')
    expect(dialog.textContent).not.toContain('Env')
    expect(dialog.textContent).toContain('total=1')

    const warning = dialog.querySelector<HTMLElement>('.dsm-qoder-transfer-warning')
    expect(warning).not.toBeNull()
    expect(warning!.getAttribute('role')).toBe('alert')
    expect(warning!.textContent).toBe(t('row.transferExportWarning'))
    const confirmButton = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.dsm-qoder-transfer-dialog-actions button'))[1]!
    expect(confirmButton.getAttribute('aria-describedby')).toBe(warning!.id)

    const checkbox = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => { checkbox.click() })
    const confirm = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.dsm-qoder-transfer-dialog-actions button'))[1]!
    await act(async () => { confirm.click() })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(String(url)).toContain('action=export')
    expect(JSON.parse(String(init.body))).toEqual({ accountIds: ['a1'] })
    expect(downloadClick).toHaveBeenCalledTimes(1)
  })

  it('宿主返回数量不符时报错，不退回下载全量', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ accounts: [] }),
    } as Response)
    const el = await mount([{ id: 'a1', accountName: 'A1', source: 'vault' }])
    const dialog = await openExport(el)
    const checkbox = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => { checkbox.click() })
    const confirm = Array.from(dialog.querySelectorAll<HTMLButtonElement>('.dsm-qoder-transfer-dialog-actions button'))[1]!
    await act(async () => { confirm.click() })

    expect(downloadClick).not.toHaveBeenCalled()
    const error = el.querySelector('.dsm-qoder-bar-error')
    expect(error).not.toBeNull()
    expect(error!.textContent).toContain('row.transferCountMismatch')
    expect(error!.textContent).toContain('returned=0')
    expect(error!.textContent).toContain('selected=1')
  })

  it('导出弹窗：打开聚焦弹窗，Esc 关闭并归还焦点，触发按钮带展开/控制关系', async () => {
    const el = await mount([{ id: 'a1', accountName: 'A1', source: 'vault' }])
    const trigger = el.querySelector<HTMLButtonElement>('.dsm-qoder-bar-actions button')!
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { trigger.click() })
    const dialog = el.querySelector<HTMLElement>('.dsm-qoder-transfer-dialog')!
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('aria-label')).toBe('row.transferExport')
    expect(dialog.getAttribute('tabindex')).toBe('-1')
    expect(dialog.id).toBeTruthy()
    expect(trigger.getAttribute('aria-controls')).toBe(dialog.id)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(dialog)

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(el.querySelector('.dsm-qoder-transfer-dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('AccountTransfer 导入与跨区域', () => {
  it('导入成功后关闭对话框并显示 imported/skipped 反馈', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('action=preview')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            accounts: [{ index: 0, uid: 'u1', nickname: 'A1', email: '', hasToken: true, domain: 'qoder.com.cn' }],
            total: 1,
          }),
        } as Response
      }
      if (url.includes('action=import')) {
        return { ok: true, status: 200, json: async () => ({ imported: 1, skipped: 1 }) } as Response
      }
      throw new Error(`unexpected ${url}`)
    })
    const el = await mount([{ id: 'a1', accountName: 'A1', source: 'vault' }])
    const importButton = Array.from(el.querySelectorAll<HTMLButtonElement>('.dsm-qoder-bar-actions button'))[1]!
    await act(async () => { importButton.click() })
    const dialog = el.querySelector<HTMLElement>('.dsm-qoder-transfer-dialog')!
    expect(dialog).not.toBeNull()
    const input = dialog.querySelector<HTMLInputElement>('input[type="file"]')!
    expect(input.tabIndex).toBe(-1)
    expect(input.getAttribute('aria-hidden')).toBe('true')
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [{ name: 'accounts.json', text: async () => '[]' }],
    })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => { await Promise.resolve() })
    const confirm = dialog.querySelector<HTMLButtonElement>('.dsm-qoder-transfer-dialog-actions button:last-child')!
    expect(confirm.disabled).toBe(false)
    await act(async () => { confirm.click() })
    await act(async () => { await Promise.resolve() })
    // 对话框关闭，反馈留在外层状态行上（不是被 closeDialog 清回 idle）。
    expect(el.querySelector('.dsm-qoder-transfer-dialog')).toBeNull()
    const done = el.querySelector('.dsm-qoder-bar-ok')
    expect(done).not.toBeNull()
    expect(done!.textContent).toContain('row.transferImported')
    expect(done!.textContent).toContain('imported=1')
    expect(done!.textContent).toContain('skipped=1')
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('action=import'))).toBe(true)
  })

  it('预览按当前区域标注并默认取消不匹配的条目，匹配条目仍默认勾选', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        accounts: [
          { index: 0, uid: 'u1', nickname: 'Local', email: '', hasToken: true, domain: 'qoder.com.cn' },
          { index: 1, uid: 'u2', nickname: 'Foreign', email: '', hasToken: true, domain: 'qoder.sh' },
        ],
        total: 2,
      }),
    } as Response)
    const el = await mount([{ id: 'a1', accountName: 'A1', source: 'vault' }])
    const importButton = Array.from(el.querySelectorAll<HTMLButtonElement>('.dsm-qoder-bar-actions button'))[1]!
    await act(async () => { importButton.click() })
    const dialog = el.querySelector<HTMLElement>('.dsm-qoder-transfer-dialog')!
    const input = dialog.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [{ name: 'accounts.json', text: async () => '[]' }],
    })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await act(async () => { await Promise.resolve() })
    const boxes = Array.from(dialog.querySelectorAll<HTMLInputElement>('.dsm-qoder-transfer-list input[type="checkbox"]'))
    expect(boxes).toHaveLength(2)
    expect(boxes[0]!.checked).toBe(true)
    expect(boxes[0]!.disabled).toBe(false)
    expect(boxes[1]!.checked).toBe(false)
    expect(boxes[1]!.disabled).toBe(true)
    expect(dialog.textContent).toContain('row.transferOtherRegion')
  })

  it('切换区域会关闭弹框并清空上一个区域的勾选', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ accounts: [] }) } as Response)
    const el = await mount([{ id: 'a1', accountName: 'A1', source: 'vault' }])
    try {
      const dialog = await openExport(el)
      const box = dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!
      await act(async () => { box.click() })
      expect(box.checked).toBe(true)
      // 模拟卡片换 tab：同一个组件实例只换 region prop。
      await act(async () => {
        root!.render(React.createElement(AccountTransfer as never, {
          t,
          region: 'global',
          accounts: [{ id: 'g1', accountName: 'G1', source: 'vault' }],
          onChanged: async () => {},
        }))
      })
      expect(el.querySelector('.dsm-qoder-transfer-dialog')).toBeNull()
      const reopened = await openExport(el)
      const boxes = Array.from(reopened.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
      expect(boxes).toHaveLength(1)
      expect(boxes[0]!.checked).toBe(false)
    } finally {
      // mounted by `mount`; afterEach unmounts
    }
  })
})
