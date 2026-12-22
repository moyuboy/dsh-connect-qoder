/**
 * Credit readout for the composer row (`conversation.input.right`, rendered
 * immediately before the model picker).
 *
 * 参考：dingminhua/dsh-connect-workbuddy（MIT，Copyright (c) 2026 LaoDing）
 *   — `ComposerCredits.tsx`：读数形态（`<区域> · <余额>`）、点击弹出锚定面板、
 *     面板内是**账号表格**（点行即切换账号）、刷新按钮放在面板里而不是读数上、
 *     每账号读数**只在面板打开时抓**、可配的自动刷新定时器（`pollMinutes`，默认 5 分钟）、失败保留上次数值。
 * 改动：按 Qoder 适配——provider 路由是 `qoder` / `qoder-global`，读数标注为
 *   「QD CN」/「QD AI」；`QODER_ACCOUNT_CREDITS_PATH` 直接返回 `QoderWebAccountCredit[]`
 *   数组（而非 `{accounts}` 包裹）；账号选择写在 `regions.<region>.accountId`，
 *   变更走共享的 `writeAccountSlot`。
 *
 * Shows the selected region's general credit balance, but ONLY while the
 * session's selected model belongs to this plugin (the gate decides that).
 *
 * @module dsh-connect-qoder/client/ComposerCredits
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredPosition, useDismissOnOutsidePointer } from './popover.ts'
import {
  QODER_ACCOUNT_CREDITS_PATH,
  QODER_POOL_PATH,
  QODER_USAGE_PATH,
  withQoderRegion,
  withQoderRegionAndAction,
  withQoderRouteAction,
} from '../status-paths.ts'
import { writeAccountSlot } from './account-selection.ts'
import type { QoderAccountScope } from './account-selection.ts'
import { exclusionText } from './exclusion-text.ts'
import { hostLanguage } from './promo-badge.ts'
import { accountStateTone, accountStateColor } from './account-state.ts'
import { QODER_COMPOSER_CSS } from './styles.ts'
import { installPluginStyle } from './style-injector.ts'
import { pollMinutesOf } from '../status-paths.ts'
import type { QoderWebAccountCredit, QoderWebRegion, QoderWebUsage } from '../status-paths.ts'
import { DEFAULT_PROBE_INPUT_TOKENS, resolveProbeInputTokens } from '../probe.ts'
import type { QoderSettingsKey, Translate } from './locales.ts'

/** A credit bucket as sent by the Host (newer Hosts may add `counted: false`). */
interface CreditPackage {
  packageName: string
  remain: number
  size: number
  counted?: boolean
}

/** One dedicated credit package in the Host's final DTO shape. */
interface DedicatedCredit {
  id?: string
  title?: { zh?: string, en?: string }
  description?: { zh?: string, en?: string }
  remain?: number
  size?: number
  expiresAtMs?: number
  counted?: boolean
}

/** Account row fields used by this panel; keeps us independent of the Host's DTO timing. */
type CreditRow = Omit<QoderWebAccountCredit, 'credits' | 'creditPackages' | 'dedicated'> & {
  credits?: number
  creditPackages?: readonly CreditPackage[]
  baseExpiresAtMs?: number
  dedicatedPackages?: readonly DedicatedCredit[]
}

/**
 * Inject the readout's styles into the document head, once, on module load.
 *
 * Same idempotent pattern as the card's injection: the classes are attached to
 * DOM this component owns, and `QODER_CARD_CSS` only loads when the settings
 * card does — which is not guaranteed on a host where the card is never rendered.
 *
 * The sheet is **refreshed in place**, not appended only when absent. The Host
 * rebuilds this bundle and re-imports it, which re-runs this code; with an
 * append-only sheet the browser would keep the very first version of the
 * stylesheet for the rest of the session. That is precisely what left this
 * plugin's "Settings" button rendering with the browser's default button
 * chrome while the CSS on disk already carried the intended pill styling.
 */
installPluginStyle('dsh-connect-qoder/composer-credits.css', QODER_COMPOSER_CSS)

/**
 * Automatic refresh period when the settings mirror cannot be read: five
 * minutes, matching a credit balance's actual rate of change —— and the value
 * this readout shipped before the interval became a setting.
 */
export const COMPOSER_CREDITS_REFRESH_INTERVAL_MS = 300_000

/** Localized copy injected by the browser-plugin registration. */
export interface ComposerCreditsInjected {
  t: Translate
}

export interface ComposerCreditsProps extends Partial<ComposerCreditsInjected> {
  /**
   * Provider route of the session's selected model, or undefined while the
   * projection has not landed.
   */
  provider?: string
  /** Which region's credits to read when the provider is this plugin's. */
  region?: QoderWebRegion
  /**
   * Settings scope from the configForms mirror. Present whenever a row click
   * should switch accounts; without it the table still renders but the rows are
   * inert.
   */
  settingsScope?: QoderAccountScope
  /**
   * Open this plugin's settings page.
   *
   * **Optional by design**, because the destination belongs to another plugin:
   * the Plugins page provides `pluginNavigation`, and a profile that does not
   * mount it has nowhere to go. When absent the button is not rendered at all —
   * a control that visibly does nothing is worse than one that is simply not
   * there.
   */
  openSettings?: () => void
}

/**
 * Provider routes whose credit balance this readout can show, mapped to the
 * region to read it from. Mirrors `QODER_PROVIDERS` on the host side; duplicated
 * here because the client bundle must not import the host entry.
 */
export const QODER_COMPOSER_PROVIDERS: Readonly<Record<string, QoderWebRegion>> = {
  'qoder': 'cn',
  'qoder-global': 'global',
}

/**
 * The credit total out of one usage document, or undefined.
 *
 * Named `creditTotalOf` (not `creditsOf`) so it is not confused with the Host's
 * `creditsOf`, which also splits the packages; this function only reads the
 * already-aggregated total.
 */
function creditTotalOf(usage: QoderWebUsage): number | undefined {
  if (usage.status !== 'signed-in') return undefined
  return usage.credits?.total
}

/** Group the digits so a four-figure balance stays readable in a narrow row. */
function formatCredits(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 0 })
}

/** 临期阈值与宿主的「临期积分」高亮同一条（3 天），两处不能各定各的。 */
const CREDIT_SOON_MS = 2592e5
/** 9000 年上界只用于识别「没有到期」的哨兵（实测 9999-12-31），不是业务阈值。 */
const CREDIT_EXPIRY_MAX_MS = Date.UTC(9000, 0, 1)

/**
 * 把一个到期时刻规范成「可见时刻」；`undefined` 留给界面显示「未知」。
 *
 * 非数字 / 非有限 / `<= 0` / 哨兵值（`>= 9000 年`，实测 `253402214400000`）
 * 都不能直接 `new Date(...)`，否则会显示成 1970、9999 或 Invalid Date。
 */
function usableCreditExpiryMs(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return value < CREDIT_EXPIRY_MAX_MS ? value : undefined
}

/**
 * 积分桶的本地化标签。中英原文都在 locale 字典里，不再写死在逻辑里；
 * 未知桶走通用标签，避免中文界面裸露出英文内部键（如 `org`）。
 */
function creditPackageLabelOf(t: Translate, packageName: string): string {
  if (packageName === 'base') return t('composer.packageBase')
  if (packageName === 'addon') return t('composer.packageAddon')
  if (packageName === 'org') return t('composer.packageOrg')
  return t('composer.packageOther')
}

/**
 * 基础积分的到期那一段：**能说就说得具体，不能说就说未知**。
 *
 * 为什么单独一段而不是塞进 `base` 那行：`userQuota` 自己没有有效期字段，它的
 * 到期时刻来自**套餐周期边界**（`qoderUsage.expiresAt` / `refreshAt`）。把周期
 * 时刻贴在「基础积分」这一行，等于说了一件来源不同的事；单独一段才能写清
 * 「随套餐周期刷新」。
 *
 * @param atMs 上游给出的可用到期时刻；非数字 / 非有限 / `<= 0` / 哨兵值一律按未知处理
 * @param nowMs 判定临期的参照
 * @returns 一行文案；基础积分这一项不存在时由调用方决定不显示
 */
function baseCreditExpiryText(t: Translate, atMs: unknown, nowMs: number = Date.now()): string {
  /**
   * 未知必须**说出来**，不能留白：留白看起来像「不过期」，而「上游没说」与
   * 「不会过期」是两件事（本机实测某长期账号的 `expiresAt` 是 9999 哨兵值，
   * 那个值被宿主判为「没有可用时刻」，于是走到这里）。
   *
   * 客户端自己再挡一次非法值：宿主会过滤，但旧宿主 / 缓存 / 直接构造的 DTO
   * 仍可能带进 0、负数、Infinity、9999 哨兵或字符串，不能让它们渲染成
   * 1970 / 9999 / Invalid Date。
   */
  const usableAtMs = usableCreditExpiryMs(atMs)
  if (usableAtMs === undefined) return t('composer.creditBaseExpiryUnknown')
  const left = usableAtMs - nowMs
  const when = new Date(usableAtMs).toLocaleString()
  if (left <= 0) return t('composer.creditBaseExpiryPast', { at: when })
  if (left < CREDIT_SOON_MS) {
    return t('composer.creditBaseExpirySoon', {
      at: when,
      left: t('row.remainingDays', { count: Math.max(1, Math.round(left / 86_400_000)) }),
    })
  }
  return t('composer.creditBaseExpiryAt', { at: when })
}

/**
 * 一个专属积分包的标题：**优先用上游给的双语原文**。
 *
 * 上游 `displayLabels.valueI18n` 自带 zh-CN / en-US。插件自己翻译这类营销词
 * 只会在上游改词时落后，所以按当前界面语言挑一条，两边都没有才落到通用词。
 */
function dedicatedTitleOf(t: Translate, entry: DedicatedCredit, english: boolean): string {
  const title = entry.title
  const picked = (english ? title?.en : title?.zh) ?? title?.zh ?? title?.en
  return picked !== undefined && picked.trim() !== '' ? picked : t('composer.dedicatedFallbackTitle')
}

/**
 * 一行专属积分的明细。**一个包一行**，因为它们各绑各的模型系列、各有各的到期。
 *
 * `remain` / `size` 缺席时画「—」而不是 0：上游这一行没报，与「用完了」是
 * 两件事（与积分包那一族同一条规矩）。到期缺席或非法时同样说「未知」，
 * 留白会被读成「不过期」。
 *
 * 后缀只挂在**不计入合计**的那些上（如 Qoder Bot 专属积分：只在 Qoder Bot 界面
 * 抵扣，DSH 花不到）。计入合计的（Qwen 系）不加后缀 —— 它和基础、加量一样，
 * 已经是上面那行合计的一部分，再标一句「不计入」就自相矛盾了。
 */
function dedicatedLineOf(t: Translate, entry: DedicatedCredit, english: boolean): string {
  const remain = entry.remain === undefined ? '—' : formatCredits(entry.remain)
  const size = entry.size === undefined ? '' : `${english ? ' ' : ' / '}${t('composer.creditCapacity', { amount: formatCredits(entry.size) })}`
  /**
   * 专属到期同样先过 `usableCreditExpiryMs`：上游这一行没报、或报了 0 / 负数 /
   * 9999 哨兵 / 非数字时都落到「有效期未知」，不能 `new Date(...)` 出 Invalid Date。
   */
  const usableExpiresAtMs = usableCreditExpiryMs(entry.expiresAtMs)
  const expiry = usableExpiresAtMs === undefined
    ? t('composer.creditDedicatedExpiryUnknown')
    : t('composer.creditDedicatedExpires', { at: new Date(usableExpiresAtMs).toLocaleDateString() })
  const suffix = entry.counted === true ? '' : t('composer.creditNotCounted')
  return `${dedicatedTitleOf(t, entry, english)}${english ? ': ' : '：'}${t('composer.creditRemain', { amount: remain })}${size} · ${expiry}${suffix}`
}

/**
 * 悬停/读屏明细：一行合计，加逐包「剩余 / 共」，基础到期一行，最后逐条专属积分。
 *
 * 返回 `undefined` 只在 **`packages` 与 `dedicated` 都为空** 时发生：那时连一个可分桶
 * 的读数都没有，挂空 tooltip 比不挂更糟。只有专属积分（`packages` 为空）的账号仍有
 * 明细可展示，不能提前返回。
 *
 * @param total 宿主给的合计（基础 + 加量 + `counted === true` 的专属积分）；
 *   缺席或非有限时退回按明细重算，重算也必须把计入的专属积分算进去。
 */
function creditDetailOf(
  t: Translate,
  packages: readonly CreditPackage[] | undefined,
  english: boolean,
  total: number | undefined,
  baseExpiresAtMs: number | undefined,
  dedicated: readonly DedicatedCredit[] | undefined,
): string | undefined {
  const packageList = Array.isArray(packages) ? packages : []
  const dedicatedList = Array.isArray(dedicated) ? dedicated : []
  if (packageList.length === 0 && dedicatedList.length === 0) return undefined
  const fallbackSum = packageList.reduce(
    (acc, entry) => acc + (entry.counted === false ? 0 : Number.isFinite(entry.remain) ? entry.remain : 0),
    0,
  ) + dedicatedList.reduce(
    (acc, entry) => acc + (entry.counted === true && Number.isFinite(entry.remain) ? entry.remain as number : 0),
    0,
  )
  const sum = typeof total === 'number' && Number.isFinite(total) ? total : fallbackSum
  const lines = [t('composer.creditTotal', { amount: formatCredits(sum) })]
  for (const entry of packageList) {
    const name = creditPackageLabelOf(t, entry.packageName)
    const remain = formatCredits(entry.remain ?? 0)
    const size = entry.size === undefined ? '' : `${english ? ' ' : ' / '}${t('composer.creditCapacity', { amount: formatCredits(entry.size) })}`
    /**
     * `counted === false`（目前只有团队资源包）必须**说出来**：它出现在明细里、却不参与
     * 上面那行合计。不说的话，用户会自己把它们加起来，然后发现与「合计」对不上。
     */
    const excluded = entry.counted === false ? t('composer.creditNotCounted') : ''
    lines.push(`${name}${english ? ': ' : '：'}${t('composer.creditRemain', { amount: remain })}${size}${excluded}`)
  }
  /**
   * 基础积分那一段只在**真的有这一桶积分**时追加。`packages` 里没有 `base`
   * 就意味着这个账号没有基础积分（上游 `userQuota.total === 0`），此时谈它的
   * 到期时间是给一项不存在的余额编故事。
   */
  if (packageList.some(entry => entry.packageName === 'base')) lines.push(baseCreditExpiryText(t, baseExpiresAtMs))
  /**
   * 专属积分排在最后、**逐条**列出（Qoder Bot / Qwen / … 各一行）。后缀取决于 `counted`：
   * `counted === true`（Qwen 系）已经计入上方合计、不带「不计入合计」后缀；其余带后缀。
   */
  for (const entry of dedicatedList) lines.push(dedicatedLineOf(t, entry, english))
  return lines.join('\n')
}

/**
 * A same-day instant, as the READER's locale writes it.
 *
 * The locale is `undefined` — the reader's, not a fixed one — so an English UI
 * shows `11:59 PM` rather than the Chinese convention's `23:59`. It used to
 * hardcode `'zh-CN'`, which meant the English interface printed a Chinese-style
 * time. Ported from dsh-connect-trae (issue #71).
 *
 * Only for instants that are the same day as the reader: a bare clock time on
 * a timestamp from another day is a different question (and a different
 * design), which is why this is not reused for anything but "now".
 */
function formatClock(value: number): string {
  return new Date(value).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

export function ComposerCredits(props: ComposerCreditsProps) {
  const { t, provider, region, settingsScope, openSettings } = props
  if (t === undefined) throw new Error('Composer credits readout requires its translation function')
  const owned = provider === undefined ? undefined : QODER_COMPOSER_PROVIDERS[provider]
  const activeRegion = region ?? owned

  const [usage, setUsage] = useState<QoderWebUsage | undefined>(undefined)
  const [accountCredits, setAccountCredits] = useState<CreditRow[] | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [switchingId, setSwitchingId] = useState<string | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  /**
   * usage 文档最近一次成功读完的时刻（只由 `fetchUsage` 写）。
   *
   * 早先这个状态叫 `lastRefresh`，账号表（`fetchAccountCredits` / 点击刷新测试）
   * 也会写它；打开面板或测试完成后它跳到当前时间，而 `creditsAtMs` 还是上一份
   * usage 的真实读取时刻，于是页脚把好数据误报成「未更新」。账号表的读取时刻
   * 与 usage 的陈旧判断是两件事，必须分开。
   */
  const [usageFetchedAt, setUsageFetchedAt] = useState<number | undefined>(undefined)
  const [open, setOpen] = useState(false)
  /** A pool batch (probe every member) is in flight. */
  const [testing, setTesting] = useState(false)
  /** The last pool batch failed to start. */
  const [testFailed, setTestFailed] = useState(false)
  /** A free balance re-read (usage document + account table) is in flight. */
  const [reloading, setReloading] = useState(false)
  /**
   * The retest confirmation key the user opened. Storing the whole context, not
   * a boolean, makes a changed target/count/size invalidate the pending confirm
   * instead of switching a confirmation the user saw for one scope into a
   * different paid request.
   */
  const [pendingRetestKey, setPendingRetestKey] = useState<string | undefined>(undefined)
  /**
   * usage 读的在飞记账，与账号表那条 {@link fetchAccountCredits} 同规：
   *
   * - `usageInFlight`（区域 → 该区域在飞那一发的代号）：只有当某区域在飞的那一发
   *   **仍是最新代号**时，该区域的再一发才**让位**。这样两头都对：同一区域里
   *   轮询与手动刷新不会堆成串；切区域时代号被推高一格，旧区域那发即便还在飞
   *   也挡不住新区域的第一发，而它的 `finally` 只会清掉自己那条记录。
   * - `usageReadGeneration`：每次读领一个自增代号，答复与 `finally` 都要对得上
   *   「是不是最新那一代」才动手。
   */
  const usageInFlight = useRef<Record<string, number>>({})
  const usageReadGeneration = useRef(0)
  /**
   * 最近一次渲染看到的区域 —— 「这份答复还属于当前面板吗」的判据。
   *
   * 两个读取函数的闭包都铆在 `activeRegion` 上：一次读在飞时用户换了区域，
   * 闭包里的仍是旧区域的地址，响应回来时 `mounted` / `signal` 都还是「有效」
   * 的，于是旧区域的数据写进了新区域的面板（圆点与数字回跳）。ref 记的是此刻
   * 的真相，与闭包里的值一比就能认出「这是上一个区域的答复」。
   */
  const activeRegionRef = useRef<QoderWebRegion | undefined>(activeRegion)
  const mounted = useRef(true)
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  /** 批量测试 / 切换账号的在途代次与计时器：旧区域的结果不能碰新区域的状态。 */
  const testBatchRef = useRef(0)
  const switchSeqRef = useRef(0)
  const reloadSeqRef = useRef(0)
  const testTimerRef = useRef<number | undefined>(undefined)
  const retestButtonRef = useRef<HTMLButtonElement | null>(null)
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null)
  const confirmOpenRef = useRef(false)
  const restoreRetestFocusRef = useRef(false)
  const retestNoteId = useId()
  const retestConfirmTitleId = useId()
  const retestConfirmBodyId = useId()
  /** 焦点管理：关闭时把焦点还给触发器，除非这次关闭是在跳转到设置页。 */
  const wasOpenRef = useRef(false)
  const skipRestoreFocusRef = useRef(false)
  const focusedOnOpenRef = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      testBatchRef.current += 1
      switchSeqRef.current += 1
      reloadSeqRef.current += 1
      if (testTimerRef.current !== undefined) {
        window.clearInterval(testTimerRef.current)
        testTimerRef.current = undefined
      }
    }
  }, [])

  const position = useAnchoredPosition({
    open: open && activeRegion !== undefined,
    anchorRef: rootRef,
    panelRef,
    // Above the trigger: the composer sits at the bottom of the window.
    side: 'top',
    gap: 8,
    margin: 12,
  })
  useDismissOnOutsidePointer(rootRef, open, setOpen, panelRef)

  /**
   * 读这一区域的 usage 文档。
   *
   * 与账号表那条 {@link fetchAccountCredits} 同一套生命周期：**不排队**（同一
   * 区域已有读在飞时再一发直接让位）、**最新者胜**（每次读领一个自增代号，
   * 落地前四道校验：已挂载 / 未中止 / 区域未变 / 代号仍是最新）。
   *
   * 这里此前只有一个共享的 `inFlight` 布尔，切区域时会出现两头都错的组合：
   * 布尔把新区域的读挡在门外，旧读的 `finally` 又把忙碌状态按掉 —— 面板于是
   * 停在旧区域的数字上且没有任何提示。忙碌状态因此只允许**发起它的那一代**
   * 解除。
   */
  const fetchUsage = useCallback(async (signal?: AbortSignal): Promise<void> => {
    if (activeRegion === undefined) return
    /** 这一发读的是哪个区域 —— 在闭包里定住，切区之后再也不会变。 */
    const region = activeRegion
    if (activeRegionRef.current !== region) return
    const inFlight = usageInFlight.current[region]
    if (inFlight !== undefined && inFlight === usageReadGeneration.current) return
    const generation = ++usageReadGeneration.current
    usageInFlight.current[region] = generation
    if (mounted.current) setBusy(true)
    try {
      const response = await fetch(withQoderRegion(QODER_USAGE_PATH, region), {
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
        ...signal === undefined ? {} : { signal },
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const value = await response.json() as QoderWebUsage
      if (!mounted.current || signal?.aborted === true) return
      if (activeRegionRef.current !== region) return
      if (generation !== usageReadGeneration.current) return
      setUsage(value)
      setUsageFetchedAt(Date.now())
      setFailed(false)
    } catch {
      if (
        mounted.current
        && signal?.aborted !== true
        && activeRegionRef.current === region
        && generation === usageReadGeneration.current
      ) setFailed(true)
    } finally {
      if (usageInFlight.current[region] === generation) delete usageInFlight.current[region]
      /** 忙碌状态只由发起它的那一代解除：切区后旧读的 finally 不许按掉新读的。 */
      if (mounted.current && generation === usageReadGeneration.current) setBusy(false)
    }
  }, [activeRegion])

  /** 在飞的全量账号表读数：>0 时非 force 的读直接让位，不排队。 */
  const accountsInFlight = useRef(0)
  /** 每次读的代号；只有最新一代的答复允许落地（latest-wins）。 */
  const accountsReadGeneration = useRef(0)
  /** 最近一次账号表读的失败原因；成功即清空。 */
  const [accountsError, setAccountsError] = useState<string | undefined>(undefined)
  /**
   * Every account's balance in the region — one upstream read per account.
   * Paid only while the panel is open. On failure keep the previous rows.
   *
   * 并发与生命周期（移植自 dsh-connect-workbuddy 的 ComposerCredits 同名函数，
   * 那里的注释是 "latest-wins rather than a queue"）：
   *
   * - **不排队**：非 force 的读碰到已在飞的读就立刻让位（返回 `false`）。批次
   *   探测每 1.5 秒一拍，若排队，按压触发的读后面会跟上一整串过期的全量读。
   * - **最新者胜**：每次读领一个自增代号，落地前四道校验（已挂载、未中止、
   *   区域未变、代号仍是最新）；任一道不过就整份丢弃 —— 旧答复再也压不掉新
   *   答复，圆点与数字不回跳。
   * - **返回值 = 「这次读结束了」**，不是「成功」：调用方拿它串行下一发
   *   （`switchTo` 的「先账号表、再文档」正是靠这个顺序）。
   * - 失败不再无声：原因留在 {@link accountsError} 里（落地同样按四道校验过滤，
   *   过期读的失败不盖章），成功即清空。
   *
   * 响应兼容两种形状：裸数组，以及宿主正在迁移到的 `{ accounts: [...] }`
   * 信封 —— 升级期间两种宿主都要能读。
   */
  const fetchAccountCredits = useCallback(async (signal?: AbortSignal, force = false): Promise<boolean> => {
    if (activeRegion === undefined || signal?.aborted === true) return false
    if (activeRegionRef.current !== activeRegion) return false
    if (force !== true && accountsInFlight.current > 0) return false
    const generation = ++accountsReadGeneration.current
    accountsInFlight.current += 1
    try {
      const response = await fetch(withQoderRegion(QODER_ACCOUNT_CREDITS_PATH, activeRegion), {
        headers: { accept: 'application/json' },
        credentials: 'same-origin',
        ...signal === undefined ? {} : { signal },
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = await response.json() as unknown
      const accounts: CreditRow[] | undefined = Array.isArray(data)
        ? data as CreditRow[]
        : data !== null && typeof data === 'object' && Array.isArray((data as Record<string, unknown>)['accounts'])
          ? (data as Record<string, unknown>)['accounts'] as CreditRow[]
          : undefined
      if (accounts === undefined) throw new Error('unexpected accounts payload')
      if (!mounted.current || signal?.aborted) return true
      if (activeRegionRef.current !== activeRegion) return true
      if (generation !== accountsReadGeneration.current) return true
      setAccountCredits(accounts)
      setAccountsError(undefined)
      return true
    } catch {
      if (mounted.current && !signal?.aborted && generation === accountsReadGeneration.current) {
        setAccountsError('账号表读取失败')
      }
      return true
    } finally {
      accountsInFlight.current = Math.max(0, accountsInFlight.current - 1)
    }
  }, [activeRegion])

  /**
   * 切区域：**先让旧区域的一切退场**，再让下面那几个 effect 起新的读。
   *
   * 三类东西必须在这一刻清掉，否则新区域的第一帧会拿旧区域的状态画：
   *   1. `usage` / `accountCredits` / `lastRefresh` —— 面板会先显示上一个区域的
   *      余额与圆点，等新答复回来才跳正（一次「回跳」）；
   *   2. `failed` / `accountsError` —— 旧读的失败会盖在新区域头上；
   *   3. 两类的在飞占位与代号 —— 见 {@link usageInFlight}。
   *
   * 清占位不会放过有效读：旧读的 `abort()` 由上面那个 effect 的 cleanup 负责，
   * 而代号会挡掉任何迟到的答复。`switchingId` / `testing` 也归零：它们是「这一区域
   * 正在做什么」的标记，跟着区域走；批次本身在宿主侧按区域记账，切走不会打断它。
   */
  useEffect(() => {
    if (activeRegionRef.current === activeRegion) return
    activeRegionRef.current = activeRegion
    accountsInFlight.current = 0
    /** 代号推高一格 = 在飞的那几发全部作废；按区域的占位表不用清（见 usageInFlight）。 */
    usageReadGeneration.current += 1
    testBatchRef.current += 1
    switchSeqRef.current += 1
    reloadSeqRef.current += 1
    if (testTimerRef.current !== undefined) {
      window.clearInterval(testTimerRef.current)
      testTimerRef.current = undefined
    }
    setUsage(undefined)
    setAccountCredits(undefined)
    setFailed(false)
    setUsageFetchedAt(undefined)
    setAccountsError(undefined)
    setBusy(false)
    setSwitchingId(undefined)
    setReloading(false)
    setPendingRetestKey(undefined)
    setTesting(false)
    setTestFailed(false)
  }, [activeRegion])

  /**
   * 本会话的刷新节奏（毫秒），活读设置镜像。
   *
   * 与卡片同一条规则、同一个字段：一个全局节奏管住所有打上游的自动读。镜像读不到
   * （老宿主、单测）时退回 {@link COMPOSER_CREDITS_REFRESH_INTERVAL_MS} —— 那正是
   * 这个读数在这个设置存在之前的间隔，所以「读不到」与「没改过」在屏幕上同形。
   */
  const pollIntervalMs = pollMinutesOf(settingsScope?.getSnapshot().value) * 60_000

  // Fetch usage on mount and when the region changes; a timer starts only after
  // the first fetch settles. `pollIntervalMs` is a dependency: changing the
  // setting rebuilds the timer instead of waiting for a remount.
  useEffect(() => {
    if (owned === undefined) return undefined
    let cancelled = false
    let timer: number | undefined
    const controller = new AbortController()
    void fetchUsage(controller.signal).finally(() => {
      if (cancelled) return
      timer = window.setInterval(() => { void fetchUsage(controller.signal) }, pollIntervalMs)
    })
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearInterval(timer)
      controller.abort()
    }
  }, [owned, fetchUsage, pollIntervalMs])

  // Per-account figures are read on OPEN, not on the 5-minute cycle.
  useEffect(() => {
    if (!open || activeRegion === undefined) return undefined
    const controller = new AbortController()
    void fetchAccountCredits(controller.signal, false)
    return () => { controller.abort() }
  }, [open, activeRegion, fetchAccountCredits])

  // Escape closes the panel; Tab stays inside the portaled dialog.
  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (confirmOpenRef.current) {
          cancelRetestConfirm()
          return
        }
        setOpen(false)
        return
      }
      if (event.key !== 'Tab') return
      const panel = panelRef.current
      if (panel === null) return
      const items = Array.from(panel.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ))
      if (items.length === 0) {
        event.preventDefault()
        panel.focus()
        return
      }
      const index = items.indexOf(document.activeElement as HTMLElement)
      if (event.shiftKey) {
        if (index <= 0) {
          event.preventDefault()
          items[items.length - 1]?.focus()
        }
      } else if (index === -1 || index === items.length - 1) {
        event.preventDefault()
        items[0]?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [open])

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true
      return
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false
      if (!skipRestoreFocusRef.current) triggerRef.current?.focus()
      skipRestoreFocusRef.current = false
    }
  }, [open])

  // A confirmation is a deliberate stop before spending credits: put the
  // keyboard focus on the non-destructive choice, and return to the retest
  // trigger after cancelling (also handled by Escape above).
  useEffect(() => {
    if (open && pendingRetestKey !== undefined) confirmCancelRef.current?.focus()
  }, [open, pendingRetestKey])

  // Focus the dialog once its position is known (position starts null while hidden).
  useEffect(() => {
    if (!open) {
      focusedOnOpenRef.current = false
      return
    }
    if (position === null || focusedOnOpenRef.current) return
    focusedOnOpenRef.current = true
    panelRef.current?.focus()
  }, [open, position])

  const signedIn = usage?.status === 'signed-in' ? usage : undefined
  const retestPool = signedIn?.pool
  const retestMembers = retestPool?.effectiveMemberAccountIds ?? retestPool?.memberAccountIds
  const retestMemberCount = retestMembers?.length ?? 0
  const retestModelId = retestPool?.targetModelId
  const retestModel = retestModelId === undefined
    ? undefined
    : retestPool?.catalog?.find(model => model.id === retestModelId)
  const retestModelName = retestModel?.name ?? retestModelId ?? ''
  const retestTargetMissing = retestModelId === undefined
    || retestModelId === ''
    || retestPool?.targetModelSource === 'none'
    || retestPool?.targetModelSource === 'stale'
  const retestCanRun = retestMembers !== undefined && retestMemberCount > 0 && !retestTargetMissing
  const retestAutoFree = retestPool?.targetModelSource === 'free'
  /** Only an explicitly zero multiplier counts as free; absent/unknown is treated as paid. */
  const retestTargetFree = retestAutoFree || retestModel?.creditMultiplier === 0
  const retestProbeTokens = resolveProbeInputTokens(retestPool?.probeInputTokens)
  const retestProbeEnlarged = retestProbeTokens > DEFAULT_PROBE_INPUT_TOKENS
  const retestNeedsConfirm = retestCanRun && (!retestTargetFree || retestProbeEnlarged)
  const retestSummary = retestMemberCount === 0
    ? t('composer.retestNoMembers')
    : !retestCanRun
      ? t('composer.retestNoTarget')
      : t(
          retestTargetFree
            ? (retestAutoFree ? 'composer.retestSummaryFreeAuto' : 'composer.retestSummaryFree')
            : 'composer.retestSummaryPaid',
          { count: String(retestMemberCount), model: retestModelName },
        )
  const retestSizeNote = retestProbeEnlarged
    ? t('composer.retestLargeProbe', {
        tokens: String(retestProbeTokens / 1000),
        default: String(DEFAULT_PROBE_INPUT_TOKENS / 1000),
      })
    : undefined
  const retestNote = retestSizeNote === undefined ? retestSummary : `${retestSummary} ${retestSizeNote}`
  /**
   * Identity of the paid action the confirmation was opened for. A background
   * poll that changes the model / member count / probe size invalidates the
   * pending confirmation instead of silently turning it into a different bill.
   */
  const retestConfirmationKey = [
    activeRegion ?? '',
    retestModelId ?? '',
    retestModelName,
    String(retestMemberCount),
    String(retestProbeTokens),
    retestTargetFree ? 'free' : 'paid',
  ].join('|')
  const retestConfirmOpen = pendingRetestKey !== undefined
    && pendingRetestKey === retestConfirmationKey
    && retestNeedsConfirm
  confirmOpenRef.current = retestConfirmOpen
  const retestSizeArgs = {
    tokens: String(retestProbeTokens / 1000),
    default: String(DEFAULT_PROBE_INPUT_TOKENS / 1000),
  }
  const retestConfirmReason = !retestNeedsConfirm
    ? ''
    : retestTargetFree
      ? t('composer.retestConfirmReasonLarge', retestSizeArgs)
      : retestProbeEnlarged
        ? t('composer.retestConfirmReasonPaidLarge', retestSizeArgs)
        : t('composer.retestConfirmReasonPaid')

  useEffect(() => {
    setPendingRetestKey(undefined)
  }, [retestConfirmationKey])

  // 取消确认后回到「重测账号」：不能在取消的同一个 tick 里 focus，
  // 那时按钮还带着确认态的 disabled，focus() 会被浏览器忽略。
  useEffect(() => {
    if (retestConfirmOpen || !restoreRetestFocusRef.current) return
    restoreRetestFocusRef.current = false
    retestButtonRef.current?.focus()
  }, [retestConfirmOpen])

  function cancelRetestConfirm(): void {
    restoreRetestFocusRef.current = true
    setPendingRetestKey(undefined)
  }

  /**
   * 免费的重读余额：只读 usage 文档与逐账号余额表，**不发探测请求**。
   * 与「重测账号」分开是为了不让只读动作意外花掉额度。
   */
  const reloadBalances = async (): Promise<void> => {
    if (activeRegion === undefined || busy || reloading || testing || switchingId !== undefined) return
    const region = activeRegion
    const token = ++reloadSeqRef.current
    setPendingRetestKey(undefined)
    setReloading(true)
    try {
      await Promise.all([fetchUsage(), fetchAccountCredits(undefined, true)])
    } finally {
      if (mounted.current && activeRegionRef.current === region && reloadSeqRef.current === token) {
        setReloading(false)
      }
    }
  }

  const switchTo = async (accountId: string): Promise<void> => {
    if (settingsScope === undefined) return
    if (activeRegion === undefined || switchingId !== undefined) return
    const region = activeRegion
    const token = ++switchSeqRef.current
    const isCurrent = (): boolean =>
      mounted.current && activeRegionRef.current === region && switchSeqRef.current === token
    const currentId = accountCredits?.find(account => account.selected)?.id
      ?? (usage?.status === 'signed-in' ? usage.accountId : undefined)
    if (accountId === currentId) return
    setSwitchingId(accountId)
    setFailed(false)
    try {
      await writeAccountSlot(settingsScope, region, accountId)
      if (!isCurrent()) return
      /**
       * 先账号表、再文档，且串行。账号表这一发是 force：不因别的读在飞而让位。
       * 返回 `false` 只表示「这一发没读成」（区域已变 / 已中止），那时面板已不在
       * 这个区域上，也就不必再刷文档；`true`（读结束，成败不论）才接着刷。
       */
      if (await fetchAccountCredits(undefined, true) && isCurrent()) await fetchUsage()
    } catch {
      if (isCurrent()) setFailed(true)
    } finally {
      if (isCurrent()) setSwitchingId(undefined)
    }
  }

  /**
   * 「重测账号」：把玩家池里的每个成员真跑一次探针。
   *
   * 面板回答的是「谁在服务、还剩多少」，而圆点与第二行的原因（被拒绝／用量
   * 达上限／限流 · 约 N 分钟后解禁）全部来自**探针结论**——只读余额读不出
   * 「还能不能用」。所以这颗按钮真正该做的是重测一遍：探针写回宿主快照之后，
   * 颜色与原因才是刚测出来的，而不是打开面板那一刻的旧账。
   *
   * 走的是设置页账号池工具栏那条**同一条**路（`POST /pool?action=test`），
   * 不另造一条：两条路测出来的结论必须一致，否则同一个号在两处显示不同。
   *
   * 批量是**串行**的真实探针（一个号十几秒到几十秒），因此不干等整批响应：
   * 边跑边读宿主的**只读**进度（`action=progress`，不碰上游），每落一行就把
   * 账号表重取一次，用户能看着圆点一行一行翻新。整批结束（成功或失败）后再补
   * 最后一读 —— 成败都补：失败时探针可能已经落了一部分，至少别让表格停在
   * 测试前的旧账上。
   */
  const runTestAll = async (): Promise<void> => {
    if (activeRegion === undefined || testing || busy || reloading || switchingId !== undefined) return
    if (!retestCanRun) return
    const region = activeRegion
    const token = ++testBatchRef.current
    const isCurrent = (): boolean =>
      mounted.current && activeRegionRef.current === region && testBatchRef.current === token
    setTesting(true)
    setTestFailed(false)
    setFailed(false)
    let cursor = 0
    const pull = async (): Promise<void> => {
      if (!isCurrent()) return
      try {
        const response = await fetch(withQoderRegionAndAction(QODER_POOL_PATH, region, 'progress'), { credentials: 'same-origin' })
        if (!response.ok) return
        const raw = await response.json().catch(() => ({})) as Record<string, unknown>
        if (!isCurrent()) return
        const batch = raw['batch']
        if (typeof batch !== 'object' || batch === null) return
        const entry = batch as Record<string, unknown>
        // 动作对不上就不认：上一批的残行或另一个标签页在跑的别的动作，都不该
        // 让这里重取表格。
        if (entry['action'] !== 'test' || !Array.isArray(entry['done'])) return
        const done = entry['done'] as unknown[]
        if (done.length <= cursor) return
        /**
         * 只有「这一读真的结束」才推进游标：让位给按压触发的 force 读时游标不动，
         * 下一拍（1.5 秒后）再补 —— 既不抢读，也不漏掉这一段进度。
         */
        if (!isCurrent()) return
        if (await fetchAccountCredits(undefined, false)) cursor = done.length
      } catch { /* 轮询失败不打扰用户：下一拍再试，整批响应仍是最终答案 */ }
    }
    let timer: number | undefined
    try {
      timer = window.setInterval(() => { void pull() }, 1_500)
      testTimerRef.current = timer
      const response = await fetch(withQoderRouteAction(QODER_POOL_PATH, region, 'test'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
    } catch {
      if (isCurrent()) setTestFailed(true)
    } finally {
      if (timer !== undefined) {
        window.clearInterval(timer)
        if (testTimerRef.current === timer) testTimerRef.current = undefined
      }
      // 成败都补一读：成功时把最后一行带进来；失败时探针可能已经落了一部分，
      // 至少别让表格停在测试前的旧账上。
      if (isCurrent()) {
        await fetchAccountCredits(undefined, true)
        if (isCurrent()) setTesting(false)
      }
    }
  }

  /**
   * 用户按下「重测账号」后的入口：已知会花钱（付费/未知价模型）或放大过
   * probe 时先停下来让用户确认；只有确定免费且未放大时才直接开跑。
   */
  const requestRetest = (): void => {
    if (activeRegion === undefined || testing || busy || reloading || switchingId !== undefined) return
    if (!retestCanRun || retestConfirmOpen) return
    if (retestNeedsConfirm) {
      setPendingRetestKey(retestConfirmationKey)
      return
    }
    void runTestAll()
  }

  const confirmRetest = (): void => {
    if (!retestConfirmOpen) return
    restoreRetestFocusRef.current = false
    setPendingRetestKey(undefined)
    panelRef.current?.focus()
    void runTestAll()
  }

  // Not this plugin's model: render nothing at all. 插件之间不做联动，所以别的
  // 连接器当家时这里没有该显示的读数（见 docs/DESIGN.md「边界：不做什么」）。
  if (owned === undefined) return null

  /**
   * 文档级总额：**这份文档是用哪个号读上来的**，就是哪个号的余额 —— 也就是
   * 第一发目标（选中号）的余额。它不等于「此刻在计费的号」的余额，见 `total`。
   */
  const docTotal = signedIn === undefined ? undefined : creditTotalOf(signedIn)
  const signedOut = usage !== undefined && usage.status === 'signed-out'
  const label = t(activeRegion === 'cn' ? 'composer.pointsCn' : 'composer.pointsGlobal' as QoderSettingsKey)

  const selectedId = accountCredits?.find(account => account.selected)?.id
    ?? (signedIn === undefined ? undefined : signedIn.accountId)

  /**
   * 此刻**真正在计费**的账号 —— 与面板「当前选用」同一条判据（表格的 `current`
   * 来自 `accountCreditsOf`、池视图的 `current` 来自 `web-status`，两者都与
   * `src/shim.ts` 的请求路径逐字同判）。
   *
   * 只有旧宿主（行上完全没有 `current` 字段）/ 无池数据时才退回选中号：没有接管
   * 机制时第一发确实是它。若 Host 明确说没人能服务（`servingUnavailable`）或所有行
   * 的 `current` 都为 false，则显示「—」，不能把一个排除中的号宣称为「当前计费」。
   */
  const currentFieldsSeen =
    (accountCredits?.some(account => account.current !== undefined) ?? false)
    || (signedIn?.pool?.accounts.some(account => account.current !== undefined) ?? false)
  const currentOwnerId =
    accountCredits?.find(account => account.current === true)?.id
    ?? signedIn?.pool?.accounts.find(account => account.current === true)?.accountId
  const servingUnavailable = signedIn?.pool?.servingUnavailable === true
  const billingId = servingUnavailable || (currentFieldsSeen && currentOwnerId === undefined)
    ? undefined
    : currentOwnerId ?? selectedId
  const billingName =
    accountCredits?.find(account => account.id === billingId)?.accountName
    ?? signedIn?.pool?.accounts.find(account => account.accountId === billingId)?.accountName
    ?? (signedIn !== undefined && signedIn.accountId === billingId ? signedIn.accountName : undefined)
  /**
   * 胶囊显示的数字：**计费账号**的余额，而不是文档级总额。
   *
   * 优先表格的逐号读数（面板打开 / 切号 / 测试后取，最新），其次同一份 usage 文档
   * 里池视图的每行余额（composer 拉的是 full 文档，恒带）；**只有当计费账号就是
   * 文档自己的账号时**才退回文档级总额 —— 否则胶囊会显示一个根本没在计费的号的
   * 余额：池接管的瞬间，文档级总额仍是被排除的选中号的读数（示例：面板高亮
   * 「acct-b 777」，胶囊却读着已禁用的 acct-a 的 888）。拿不到计费号的余额就显示
   * 「—」：说不知道，比说一个错的号强。
   */
  const billingCredits =
    accountCredits?.find(account => account.id === billingId)?.credits
    ?? signedIn?.pool?.accounts.find(account => account.accountId === billingId)?.credits
  const total = billingCredits
    ?? (billingId !== undefined && billingId === signedIn?.accountId ? docTotal : undefined)
  const valueText = total === undefined ? '—' : formatCredits(total)
  /** 悬停说清这个数字是谁的：接管发生时，光看「QD AI · 100」不知道 100 归谁。 */
  const billingTitle = billingName === undefined ? undefined : t('composer.billingAccount', { name: billingName })
  const sourceRows: CreditRow[] = accountCredits
    ?? (signedIn === undefined
      ? []
      : signedIn.accounts.map(account => ({
          id: account.id,
          accountName: account.accountName,
          selected: account.selected,
        })))
  const rows: CreditRow[] = sourceRows.map(row => {
    // The selected account's balance is already in the usage document the
    // readout rendered, so fall back to it when the table request carried none.
    if (row.id !== selectedId || row.credits !== undefined || docTotal === undefined) return row
    return { ...row, credits: docTotal }
  })
  const canSwitch = settingsScope !== undefined

  /** 界面是否英文 —— 只用来挑上游双语标题/描述里的哪一侧。 */
  const english = hostLanguage(t).toLowerCase().startsWith('en')

  /**
   * 页脚显示的时刻：优先用**数据的真实读取时刻**（宿主给的 `creditsAtMs`），
   * 没有才退回本组件 fetch 成功的时刻。
   *
   * 此前只有后者，于是刷新失败时页脚时间照样往前走 —— 数字是旧的、时间显示
   * 刚刚，用户无从判断哪个能信（截图里的 800 正是这样看起来像「刚刷新的」）。
   */
  const displayedAt = signedIn?.creditsAtMs ?? usageFetchedAt
  /** 显示的数字比最近一次 fetch 更老 = 这次没刷出新数据。 */
  const staleDisplay = signedIn?.creditsAtMs !== undefined
    && usageFetchedAt !== undefined
    && signedIn.creditsAtMs < usageFetchedAt - 5_000

  return (
    <span ref={rootRef} className="dsm-qoder-composer-credits">
      <button
        ref={triggerRef}
        type="button"
        className="dsm-qoder-composer-credits-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => { setOpen(!open) }}
        {...billingTitle === undefined ? {} : { title: billingTitle }}
      >
        <span className="dsm-qoder-composer-credits-text">{label} · {valueText}</span>
      </button>
      {open && createPortal(
        <div
          ref={panelRef}
          className="dsm-qoder-composer-panel"
          style={position ?? { visibility: 'hidden', left: 0, top: 0 }}
          role="dialog"
          aria-label={t('composer.panelTitle')}
          tabIndex={-1}
        >
          <div className="dsm-qoder-composer-panel-head">
            <span className="dsm-qoder-composer-panel-title">
              {t(activeRegion === 'cn' ? 'composer.panelTitleCn' : 'composer.panelTitleGlobal' as QoderSettingsKey)}
            </span>
            {/* 页头右侧两颗按钮：**重读余额**（左，只读）与**设置**（右）。
                「重读余额」是免费动作：只重取 usage 与账号余额表，不发送任何
                探测请求。会花额度的「重测账号」单独放在下面的说明行里，紧挨
                目标模型 / 账号数 / 成本说明，不能再让它藏在一颗叫「刷新」的
                按钮后面。 */}
            {/* 右对齐：**一个**外壳负责 `margin-left:auto`，让页头
                始终是「标题 … [重读余额][设置]」；宿主没有去处的路由时（不渲染
                设置按钮）也不会留下一个奇怪的悬空定位。 */}
            <span className="dsm-qoder-composer-panel-actions">
              <button
                type="button"
                className="dsm-qoder-composer-panel-reload"
                disabled={busy || reloading || testing || switchingId !== undefined}
                title={t('composer.reloadHint')}
                aria-label={t('composer.reloadHint')}
                onClick={() => { void reloadBalances() }}
              >
                {/* 循环箭头 = 只读重读。`aria-hidden` —— 按钮文字已经报了名；
                    1.5px 描边：11px 下细描边会糊成一个灰点。 */}
                <svg
                  className={reloading
                    ? 'dsm-qoder-composer-panel-reload-icon dsm-qoder-composer-panel-reload-icon-spin'
                    : 'dsm-qoder-composer-panel-reload-icon'}
                  viewBox="0 0 16 16"
                  width="12"
                  height="12"
                  fill="none"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path
                    d="M13.3 8a5.3 5.3 0 1 1-1.55-3.75"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                  <path
                    d="M13.4 2.2v2.9h-2.9"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="dsm-qoder-composer-panel-reload-label">
                  {reloading ? t('composer.reloading') : t('composer.reload')}
                </span>
              </button>
              {openSettings === undefined
                ? null
                : (
                    <button
                      type="button"
                      className="dsm-qoder-composer-panel-settings"
                      title={t('composer.openSettingsHint')}
                      onClick={() => {
                        // 设置页会接管焦点：这次关闭不要把焦点抢回触发器。
                        skipRestoreFocusRef.current = true
                        setOpen(false)
                        openSettings()
                      }}
                    >
                      {/* 齿轮：标签只有一个词，而下划线单词会读成「碰巧能点的
                          正文」。`aria-hidden` 是必须的 —— 按钮自己的文字已经
                          报了名，图标不能再被播报一次。
                          1.5px 描边而不是 1.3：11px 下齿轮的齿会糊成一个灰盘，
                          在标签旁边看成一块污渍；12px + 1.5 才让齿留得住 ——
                          形状本身就是可点击性。 */}
                      <svg
                        className="dsm-qoder-composer-panel-settings-icon"
                        viewBox="0 0 16 16"
                        width="12"
                        height="12"
                        fill="none"
                        aria-hidden="true"
                        focusable="false"
                      >
                        <path
                          d="M8 10.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Z"
                          stroke="currentColor"
                          strokeWidth="1.5"
                        />
                        <path
                          d="M12.9 9.6a1.2 1.2 0 0 0 .24 1.32l.04.04a1.4 1.4 0 1 1-1.98 1.98l-.04-.04a1.2 1.2 0 0 0-1.32-.24 1.2 1.2 0 0 0-.72 1.1v.12a1.4 1.4 0 1 1-2.8 0v-.07a1.2 1.2 0 0 0-.78-1.1 1.2 1.2 0 0 0-1.32.24l-.04.04a1.4 1.4 0 1 1-1.98-1.98l.04-.04a1.2 1.2 0 0 0 .24-1.32 1.2 1.2 0 0 0-1.1-.72h-.12a1.4 1.4 0 1 1 0-2.8h.07a1.2 1.2 0 0 0 1.1-.78 1.2 1.2 0 0 0-.24-1.32l-.04-.04a1.4 1.4 0 1 1 1.98-1.98l.04.04a1.2 1.2 0 0 0 1.32.24h.05a1.2 1.2 0 0 0 .72-1.1v-.12a1.4 1.4 0 1 1 2.8 0v.07a1.2 1.2 0 0 0 .72 1.1 1.2 1.2 0 0 0 1.32-.24l.04-.04a1.4 1.4 0 1 1 1.98 1.98l-.04.04a1.2 1.2 0 0 0-.24 1.32v.05a1.2 1.2 0 0 0 1.1.72h.12a1.4 1.4 0 1 1 0 2.8h-.07a1.2 1.2 0 0 0-1.1.72Z"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                      <span className="dsm-qoder-composer-panel-settings-label">
                        {t('composer.openSettings')}
                      </span>
                    </button>
                )}
            </span>
          </div>
          {signedIn === undefined ? null : (
            <>
          <div className="dsm-qoder-composer-panel-retest">
            <p id={retestNoteId} className="dsm-qoder-composer-panel-retest-note">
              {retestNote}
            </p>
            <button
              ref={retestButtonRef}
              type="button"
              className="dsm-qoder-composer-panel-retest-button"
              disabled={!retestCanRun || testing || busy || reloading || switchingId !== undefined || retestConfirmOpen}
              title={t('composer.retestHint')}
              aria-describedby={retestNoteId}
              onClick={requestRetest}
            >
              {testing ? t('composer.retesting') : t('composer.retest')}
            </button>
          </div>
          {retestConfirmOpen
            ? (
                <div
                  className="dsm-qoder-composer-panel-confirm"
                  role="alertdialog"
                  aria-labelledby={retestConfirmTitleId}
                  aria-describedby={retestConfirmBodyId}
                >
                  <p id={retestConfirmTitleId} className="dsm-qoder-composer-panel-confirm-title">
                    {t('composer.retestConfirmTitle')}
                  </p>
                  <p id={retestConfirmBodyId} className="dsm-qoder-composer-panel-confirm-body">
                    {t('composer.retestConfirmBody', {
                      count: String(retestMemberCount),
                      model: retestModelName,
                      reason: retestConfirmReason,
                    })}
                  </p>
                  <div className="dsm-qoder-composer-panel-confirm-actions">
                    <button
                      ref={confirmCancelRef}
                      type="button"
                      className="dsm-qoder-composer-panel-confirm-cancel"
                      onClick={cancelRetestConfirm}
                    >
                      {t('composer.retestConfirmCancel')}
                    </button>
                    <button
                      type="button"
                      className="dsm-qoder-composer-panel-confirm-ok"
                      onClick={confirmRetest}
                    >
                      {t('composer.retestConfirm')}
                    </button>
                  </div>
                </div>
              )
            : null}
            </>
          )}
          {signedOut
            ? <p className="dsm-qoder-composer-panel-empty">{t('composer.signedOut')}</p>
            : usage === undefined && !failed
              ? <p className="dsm-qoder-composer-panel-empty" role="status">{t('composer.loading')}</p>
              : usage === undefined || usage.status === 'error'
                ? (
                    <p className="dsm-qoder-composer-panel-empty dsm-qoder-composer-panel-load-error" role="alert">
                      {t('composer.loadFailed')}{' '}
                      <button
                        type="button"
                        className="dsm-qoder-composer-panel-retry"
                        disabled={busy || reloading}
                        onClick={() => { void reloadBalances() }}
                      >
                        {t('composer.retry')}
                      </button>
                    </p>
                  )
                : rows.length === 0
                  ? <p className="dsm-qoder-composer-panel-empty">{t('composer.noAccounts')}</p>
                  : (
                <table className="dsm-qoder-composer-panel-table">
                  <thead>
                    <tr>
                      <th scope="col">{t('composer.account')}</th>
                      <th scope="col" className="dsm-qoder-composer-panel-num">{t('composer.credits')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(row => {
                      // 「在用」= 宿主算好的 `current`：第一发永远打给区域选中的号，
                      // 只有池开且选中号此刻被排除时，current 才落在接管它的成员身上
                      // （与 src/shim.ts 的请求路径同判）。旧宿主没这字段时才退回
                      // 选中号 —— 面板此前直接读 `selected`，于是绿点给了额度用尽的
                      // 号、真正在用的号反而是灰的（用户实拍，2026-10-18）。
                      const current = row.current ?? row.id === selectedId
                      // 第二行：不能用的写原因（能自己好的再补「约 N 分钟后解禁」），
                      // 能用且正在用的写「当前选用」——用户的规则（2026-10-18）：
                      // 「能用的绿色圆点；当前选择的，绿色圆点加第二行提示当前选用；
                      // 不能用的红色圆点+原因」。颜色只回答能不能用，哪一个是它靠
                      // 这行字说。
                      const excluded = exclusionText(t, row.excludedBy, row.retryAtMs, Date.now(), row.retrySource)
                      const mark = excluded ?? (current ? t('composer.currentPick') : undefined)
                      // 点色只有两种：能用绿、不能用红（account-state.ts 的同一判定，
                      // 与设置页大表同源）。此前它还要分辨「测过/没测过」，用户改口
                      // 后没测过但没被排除就是「能用」——绿。
                      /** 这一行的悬停/读屏明细（合计 + 逐包 + 到期 + 专属积分）；没数据时 `undefined`。 */
                      const creditDetail = creditDetailOf(
                        t,
                        row.creditPackages,
                        english,
                        row.credits,
                        row.baseExpiresAtMs,
                        row.dedicatedPackages,
                      )
                      /** 悬停与读屏共用同一组零件：抬头（账号名 + 状态标记）与分类明细。 */
                      const rowHead = mark === undefined ? row.accountName : `${row.accountName} · ${mark}`
                      /** 原生 tooltip：抬头，换行后逐类明细（`creditDetailOf` 每类一行）。 */
                      const rowTitle = creditDetail === undefined ? rowHead : `${rowHead}\n${creditDetail}`
                      /** 读屏与键盘都拿不到 `title`：把同一份信息压成一句挂到 `th` 的 `aria-label`。 */
                      const rowWho = creditDetail === undefined ? rowHead : `${rowHead} · ${creditDetail.split('\n').join(' · ')}`
                      const dotColor = accountStateColor(accountStateTone({
                        ...row.excludedBy === undefined ? {} : { excludedBy: row.excludedBy },
                        ...row.probeOutcome === undefined ? {} : { probeOutcome: row.probeOutcome },
                      }))
                      return (
                        <tr
                          key={row.id}
                          className={current ? 'dsm-qoder-composer-panel-row-current' : undefined}
                          title={rowTitle}
                        >
                          <th scope="row" aria-label={rowWho}>
                            <button
                              type="button"
                              className="dsm-qoder-composer-panel-switch"
                              disabled={!canSwitch || switchingId !== undefined || current}
                              aria-label={t('composer.switchTo', { account: row.accountName })}
                              onClick={() => { void switchTo(row.id) }}
                            >
                              <span
                                className="dsm-qoder-composer-panel-dot"
                                style={{ background: dotColor }}
                                aria-hidden="true"
                              />
                              <span className="dsm-qoder-composer-panel-who">
                                {/* 两行文字都可能被**省略/换行**（issue #34）：账号
                                    名有 ellipsis，状态文案换行但窄浮层里也可能被折到
                                    很不好读。两种情况下悬停都该能读到完整原文 ——
                                    尤其中文状态里「（按今日额度窗口推算）」这半句，
                                    它说的是这个时刻**是推算的**、不是上游承诺的。 */}
                                <span className="dsm-qoder-composer-panel-name" title={row.accountName}>{row.accountName}</span>
                                {mark === undefined
                                  ? null
                                  : excluded === undefined
                                    // 「当前选用」是中性/正向信息，不该用告警色。
                                    ? <span className="dsm-qoder-composer-panel-pick">{mark}</span>
                                    : <span className="dsm-qoder-composer-panel-mark" title={mark}>{mark}</span>}
                              </span>
                            </button>
                          </th>
                          <td className="dsm-qoder-composer-panel-num">
                            {row.credits === undefined ? '—' : formatCredits(row.credits)}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
          <div className="dsm-qoder-composer-panel-foot">
            <span>
              {t('composer.lastRefresh')} {displayedAt === undefined ? '—' : formatClock(displayedAt)}
              {/* 数据时刻与 fetch 时刻不是一回事：刷新失败时后者照样往前走，
                  只显示它就会让「旧数字」看起来像新数据。有真实读取时刻时，
                  两者不一致就把数字标成旧的。 */}
              {staleDisplay ? ` · ${t('composer.dataStale')}` : ''}
            </span>
          </div>
          {failed || signedIn?.refreshError !== undefined
            ? <p className="dsm-qoder-composer-panel-error" role="status">{t('composer.refreshFailed')}</p>
            : null}
          {/* 批量探针失败单独一行：它与「积分读不出来」是两件事 —— 读数可能好好的，
              而这次重测没跑起来。用户需要知道圆点为什么还是旧的。 */}
          {testFailed
            ? <p className="dsm-qoder-composer-panel-error" role="status">{t('composer.retestFailed')}</p>
            : null}
          {accountsError === undefined
            ? null
            : <p className="dsm-qoder-composer-panel-error" role="status">{t('composer.creditsUnavailable')}</p>}
        </div>,
        document.body,
      )}
    </span>
  )
}
