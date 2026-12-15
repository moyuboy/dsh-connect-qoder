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
    expect(error!.textContent).toContain('row.transferError')
    expect(error!.textContent).toContain('host returned 0 of 1 selected accounts')
  })
})
