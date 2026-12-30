/**
 * The card's account-transfer section: batch export / import of the region's
 * stored credentials, in the file format shared with sibling credential
 * managers for the same upstream.
 *
 * 参考：dingminhua/dsh-connect-workbuddy（MIT，Copyright (c) 2026 LaoDing）
 *   — 该项目的 `AccountTransfer.tsx`：导出弹框（多选账号 → 下载 JSON）与导入
 *     弹框（选文件 → 脱敏预览 → 勾选 → 导入）的步骤划分、`<a download>` Blob
 *     下载（设置页 iframe 无宿主保存对话框）。
 * 改动：按 Qoder 的传输契约（`src/status-paths.ts` 的 `QoderTransferRecord`
 *   snake_case 记录：`access_token` / `uid` / `nickname` / `email` / `domain`）
 *   与 Host 的 transfer 路由（export / preview / import）适配。
 *
 * @module dsh-connect-qoder/client/AccountTransfer
 */

import { createElement as h, useEffect, useId, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import {
  QODER_TRANSFER_PATH,
  knownQoderRegionOfDomain,
  withQoderRouteAction,
  type QoderTransferPreviewEntry,
  type QoderTransferRecord,
} from '../status-paths.ts'
import type { QoderWebRegion } from '../status-paths.ts'
import type { Translate } from './locales.ts'
import { BusyOverlay } from './BusyOverlay.tsx'
import { trapTabKey } from './focus.ts'

/** Props: the region tab, the card's copy, and the accounts the Host knows. */
export interface AccountTransferProps {
  t: Translate
  region: QoderWebRegion
  /**
   * The region's accounts (id + name + source), token-free, from the usage snapshot.
   * 只有 `source === 'vault'` 的账号可导出：settings/env 来源的 PAT 由别处管理，
   * 宿主导出路由只读 vault，列进来会勾中一个必然导不出的号。
   */
  accounts: readonly { id: string, accountName: string, source?: string }[]
  /**
   * Called after an import actually added something, so the CARD can re-read
   * its snapshot.
   */
  onChanged?: () => void | Promise<unknown>
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'exporting' }
  | { kind: 'importing' }
  /** The write landed; the list re-read is still in flight. */
  | { kind: 'refreshing', message: string }
  | { kind: 'done', message: string }
  | { kind: 'error', message: string }

/**
 * A successful preview and everything bound to it: the exact file text, the
 * region it was previewed for, the preview rows and the user's selection.
 * Confirm submits only this snapshot and never re-reads the file input, so a
 * later file pick cannot pair another file's text with these row indexes.
 */
interface ImportSnapshot {
  readonly text: string
  readonly region: QoderWebRegion
  readonly entries: readonly QoderTransferPreviewEntry[]
  readonly selected: ReadonlySet<number>
}

/** Build the default export file name: qoder-accounts-YYYY-MM-DD.json. */
function exportFileName(): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const d = new Date()
  return `qoder-accounts-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`
}

/** Download a JSON array as a local file (no host save dialog inside the iframe). */
function downloadJson(fileName: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

/**
 * The section. Rendered on both account states — a region with no account can
 * still import a file exported elsewhere; export without accounts answers the
 * error line.
 */
export function AccountTransfer({ t, region, accounts, onChanged }: AccountTransferProps): ReactElement {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [dialog, setDialog] = useState<'export' | 'import' | undefined>(undefined)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [importSnapshot, setImportSnapshot] = useState<ImportSnapshot | undefined>(undefined)
  const exportWarningId = useId()
  const exportDialogId = useId()
  const importDialogId = useId()
  const fileInput = useRef<HTMLInputElement | null>(null)
  const mounted = useRef(true)
  const regionRef = useRef(region)
  /** Bumped by every file pick / region swap / dialog reset to discard stale preview responses. */
  const previewToken = useRef(0)
  /** Synchronous lock: a second confirm click can land before `importing` renders. */
  const importInFlight = useRef(false)
  const exportTriggerRef = useRef<HTMLButtonElement | null>(null)
  const importTriggerRef = useRef<HTMLButtonElement | null>(null)
  const exportDialogRef = useRef<HTMLDivElement | null>(null)
  const importDialogRef = useRef<HTMLDivElement | null>(null)
  const restoreFocusRef = useRef<HTMLButtonElement | null>(null)
  const wasDialogOpenRef = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  /**
   * 区域切换即丢弃当前弹框、勾选与预览：这些状态属于上一个区域。卡片复用
   * 同一个 `AccountTransfer` 实例（只换 region），不重置就会把 CN 的勾选
   * 带到 Global 的导出/导入请求里。进行中的请求在回调里按 regionRef 丢弃
   * 结果，并用 previewToken 额外作废在途预览：只比较区域值会把「切到别的
   * 区再切回来」之后的旧响应误认成当前区域的有效响应。
   */
  useEffect(() => {
    regionRef.current = region
    previewToken.current += 1
    setDialog(undefined)
    setSelected(new Set())
    setImportSnapshot(undefined)
    setPhase({ kind: 'idle' })
    restoreFocusRef.current = null
  }, [region])

  const closeDialog = (): void => {
    if (phase.kind === 'exporting' || phase.kind === 'importing' || phase.kind === 'refreshing') return
    previewToken.current += 1
    setDialog(undefined)
    setSelected(new Set())
    setImportSnapshot(undefined)
    setPhase({ kind: 'idle' })
  }

  // Open: move focus into the freshly mounted dialog. Close: return it to the
  // trigger that opened this dialog (not to a stale trigger after a region swap).
  useEffect(() => {
    if (dialog !== undefined) {
      wasDialogOpenRef.current = true
      const target = dialog === 'export' ? exportDialogRef.current : importDialogRef.current
      target?.focus()
      return
    }
    if (wasDialogOpenRef.current) {
      wasDialogOpenRef.current = false
      const restore = restoreFocusRef.current
      restoreFocusRef.current = null
      restore?.focus()
    }
  }, [dialog])

  useEffect(() => {
    if (dialog === undefined) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      closeDialog()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [dialog, phase.kind])

  const transferPost = async (action: 'export' | 'preview' | 'import', body: Record<string, unknown>): Promise<unknown> => {
    const response = await fetch(withQoderRouteAction(QODER_TRANSFER_PATH, region, action), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    })
    const parsed = await response.json().catch(() => ({})) as { error?: string }
    if (!response.ok) {
      throw new Error(parsed.error ?? `HTTP ${String(response.status)}`)
    }
    return parsed
  }

  const vaultAccounts = accounts.filter(account => account.source === 'vault')
  /**
   * 预览条目的区域匹配。新 Host 会在每条预览里带 `domain`；旧 Host 没有该
   * 字段时按“未知”处理（保留勾选兼容旧行为）。已知域名与当前区域不一致的
   * 条目在预览里默认取消并禁用，与宿主导入时的区域门一致，避免“看起来
   * 选中了、实际被静默跳过”。
   */
  const previewEntryMatchesRegion = (entry: QoderTransferPreviewEntry): boolean => {
    const domain = (entry as QoderTransferPreviewEntry & { domain?: unknown }).domain
    if (typeof domain !== 'string') return true
    return knownQoderRegionOfDomain(domain) === region
  }
  /** 只展示与当前区域一致的快照，区域切换 effect 清理前的首帧也不显示上一区预览。 */
  const activeImportSnapshot = importSnapshot !== undefined && importSnapshot.region === region
    ? importSnapshot
    : undefined

  const runExport = async (): Promise<void> => {
    const requestRegion = region
    setPhase({ kind: 'exporting' })
    try {
      const accountIds = [...selected]
      if (accountIds.length === 0) {
        setPhase({ kind: 'error', message: t('row.transferNoSelection') })
        return
      }
      // 只把选中的账号 id 交给宿主筛：此前先把整区凭据拉到浏览器再本地过滤，
      // 且过滤为空时退回全量，会把未选中的明文 PAT 一并交出去。范围绝不允许放大。
      const answer = await transferPost('export', { accountIds }) as { accounts?: QoderTransferRecord[] }
      if (!mounted.current || regionRef.current !== requestRegion) return
      const records = Array.isArray(answer.accounts) ? answer.accounts : []
      if (records.length !== accountIds.length) {
        setPhase({
          kind: 'error',
          message: t('row.transferCountMismatch', {
            returned: String(records.length),
            selected: String(accountIds.length),
          }),
        })
        return
      }
      const fileName = exportFileName()
      downloadJson(fileName, records)
      setPhase({ kind: 'done', message: t('row.transferExported', { count: records.length, fileName }) })
    } catch (error) {
      if (!mounted.current || regionRef.current !== requestRegion) return
      setPhase({ kind: 'error', message: t('row.transferError', { message: String((error as Error)?.message ?? error) }) })
    }
  }

  const runImport = async (): Promise<void> => {
    const requestRegion = region
    // A new file pick immediately drops the previous preview/selection and
    // invalidates any preview still in flight for the old file.
    previewToken.current += 1
    const token = previewToken.current
    setImportSnapshot(undefined)
    const file = fileInput.current?.files?.[0]
    if (file === undefined) {
      setPhase({ kind: 'idle' })
      return
    }
    setPhase({ kind: 'importing' })
    try {
      const text = await file.text()
      if (!mounted.current || regionRef.current !== requestRegion || previewToken.current !== token) return
      const previewAnswer = await transferPost('preview', { text }) as { accounts: readonly QoderTransferPreviewEntry[], total: number }
      if (!mounted.current || regionRef.current !== requestRegion || previewToken.current !== token) return
      const entries = previewAnswer.accounts
      setImportSnapshot({
        text,
        region: requestRegion,
        entries,
        selected: new Set(entries.filter(previewEntryMatchesRegion).map(entry => entry.index)),
      })
      setPhase({ kind: 'idle' })
    } catch (error) {
      if (!mounted.current || regionRef.current !== requestRegion || previewToken.current !== token) return
      setImportSnapshot(undefined)
      setPhase({ kind: 'error', message: t('row.transferError', { message: String((error as Error)?.message ?? error) }) })
    }
  }

  const runImportConfirm = async (): Promise<void> => {
    const snapshot = activeImportSnapshot
    const requestRegion = region
    if (snapshot === undefined || snapshot.region !== requestRegion || importInFlight.current) return
    const indexes = [...snapshot.selected]
    if (indexes.length === 0) return
    // Lock and enter `importing` synchronously, before any await: the disabled
    // button alone only exists after React commits the state update.
    importInFlight.current = true
    previewToken.current += 1
    setPhase({ kind: 'importing' })
    try {
      const answer = await transferPost('import', { text: snapshot.text, indexes }) as { imported: number, skipped: number }
      if (!mounted.current || regionRef.current !== requestRegion) return
      const message = t('row.transferImported', { imported: answer.imported, skipped: answer.skipped })
      setPhase({ kind: 'refreshing', message })
      await onChanged?.()
      if (!mounted.current || regionRef.current !== requestRegion) return
      // 先清掉弹框与快照，再把结果挂在组件外层的状态行上；导入期间新起的
      // 预览也在这里作废，防止它晚到后把旧预览写回已关闭的弹框。
      // 不能先 setPhase(done) 再调 closeDialog()：closeDialog 的旧闭包会把
      // phase 重置回 idle，成功/跳过数量就永远看不见了。
      previewToken.current += 1
      setDialog(undefined)
      setSelected(new Set())
      setImportSnapshot(undefined)
      setPhase({ kind: 'done', message })
    } catch (error) {
      if (!mounted.current || regionRef.current !== requestRegion) return
      setPhase({ kind: 'error', message: t('row.transferError', { message: String((error as Error)?.message ?? error) }) })
    } finally {
      importInFlight.current = false
    }
  }

  const toggleImportEntry = (index: number, checked: boolean): void => {
    setImportSnapshot(current => {
      if (current === undefined || !current.entries.some(entry => entry.index === index)) return current
      const next = new Set(current.selected)
      if (checked) next.add(index)
      else next.delete(index)
      return { ...current, selected: next }
    })
  }

  return (
    // 标题已去掉（workbuddy 94c339f）：「导出」「导入」这两个按钮自己就说清了
    // 这一行做什么，而「导出 / 导入账号」压在上面对着同两个词。名字保留在
    // <section> 的 aria-label 上。
    <section className="dsm-qoder-bar" aria-label={t('row.transferTitle')}>
      <BusyOverlay
        message={phase.kind === 'refreshing' || phase.kind === 'importing' ? t('row.transferImporting') : t('row.transferExporting')}
        hint={t('row.veilHintList')}
        visible={phase.kind === 'importing' || phase.kind === 'refreshing'}
      />
      {/* 状态行只在有结果时出现（workbuddy 同规）：常驻的「导出为 JSON 文件……」
          把这一行撑成三行高，而它讲的是弹窗里的操作，应当在弹窗里说。 */}
      {phase.kind === 'done'
        ? <p className="dsm-qoder-bar-status dsm-qoder-bar-ok">{phase.message}</p>
        : phase.kind === 'error'
          ? <p className="dsm-qoder-bar-status dsm-qoder-bar-error">{phase.message}</p>
          : null}
      {/* 名字落在这个按钮组上：工具区用 display:contents 把两条 bar 塌陷成一行，
          <section> 的名字在部分浏览器里会随之从无障碍树消失。 */}
      <div className="dsm-qoder-bar-actions" role="group" aria-label={t('row.transferTitle')}>
        <button
          ref={exportTriggerRef}
          type="button"
          className="dsm-btn dsm-btn-outline"
          disabled={vaultAccounts.length === 0}
          aria-haspopup="dialog"
          aria-expanded={dialog === 'export'}
          aria-controls={dialog === 'export' ? exportDialogId : undefined}
          onClick={() => { restoreFocusRef.current = exportTriggerRef.current; closeDialog(); setDialog('export'); setPhase({ kind: 'idle' }) }}
        >
          {t('row.transferExport')}
        </button>
        <button
          ref={importTriggerRef}
          type="button"
          className="dsm-btn dsm-btn-outline"
          aria-haspopup="dialog"
          aria-expanded={dialog === 'import'}
          aria-controls={dialog === 'import' ? importDialogId : undefined}
          onClick={() => { restoreFocusRef.current = importTriggerRef.current; closeDialog(); setDialog('import'); setPhase({ kind: 'idle' }) }}
        >
          {t('row.transferImport')}
        </button>
      </div>

      {dialog === 'export' ? (
        <div
          ref={exportDialogRef}
          id={exportDialogId}
          className="dsm-qoder-transfer-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={t('row.transferExport')}
          tabIndex={-1}
          onKeyDown={trapTabKey}
        >
          <p>{t('row.transferExportPick', { total: vaultAccounts.length })}</p>
          <p id={exportWarningId} className="dsm-qoder-transfer-warning" role="alert">
            {t('row.transferExportWarning')}
          </p>
          <ul className="dsm-qoder-transfer-list">
            {vaultAccounts.map(account => (
              <li key={account.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.has(account.id)}
                    onChange={(event) => {
                      const next = new Set(selected)
                      if (event.target.checked) next.add(account.id)
                      else next.delete(account.id)
                      setSelected(next)
                    }}
                  />
                  <span>{account.accountName === '' ? t('row.accountUnnamed') : account.accountName}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="dsm-qoder-transfer-dialog-actions">
            <button type="button" className="dsm-btn dsm-btn-outline" onClick={closeDialog}>{t('row.transferCancel')}</button>
            <button
              type="button"
              className="dsm-btn dsm-btn-primary"
              disabled={selected.size === 0 || phase.kind === 'exporting'}
              aria-describedby={exportWarningId}
              onClick={() => { void runExport() }}
            >
              {phase.kind === 'exporting' ? t('row.transferExporting') : t('row.transferExportConfirm', { count: selected.size })}
            </button>
          </div>
          {phase.kind === 'done' ? <p className="dsm-qoder-bar-ok" role="status">{phase.message}</p> : null}
          {phase.kind === 'error' ? <p className="dsm-qoder-bar-error" role="alert">{phase.message}</p> : null}
        </div>
      ) : null}

      {dialog === 'import' ? (
        <div
          ref={importDialogRef}
          id={importDialogId}
          className="dsm-qoder-transfer-dialog"
          role="dialog"
          aria-modal="true"
          aria-label={t('row.transferImport')}
          tabIndex={-1}
          onKeyDown={trapTabKey}
        >
          <p>{t('row.transferHint')}</p>
          <div className="dsm-qoder-transfer">
            <input
              ref={fileInput}
              className="dsm-qoder-transfer-file"
              type="file"
              tabIndex={-1}
              aria-hidden="true"
              accept=".json,application/json"
              onChange={() => { void runImport() }}
            />
            <button type="button" className="dsm-btn dsm-btn-outline" onClick={() => { fileInput.current?.click() }}>
              {t('row.transferImport')}
            </button>
          </div>

          {phase.kind === 'refreshing' ? <p className="dsm-qoder-bar-status" role="status">{phase.message}</p> : null}
          {activeImportSnapshot !== undefined ? (
            <>
              <p>{t('row.transferPreviewTotal', { total: activeImportSnapshot.entries.length })}</p>
              <ul className="dsm-qoder-transfer-list">
                {activeImportSnapshot.entries.map(entry => (
                  (() => {
                    const otherRegion = !previewEntryMatchesRegion(entry)
                    return (
                      <li key={entry.index}>
                        <label>
                          <input
                            type="checkbox"
                            checked={activeImportSnapshot.selected.has(entry.index)}
                            disabled={otherRegion}
                            onChange={(event) => {
                              toggleImportEntry(entry.index, event.target.checked)
                            }}
                          />
                          <span>
                            {entry.nickname.trim() === '' ? t('row.transferEntryUnknown') : entry.nickname}
                            {entry.hasToken ? '' : ` (${t('row.transferNoToken')})`}
                            {otherRegion ? ` (${t('row.transferOtherRegion')})` : ''}
                          </span>
                        </label>
                      </li>
                    )
                  })()
                ))}
              </ul>
              <div className="dsm-qoder-transfer-dialog-actions">
                <button type="button" className="dsm-btn dsm-btn-outline" onClick={closeDialog}>{t('row.transferCancel')}</button>
                <button
                  type="button"
                  className="dsm-btn dsm-btn-primary"
                  disabled={activeImportSnapshot.selected.size === 0 || phase.kind === 'importing'}
                  onClick={() => { void runImportConfirm() }}
                >
                  {phase.kind === 'importing'
                    ? t('row.transferImporting')
                    : t('row.transferImportConfirm', { count: activeImportSnapshot.selected.size })}
                </button>
              </div>
            </>
          ) : null}
          {phase.kind === 'done' ? <p className="dsm-qoder-bar-ok" role="status">{phase.message}</p> : null}
          {phase.kind === 'error' ? <p className="dsm-qoder-bar-error" role="alert">{phase.message}</p> : null}
        </div>
      ) : null}
    </section>
  )
}
