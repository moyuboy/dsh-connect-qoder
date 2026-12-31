/**
 * dsh-connect-qoder：为 DeepSeek Harness 提供 Qoder（通义灵码国际/国内）模型
 * 供应商的 Cordis 插件。
 *
 * 设计沿用 dsh-connect-workbuddy（MIT，Copyright (c) 2026 LaoDing）的骨架：
 * 每个区域一条「凭据存储 → 回环 shim → pi-ai 适配器 → registerAdapter /
 * registerConfigurableProviders / registerModelDiscovery」栈，CN 与 Global
 * 双区域并行服务。区别（按 Qoder 上游的现实）：
 *   - 凭据是 Qoder PAT：设置卡片填 `regions.<region>.pat`，环境变量兜底
 *     （QODERCN_PERSONAL_ACCESS_TOKEN / QODER_PERSONAL_ACCESS_TOKEN），并叠加
 *     `$DSH_HOME/.qoder-accounts.<region>.json` vault 的多账号池；
 *   - 聊天直接走 Qoder cosy 网关协议（见 src/upstream.ts），模型目录为网关
 *     model/list 的实时快照（src/catalog.ts）；
 *   - **有** daily check-in（两个区域都有）：CN 直接调 sash 的 campaigns 活动；
 *     国际版额外需要设备风控头（本机 UMID 组件，见 device-risk.ts）。
 *     没有扫码 OAuth
 *     （账号增删走 PAT 粘贴的 accounts 路由），没有桌面临终诊断 / markup 恢复；
 *   - 多账号池「实测优先」：test 批量用各成员凭据探测目标模型，落
 *     `$DSH_HOME/.qoder-pool.<region>.json`；failover 循环在流首字节前按 rankPool
 *     换账号。
 *
 * @module dsh-connect-qoder
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { AdapterRegistrationHandle, DirectoryRegistrationHandle } from '@deepseek-ai/dsh-llm'
import { QoderUpstreamClient } from './upstream.ts'
import { failoverNoticeText, queuedFailoverNoticeText, upstreamDownFailoverNoticeText } from './failover-notice.ts'
import type { QoderUsage, QoderChatDelta, QoderRegion, QoderUpstreamError, UpstreamErrorKind, QoderCampaignFeed } from './upstream.ts'
import { isQoderUpstreamError } from './upstream.ts'
import type { QoderModelInfo } from './catalog.ts'
import { QoderCatalog, fallbackModelInfo, deriveCatalog, initialEnabledKeys, parseUpstreamModel, applyContextBudgets, modelDisplayName, withoutRouters, withoutAbstractModels, withoutForeignRegionModels, mapContextTier, mapContextTiers, migrateContextBudgets } from './catalog.ts'
import { QODER_FALLBACK_MODELS } from './catalog.ts'
import { trustedPriceFactorOf, conversationWeightMultiplierOf, readPromotion, type QoderPromotion } from './promo.ts'
import { defaultOffModelIds, offCapabilityOf, withEffectiveOff } from './off-thinking.ts'
import { imageDefaultFor } from './native-modality.ts'
import { createQoderShim, type QoderShim, type QoderServingAccount } from './shim.ts'
import { createQoderAdapter, type QoderAdapter, QODER_PROVIDERS, QODER_PROVIDER_DISPLAY_NAMES, regionOfProvider } from './adapter.ts'
import type { RetryPolicyConfig } from '@deepseek-ai/dsh-llm'
import { mergePoolProbesInto, probeModel, probeUserMessage, recoveriesOf, redactUpstreamText, type QoderProbeClient, type QoderProbeError } from './probe.ts'
import { creditsOf } from './credit-rules.ts'
import {
  DEFAULT_CREDIT_ALERTS,
  creditLedgerFromSnapshot,
  emptyCreditLedger,
  type QoderCreditAlerts,
  type QoderCreditLedger,
} from './credit-ledger.ts'
import {
  applyCreditStateBalanceSample,
  conversationCreditRefStates,
  createConversationCreditReportCache,
  emptyConversationCreditStore,
  hasRecentPendingConversationEvent,
  hydrateCreditState,
  recordConversationRequestEvent,
  type QoderConversationCreditStore,
  type QoderConversationRefState,
  type QoderCreditState,
  type QoderCreditStateOperation,
} from './conversation-credit.ts'
import {
  registerQoderWebRoutes,
  QoderNoCredentialError,
  type QoderPoolDeps,
  type QoderAccountDeps,
  type QoderAccountEntryLike,
  type QoderAccountValidationDeps,
  type QoderSettingsDeps,
  type QoderTransferDeps,
} from './web-status.ts'
import {
  QODER_SETTINGS_NS,
  QODER_GITHUB_URL,
  QODER_REGIONS,
  QODER_POLL_MINUTES_FIELD,
  QODER_SIDEBAR_PANEL_FIELD,
  pollMinutesOf,
  sidebarPanelEnabledOf,
  unwrapVolatileDeep,
  type QoderWebProbeResult,
  type QoderWebProbeOutcome,
  type QoderWebPoolTestRow,
  type QoderWebPoolCheckinRow,
  type QoderWebCredits,
  type QoderWebCreditHistory,
  type QoderRoundCreditView,
  type QoderWebAccountCredit,
  type QoderWebDedicatedPackage,
  type QoderWebRecovery,
  type QoderWebQuotaExhaustion,
  type QoderCreditPosition,
} from './status-paths.ts'
import { qoderAccountId, maskPat, patFromEnv } from './credentials.ts'
import { QoderAccountStore, type QoderStoredAccount } from './accounts.ts'
import { QODER_CONNECT_VERSION } from './version.ts'
import {
  exclusionOf,
  fallbackCooldownOf,
  pickPoolAccount,
  poolModelOf,
  resolvePoolTarget,
  type QoderPoolCredits,
  type QoderPoolProbe,
  type QoderPoolMember,
  type QoderPoolModel,
  type QoderPoolTarget,
} from './account-pool.ts'
import { readPoolDocument, writePoolDocument, writePoolProbes } from './account-pool-store.ts'
import { testAllAccounts, testOne, POOL_BATCH_GAP_MS, type QoderPoolRunnerDeps } from './account-pool-run.ts'
import {
  AUTO_CHECKIN_IDLE_MS,
  autoCheckinRegions,
  checkinWindowOf,
  emptyAutoCheckinState,
  foldAttempt,
  idleDelayMs,
  isDue,
  latestRefreshAt,
  nextDelayMs,
  pendingTargets,
  stateForWindow,
  summaryForWindow,
  type AutoCheckinState,
  type CheckinWindow,
} from './auto-checkin.ts'
import { readAutoCheckinState, writeAutoCheckinState } from './auto-checkin-store.ts'
import { resolveCredentialRecovery, createAccountUsabilityProbe, type QoderProbeStore } from './credential-recovery.ts'
import { writeHostHeartbeat, clearHostHeartbeat } from './host-heartbeat.ts'
import {
  appendCheckinBatch,
  creditExpiryOf,
  type QoderCheckinBatch,
} from './credit-expiry.ts'

export { QODER_CONNECT_VERSION }
export { QODER_GITHUB_URL }
export { creditsOf } from './credit-rules.ts'

// ---------------------------------------------------------------------------
// 标识与注入
// ---------------------------------------------------------------------------

export const name = 'dsh-connect-qoder'

/** The model registry and settings service required before providers register. */
export const inject = ['llm', 'settings']

/**
 * 积分读（`sash/api/v2/me/usage`）的超时上限。
 *
 * 这个读现在发生在**每次** `/usage` 路由请求上（卡片与 composer 的自动刷新轮询（`pollMinutes`，默认 5 分钟）+
 * 面板打开），所以它不能再无界：上游挂住会把整张卡片与 composer 读数一起挂住。
 */
const USAGE_FETCH_TIMEOUT_MS = 8_000

/**
 * 给一个 promise 加硬超时，超时**按「这次没读到」处理**（resolve undefined），
 * 而不是抛错。
 *
 * 两条理由：
 *   1. `fetchUsage` 先 `ensureSession()` 再带 signal 打 sash，signal 只管得住后半段
 *      —— 会话过期时前半段（jobToken 交换）挂住，signal 还没生效。整体 race 才封得住。
 *   2. 超时必须落到**保旧值**那条分支，而不是 catch 分支：后者会把缓存写成
 *      `usage: undefined`，于是「网络慢」被显示成「没有积分数据」。
 *
 * 迟到的 rejection 要单独吞掉：promise 已经按超时结算之后，它再 reject 就是一次
 * 没人处理的 rejection。
 */
export function withHardTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return new Promise<T | undefined>((resolve, reject) => {
    timer = setTimeout(() => { resolve(undefined) }, timeoutMs)
    // 这条 then 的两个回调就是 rejection 的处理者：超时之后 promise 才失败时，
    // `reject` 对已结算的 promise 是空操作，而 promise 本身始终挂着处理器，
    // 不会变成 unhandled rejection。
    promise.then(resolve, reject)
  }).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

/** The namespace the HOST actually serves this plugin under (workbuddy probe). */
export function settingsNamespaceOf(ctx: unknown): string {
  const id = (ctx as { fiber?: { entry?: { options?: { id?: unknown } } } })?.fiber?.entry?.options?.id
  return typeof id === 'string' && id !== '' ? id : QODER_SETTINGS_NS
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export function asVolatile<T>(schema: z<T>): z<T> {
  if (typeof (schema as unknown as { volatile?: () => z<T> }).volatile === 'function') {
    return (schema as unknown as { volatile: () => z<T> }).volatile()
  }
  return schema
}

/** Unwrap a schemastery volatile's reactive `.get()` into a plain snapshot. */
export function unwrapVolatile<T>(value: T): T {
  if (value !== null && typeof value === 'object' && 'get' in (value as object) && typeof (value as unknown as { get(): unknown }).get === 'function') {
    return (value as unknown as { get(): T }).get()
  }
  return value
}

const modelConfig = z.object({
  key: z.string(),
  displayName: z.string(),
  // 缺席 = 倍率未知（不是 1、也不是免费）；读取端 `modelFromStored` 会归一成 null。
  priceFactor: z.number().required(false),
  contextWindow: z.number(),
  maxOutputTokens: z.number(),
  supportsImages: z.boolean(),
  supportsThinking: z.boolean(),
  canDisableThinking: z.boolean(),
  isDefault: z.boolean(),
  isFree: z.boolean(),
  isNew: z.boolean(),
  /**
   * 该模型声明的思考强度档位（`['xhigh','low','medium']` 之类，已按强度升序）。
   *
   * 必须在这里声明成 `required(false)`，否则思考强度选择器整个不渲染。但**机制
   * 不是「被 zod 剥掉」**（本注释原先这么写，是错的，已由实验更正）：实测
   * schemastery **不剥未声明的键**（`nativeContextWindow` / `maxTokens` 那些都会
   * 原样透传），真正会发生的是**缺席的数组被补成 `[]`**。
   *
   * 于是缺陷链条是：客户端从不写这个字段（0.4.2 已修）→ 落盘缺席 → 解析补 `[]`
   * → 读取端 `modelFromStored` 的判据是 `length > 0` → 档位选择器消失
   * （用户实拍「拉取的思考模式又不见了」「每次保存都会思考强度不见了」）。
   * 也就是说：**声明仍然必需，必需的理由是那三个字段的判据（`length > 0` / 非空串）
   * 与「缺席补 []」之间的落差，而不是剥键。** `contextTiers` 同理。
   */
  thinkingEfforts: z.array(z.string()).required(false),
  defaultThinkingEffort: z.string().required(false),
  contextTiers: z.array(z.number()).required(false),
  /**
   * 上游的活动优惠规则（`promotion`），原样往返。
   *
   * 用 `z.any()` 而不是嵌套 schema，理由只有两条：**不写第二套解析**（上游 snake_case
   * → `QoderPromotion` 的映射只在 `parseQoderPromotion` 里有一份），以及**不让 schema
   * 去「理解」上游文档**——上游字段随活动类型变化，逐个声明等于把上游的形状抄进配置层，
   * 抄漏的那次就会像 `thinkingEfforts` 那样把数据抹掉。
   *
   * 注意它**不等于**「未来新增的键会被保住」：读回时走 `readPromotion` 的白名单重建，
   * 插件不认识的键在那里就丢了（这是有意的——卡片只消费自己声明过的字段）。所以这个
   * 字段的契约是「本插件已知的字段原样往返」，不是「上游文档原样存档」。
   */
  promotion: z.any<QoderPromotion>().required(false),
})

const poolConfig = z.object({
  enabled: z.boolean().default(false),
  targetModelId: z.string().default(''),
  probeInputTokens: z.number().default(0),
  memberAccountIds: z.array(z.string()).default([]),
  /**
   * 用户手动排定的账号优先级（靠前的先用）。
   *
   * 与 `memberAccountIds` **分开**存：那个是成员资格（谁在池里），这个是顺序
   * （先用谁）。合成一个数组会让「取消勾选再勾回来」意外改变优先级，而旧配置
   * 里的那个顺序只是勾选历史，并不表达意图。
   *
   * 空数组 = 完全由 `rankPool` 的积分策略决定（修复前的行为）。
   */
  orderAccountIds: z.array(z.string()).default([]),
  /**
   * 每天在后台自动签到（issue #36）。默认**关闭**。
   *
   * 关着的理由没变：领取是一次真实奖励的领取，属于用户的决定。开着时插件只做
   * 「用户点按钮会做的事」，且先读活动状态、已签到的报 `already` 而不发领取
   * 请求 —— 所以重启、重试、重复定时都不可能领两次。
   *
   * `=== true` 判断（见 `poolPreferencesOf`）：老 profile 里根本没有这个键，而
   * 「宿主答不上来」绝不能变成「开着」—— 这个开关授权的是一次真实写入。
   */
  autoCheckin: z.boolean().default(false),
})

/**
 * 重试预算（issue #24）。**三个 0 都表示「用宿主默认」**。
 *
 * 用 0 而不是 `.optional()` 作缺省：配置界面把三个数字框摆在用户眼前，留空
 * 就是 0；而「0 次重试」是一个真实且有用的选择（彻底关掉原地重试），不能被
 * 当作「未配置」吞掉。所以判据是「值为 0 = 跟随宿主默认」，与「填 0 = 关掉」
 * 分开 —— 后者请填 `maxRetries: -1`？不行，那更绕。
 *
 * 结论：这里只把 **0 当默认**，并把「关掉重试」留给宿主默认里的 `maxRetries`
 * 之外的手段（本版不提供）。理由：把 0 解释成「关」会让**升级用户**的中文
 * 配置（schema 默认 0）一上来就关掉全部重试，那是静默的行为变化。
 */
/**
 * 「上游排队时插件自己等多久」的默认上限（毫秒，issue #29）。
 *
 * 取 60 秒：上游实测申报值多为 30 秒（`queueType: p3`），留一倍余量；再长的
 * 申报值不做截断等待，原样交回宿主决定。
 */
const DEFAULT_QUEUE_WAIT_MS = 60_000

const regionRetryConfig = z.object({
  /** 最多重试几次（0 = 跟随宿主默认）。 */  maxRetries: z.number().step(1).min(0).default(0).description('最多原地重试几次（0 = 跟随宿主默认）'),
  /** 首次退避毫秒（0 = 跟随宿主默认）。 */
  initialDelayMs: z.number().min(0).default(0).description('首次退避毫秒（0 = 跟随宿主默认）'),
  /** 退避上限毫秒（0 = 跟随宿主默认）。 */
  maxDelayMs: z.number().min(0).default(0).description('退避上限毫秒（0 = 跟随宿主默认）'),
  /**
   * 上游说「排队中、等 N 秒再来」时，插件自己在转发层等掉这一次的上限（毫秒，
   * issue #29）。0 = 关掉（把失败原样交给宿主的重试阶梯）。
   *
   * 为什么需要它：宿主的重试阶梯是**递增**的（5s → 10s → 20s → 30s），而上游
   * 申报的等待是定值（实测 30 秒）。于是前两次重试必然短于申报值 —— 现场实测
   * 28 次重试、296 秒白等，且 11 次是在上游说「等 30 秒」后 5 秒内重发的。
   * `pi-ai` 路由又没有 `providerRetryAfterMs` 通道（issue #24 已复核），插件
   * 无法让宿主精确等待，只能在自己这一层等。
   *
   * 默认 60000：覆盖实测的 30 秒申报值并留余量；超过它的申报值不截断等待，
   * 原样交给宿主。
   */
  queueWaitMs: z.number().min(0).default(60_000).description('上游排队时插件自己等待的上限毫秒（0 = 关掉）'),
})

const regionConfig = z.object({
  /** 本区域 PAT。留空读环境变量；env 与 vault 承接连带选择。 */
  pat: z.string().default('').description('Qoder PAT（留空时读取环境变量）'),
  /** 本区域 provider 是否启用；显式 false 才停用（opt-out）。 */
  enabled: z.boolean().default(true),
  /** 用户显式选择的账号 id（'' = 自动：settings → env → vault）。 */
  accountId: z.string().default(''),
  /** 是否在主界面展示积分（composer 面板）；opt-out。 */
  showCreditsInMainUi: z.boolean().default(true),
  /**
   * 是否展示本区域的活动区（上游 campaigns）；**opt-out**。
   *
   * 与上面的积分开关同为区域级偏好，理由也一样：这一块是**读上游**得来的
   * 附加内容，既不是配置也不影响请求。默认开着 —— 签到额度与限时活动本来就是
   * 用户会来这一页看的东西；但它是每区域独立的，因为两只上游下发的活动本来就
   * 不同（国际版签到需要设备风控组件，取不到时那一侧会如实报错）。
   *
   * 判据是 `!== false` 而不是 `=== true`：这是**内容开关**，不是「占用共享座位」
   * 那种必须显式授予的东西（对比 `sidebarPanel`）。没写过 = 保持原样，
   * 升级不能让一页本来有活动的人突然看不见。
   */
  showCampaigns: z.boolean().default(true),
  /**
   * 积分读数放在哪个席位。
   *
   * 两个席位，因为第一个不总是可用：
   *
   *   - `composer` —— 输入框工具栏（`conversation.input.right`），与 shell 自带
   *     控件共享该 list 插槽。它更近、更易扫一眼，且是默认值，所以没主动选过的
   *     人升级后界面不动。
   *   - `stats` —— 输入框卡片下方的常驻栏（`conversation.composer.dock`），
   *     即 shell 渲染「轮次 / tok/s / token / 缓存命中」那一行。那个 list 插槽的
   *     自带占用者单独注册，因此另一个把东西停在输入框那行的第三方插件，无法把
   *     这个读数挤到消失。
   *
   * 参考 dsh-connect-workbuddy 的 issue #62：装了第三方插件后读数从输入框那行
   * 消失，根因是「席位本身」——list 插槽无法保证每个占用者都可见。把席位变成
   * 用户的选择，正是让一个插件的存在不再决定另一个插件的可见性。
   */
  creditPosition: z.union([z.const('composer'), z.const('stats')]).default('composer').description('积分读数的位置："composer" = 输入框工具栏（默认），"stats" = 输入框卡片下方的常驻栏，与 shell 自己的 token 统计同行。若输入框那行被其他插件占用，选 "stats"。'),
  /** 用户勾选的模型 key 集合。 */
  enabledModelKeys: z.array(z.string()).default([]),
  /**
   * 用户**显式**开启图片输入的模型 key 集合。
   *
   * 图像能力只来自这里，绝不从上游的 `is_vl` 平台标记推断——那是**平台**的
   * 声明，不该替本插件下逐模型的能力结论（见 src/native-modality.ts：为什么
   * 不采信、核对表现在按什么键控、结论是从哪来的）。
   * 与 lastCatalog 分开存储，使勾选状态不随目录重写而耦合丢失。
   *
   * **它是白名单，不是追加清单**：列出的才开图，未列出的一律关。所以「用户
   * 把全部勾都取消」与「用户从未保存过」在**数据上**都表现为空数组，而两者的
   * 正确行为相反（前者应保持全关，后者应套用核对表种子）。空集无法区分它们，
   * 因此判据是下面那个显式标记 {@link imageSelectionSaved}，不是 `length > 0`。
   */
  imageModelKeys: z.array(z.string()).default([]),
  /**
   * 用户是否**保存过**图片选择（与集合内容无关）。
   *
   * 存在的唯一理由是把「从未选过」与「选成了空集」分开：`imageModelKeys` 是
   * 白名单，两种情况都是 `[]`，但前者要套核对表种子、后者要尊重「全关」。
   * 靠 `imageModelKeys.length > 0` 推断会把后一种误判成前一种，用户取消全部
   * 勾选后一刷新图又回来了（issue #22 的次因）。
   *
   * 缺省 `false` = 从未保存过（含升级上来的旧配置）：旧配置里 `imageModelKeys`
   * 非空时另有兜底判据，见 `imageSelectionSavedOf`。
   */
  imageSelectionSaved: z.boolean().default(false),
  /** 用户关闭的模型 key 集合（独立于硬性关闭）。 */
  offModelKeys: z.array(z.string()).default([]),
  /** 每个模型的显式上下文预算（必须是模型声明的 tier，否则用原生值）。 */
  contextBudgets: z.dict(z.number()).default({}),
  /**
   * 每个模型保存的思考强度（档位名，如 `low` / `medium` / `xhigh`）。
   *
   * 「设置里选好、之后每个请求自动带上」——与 Qoder 客户端同形态（它的事件
   * 名就叫 `reasoning-effort-changed`）。缺省表示用模型自己声明的默认档。
   * 键是模型 key：不同模型的档位名不统一（Qwen 系 low/medium/xhigh，
   * DeepSeek/GLM 系 low/high/max），所以必须逐模型存。
   */
  thinkingEfforts: z.dict(z.string()).default({}),
  /** 账号池偏好。 */
  pool: poolConfig.default({ enabled: false, targetModelId: '', probeInputTokens: 0, memberAccountIds: [], orderAccountIds: [], autoCheckin: false }),
  /** 积分预警偏好；阈值 0 = 关闭低余额提醒。 */
  creditAlerts: z.object({
    lowBalanceThreshold: z.number().min(0).default(DEFAULT_CREDIT_ALERTS.lowBalanceThreshold),
    expiryReminder: z.boolean().default(DEFAULT_CREDIT_ALERTS.expiryReminder),
  }).default({ ...DEFAULT_CREDIT_ALERTS }),
  /**
   * 重试预算（issue #24）。缺省 = 宿主默认，行为与升级前一致。
   *
   * 为什么要能配：`llm-retry` 的等待阶梯由 provider 自己的策略决定，本插件此前
   * 只传 `resolveRetryPolicy(undefined, …)`（宿主默认 5 次 / 500ms→10s）。上游
   * 报 `10605 / RESOURCE_LIMIT` 的两种形态差很多（瞬时 5 秒 / `queueType:p2`
   * 排队 30 秒），一套固定阶梯不可能同时贴合；而插件又没暴露配置项，用户只能改
   * `node_modules` 里的构建产物 —— 升级即静默还原。
   *
   * 只暴露**三个**数字，不暴露 `mode` / `retryableCodes`：那两个会改变「哪些错误
   * 值得重试」的语义（`always` 甚至会让一个必然失败的请求无限重试），不是「调预算」。
   */
  retry: regionRetryConfig.default({ maxRetries: 0, initialDelayMs: 0, maxDelayMs: 0 }),
  /** 保存的模型目录（卡片“保存”时写入）。 */
  lastCatalog: z.array(modelConfig).default([]),
})

export interface Config {
  regions: Record<string, unknown>
  /**
   * 是否在 DSH 侧边栏放一个 Qoder 面板（行 + 整页）。**默认关闭**。
   *
   * 参考：dsh-connect-workbuddy 的 `Config.sidebarPanel`（PR #188，MIT，
   * Copyright (c) 2026 LaoDing）。
   *
   * 为什么要用户显式打开：这一行占的是 `sidebar.panellist` —— 所有插件共用的
   * 全局侧边栏座位，点开还会接管中央面板。打开它是对用户整个侧边栏的决定，
   * 不是对这张卡片的偏好；「插件」页本来就能看到同一张卡片，所以默认值必须是
   * 「不替用户动侧边栏」。缺席读作关闭（`=== true` 判据见 `status-paths.ts`）。
   */
  sidebarPanel?: boolean
}

export const Config: z<Config> = z.object({
  regions: asVolatile(z.dict(regionConfig).default({}).description('Per-region Qoder settings, keyed cn | global')),
  /**
   * 打上游的自动刷新间隔（分钟），全局一档。
   *
   * 卡片与输入框积分读数共用这一个节奏：它们问的是同一个 `/usage` 路由，宿主侧
   * 本来就把几乎同时到达的读合流成一次上游请求（见下方 usage 读合流），所以两个
   * 表面各配一个间隔只会制造「错开的两次读」，不会省任何请求。
   *
   * 默认 **5**：composer 读数在这个设置存在之前就是 300s，升级不动任何人的屏幕；
   * 卡片此前是 60s，改成 5 分钟是**有意的降频**——卡片上的数字是积分余额，变化
   * 频率以分钟计，60s 一轮换来的只是「早四分钟看到一次几乎不变的数」，代价是每
   * 分钟一次上游往返（两个区域各一）。想要更及时的读数，选 1 分钟即可。
   *
   * 五档枚举而不是自由数字：这是**对上游的请求频率**，手改配置写进一个 0 或负数
   * 会变成每秒打点。`pollMinutesOf` 对任何不在五档里的值退回默认。
   */
  pollMinutes: z.union([
    z.const(1), z.const(5), z.const(10), z.const(30), z.const(60),
  ]).default(5).description('How often the card and the composer credit readout re-read upstream usage, in minutes. One global rhythm: both surfaces ask the same route and the Host coalesces near-simultaneous reads into one upstream call.'),
  // Volatile 的理由与 workbuddy 同名项相同：卡片上的开关写它，而一次完整插件
  // 重载会 dispose 两个 provider 栈、掉光在飞的请求 —— 为「多一行导航」付这个
  // 价格完全不成比例。volatile 之后写入只走 `loader/volatile-update`，
  // 顶层值随即被重新读出（`sidebarPanelEnabledOf` 已解包）。
  sidebarPanel: asVolatile(
    z.boolean()
      .default(false)
      .description('Add a Qoder panel to the DSH sidebar: a nav row that opens the credits / accounts / model catalog as a full page. Off by default — the row claims a global sidebar seat shared by every bundle, and the Plugins page already reaches the same content.'),
  ) as unknown as z<boolean>,
}) as unknown as z<Config>

/**
 * 一份目录是否**声明了**思考档位。
 *
 * 「一个模型都没有档位」有两种完全不同的含义，必须分开：
 * 1. 上游当前没声明（`thinkingEfforts` 字段缺席或为空）—— 那它是「上游没
 *    档位」的诚实答案；
 * 2. 这份目录来自一次没拉到档位的时刻 —— 本机实测 14 个 cn 模型的
 *    `thinkingEfforts` 全是 `[]`，是旧 schema 把字段剥掉时的产物。用它当答案，
 *    卡片就不渲染档位选择器（用户实拍「思考强度有时候有、有时候没有」：点一次
 *    「从 Qoder 刷新」就有，重启后就没）。
 *
 * 两种情况从数据上分不开（空数组与缺席都判「没声明」），要不要重拉由**目录的
 * 来源**决定：调用方只在「本进程还没成功拉到实时目录」时才据此触发重拉（见
 * displayModels）—— 实时目录没档位是上游的诚实答案，重拉多少次都一样。
 *
 * 判据用 `length > 0` 而不是「字段在不在」：旧 schema 留下的是**空数组**而不是
 * 缺席，所以「字段在」恰恰不能作为「声明过」的证据。
 */
export function catalogSnapshotDeclaresEfforts(
  models: readonly { thinkingEfforts?: readonly string[] }[],
): boolean {
  return models.some(model => (model.thinkingEfforts?.length ?? 0) > 0)
}

/**
 * 「手上的目录能不能当档位答案」——**判据与动作打包在一起**。
 *
 * 拆开成两个函数（判据一个、调用处自己判）会留下一条没被测试覆盖的接线：把调用处
 * 变异掉，单测仍然全绿（第一版就是这么自我欺骗的）。这里让规则自己执行动作并
 * 返回结论，于是「动作有没有真的发生」也能被断言。
 *
 * 检测到「一个档位都没声明」时**不改动要服务的模型列表**：模型不能从卡片上
 * 消失，缺的只是档位 —— 后台拉回来之后的下一次读取自然补上。返回 `stale`
 * 标记这次调用有没有触发过拉取。
 */
export function serveSavedCatalog(
  models: readonly QoderModelInfo[],
  onStale: () => void,
): { models: readonly QoderModelInfo[], stale: boolean } {
  if (catalogSnapshotDeclaresEfforts(models)) return { models, stale: false }
  onStale()
  return { models, stale: true }
}

/** 某区域的配置状态（缺省返回空对象）。 */
export function regionStateOf(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): Record<string, unknown> {
  const regions = unwrapVolatile(config.regions) as Record<string, unknown> | undefined
  const stored = regions?.[region]
  if (stored !== undefined && stored !== null && typeof stored === 'object') return stored as Record<string, unknown>
  return {}
}

/** 某区域是否启用（opt-out）。 */
export function regionEnabled(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): boolean {
  const state = regionStateOf(config, region)
  return state.enabled !== false
}

/**
 * 某区域的重试预算 → 宿主的 `RetryPolicyConfig`（issue #24）。
 *
 * 三个值全为 0（schema 默认）时返回 `undefined`：**交给宿主默认**，与升级前
 * 逐字一致。只要有一个非 0 就成对补齐 —— 宿主的 `resolveBackoff` 要求
 * `initialDelayMs <= maxDelayMs` 且都为正数，所以缺失的一侧用另一侧/默认填，
 * 而不是原样把 0 递进去（那会直接抛）。
 *
 * `mode` 恒为 `normal`（只重试宿主的可重试码）：`always` 会让一个必然失败的
 * 请求无限重试，那不是「调预算」，所以本版不暴露。
 */
export function retryPolicyOf(
  config: { regions?: Record<string, unknown> | null },
  region: QoderRegion,
): RetryPolicyConfig | undefined {
  const state = regionStateOf(config, region)
  const raw = (state.retry ?? {}) as Record<string, unknown>
  const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
  const maxRetries = num(raw.maxRetries)
  const initialDelayMs = num(raw.initialDelayMs)
  const maxDelayMs = num(raw.maxDelayMs)
  if (maxRetries === 0 && initialDelayMs === 0 && maxDelayMs === 0) return undefined

  // 补齐规则：给定的一侧优先；都缺就用宿主默认量级，且保证 initial <= max。
  const initial = initialDelayMs > 0 ? initialDelayMs : Math.min(500, maxDelayMs > 0 ? maxDelayMs : 500)
  const max = maxDelayMs > 0 ? maxDelayMs : Math.max(initial, 10_000)
  return {
    mode: 'normal',
    ...maxRetries > 0 ? { maxRetries } : {},
    backoff: { initialDelayMs: Math.min(initial, max), maxDelayMs: max },
  }
}

/**
 * 某区域「上游排队时插件自己等多久」的上限（毫秒，issue #29）。
 *
 * 返回 `undefined` 表示关掉（0）：失败原样交给宿主的重试阶梯。本地读取而不是
 * 依赖 schema 默认值 —— 这样在设置存在之前写下的配置读出来是「关」还是「60 秒」
 * 由这里一句话决定，不随 schema 默认值漂移。
 *
 * 为什么默认开着：宿主的阶梯前两次一定短于上游申报的 30 秒（见 issue #29 的
 * 28 次重试实测），不在这层等掉就等于每次都在对方说「别来」的窗口里敲门。
 */
export function queueWaitMsOf(
  config: { regions?: Record<string, unknown> | null },
  region: QoderRegion,
): number | undefined {
  const state = regionStateOf(config, region)
  const raw = (state.retry ?? {}) as Record<string, unknown>
  const value = raw.queueWaitMs
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value > 0 ? value : undefined
  }
  return DEFAULT_QUEUE_WAIT_MS
}

/** 某区域是否在主界面显示积分（opt-out）。 */
function regionCreditsShown(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): boolean {
  const state = regionStateOf(config, region)
  return state.showCreditsInMainUi !== false
}

/**
 * 某区域是否展示活动区（opt-out）。
 *
 * 与 {@link regionCreditsShown} 同一条判据、同一种本地读取：这样在设置存在之前
 * 写下的配置读出来是「显示」—— 活动区当时就在，升级不该让它消失。
 */
function regionCampaignsShown(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): boolean {
  const state = regionStateOf(config, region)
  return state.showCampaigns !== false
}

/**
 * 某区域的积分读数放在哪个席位。
 *
 * 本地读取而不是依赖 schema 默认值：这样在设置存在之前写下的配置读出来是
 * `composer` —— 当时唯一的席位 —— 所以升级不会移动屏幕上的任何东西。
 */
function creditPosition(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): QoderCreditPosition {
  const state = regionStateOf(config, region)
  return state.creditPosition === 'stats' ? 'stats' : 'composer'
}

/** 某区域的积分消耗/低余额预警设置（本地读取，缺省不开启低余额阈值）。 */
export function creditAlertsOf(
  config: { regions?: Record<string, unknown> | null },
  region: QoderRegion,
): QoderCreditAlerts {
  const state = regionStateOf(config, region)
  const raw = (state.creditAlerts ?? {}) as Record<string, unknown>
  const threshold = raw.lowBalanceThreshold
  return {
    lowBalanceThreshold: typeof threshold === 'number' && Number.isFinite(threshold) && threshold > 0
      ? Math.floor(threshold)
      : 0,
    expiryReminder: raw.expiryReminder !== false,
  }
}

/** 某区域是否配置了凭据（设置 PAT 或环境变量其一）。 */
export function regionHasCredential(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): boolean {
  const state = regionStateOf(config, region)
  const pat = typeof state.pat === 'string' ? state.pat.trim() : ''
  if (pat !== '') return true
  return patFromEnv(region) !== undefined
}

/** 某区域显式选择的账号 id（undefined = 自动）。 */
function selectedAccountId(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): string | undefined {
  const state = regionStateOf(config, region)
  const id = state.accountId
  return typeof id === 'string' && id !== '' ? id : undefined
}

/** 某区域保存的 contextBudgets（过档位改写表：旧存档的 400K 读回即 500K）。 */
function contextBudgetsOf(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): Record<string, number> {
  const state = regionStateOf(config, region)
  const raw = state.contextBudgets
  if (raw === null || raw === undefined || typeof raw !== 'object') return {}
  const out: Record<string, number> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
  }
  return migrateContextBudgets(out)
}

/** 某区域保存的 offModelKeys。 */
function offModelKeysOf(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): readonly string[] {
  const state = regionStateOf(config, region)
  return Array.isArray(state.offModelKeys) ? (state.offModelKeys as string[]) : []
}

/** 某区域保存的逐模型思考强度（模型 key → 档位名）。 */
function thinkingEffortsOf(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): Record<string, string> {
  const state = regionStateOf(config, region)
  const raw = state.thinkingEfforts
  if (raw === null || raw === undefined || typeof raw !== 'object') return {}
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' && value !== '') out[key] = value
  }
  return out
}

/** 某区域保存的 imageModelKeys（用户显式开启图片输入的模型）。 */
function imageModelKeysOf(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): readonly string[] {
  const state = regionStateOf(config, region)
  return Array.isArray(state.imageModelKeys) ? (state.imageModelKeys as string[]) : []
}

/**
 * 用户是否**保存过**图片选择（决定要不要套核对表种子）。
 *
 * 主判据是显式标记 `imageSelectionSaved`（见配置 schema 里那段：空集既是
 * 「从未选过」也是「选成空集」，只有标记能把它们分开）。
 *
 * 旧配置兜底：`imageSelectionSaved` 是本版新增的键，升级上来的配置里没有它。
 * 那种配置只要有**非空**的 `imageModelKeys`，就说明用户当时确实保存过选择
 * （旧代码只会在保存时写这个集合），按「已保存」处理；空集则无从判断，按
 * 「从未保存」套种子——这正是升级前的行为，不倒退。
 */
function imageSelectionSavedOf(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): boolean {
  const state = regionStateOf(config, region)
  if (state.imageSelectionSaved === true) return true
  return imageModelKeysOf(config, region).length > 0
}

/**
 * 把用户的**显式**图片 opt-in 盖印到模型列表上——这是 `supportsImages`
 * 在运行时的**唯一**来源，上游的 `is_vl` 平台标记一律不采信。
 *
 * 与 workbuddy 的 `withImageSelection` 同构：所有运行时目录路径（启动种子、
 * 刷新、保存）都经过它，保证同一模型在三条路径上得到一致的图像能力答案。
 * 用户从未保存过时，用 `imageDefaultFor` 的核对表结论作种子，使首次打开就能
 * 显示正确默认，而不必先保存一次。
 *
 * `seeded` 的含义是「用户保存过选择」，由 {@link imageSelectionSavedOf} 判定，
 * **不是** `images.size > 0`：那是把「白名单为空」当成「没选过」，于是用户把
 * 勾全部取消后一刷新，种子又把图全打开了（issue #22 的次因）。
 *
 * `model.key` 与 `model.displayName` 都要交给查表：核对表的主键是内部短 id、
 * 厂商名是别名键，两个候选键覆盖两种来源（旧存档与外部选择器只拿得到显示名）。
 * issue #22 的主因就是这里只传了一个键、而表的键形与它不同，于是每次都查不中。
 */
function withImageSelection(
  models: QoderModelInfo[],
  images: ReadonlySet<string>,
  seeded: boolean,
): QoderModelInfo[] {
  return models.map(model => ({
    ...model,
    supportsImages: images.has(model.key)
      ? true
      : seeded
        ? false
        : imageDefaultFor({
            id: model.key,
            name: model.displayName,
            ...(model.supportsImages === undefined ? {} : { supportsImages: model.supportsImages }),
          }),
  }))
}

/**
 * 把用户保存的「可关闭思考」选择盖印到运行时目录上。
 *
 * 上游声明的 `canDisableThinking` 并不可全信（见 src/off-thinking.ts）。运行时
 * 适配器只读模型自报的该字段，所以必须在此之前把校正后的答案写上去。用户尚未
 * 保存过（选择为空）时用 `defaultOffModelIds` 作为种子——只对上游显式声明可关闭、
 * 且不在已知拒绝集里的模型提供 off。
 */
function stampOffSelection(
  config: { regions?: Record<string, unknown> | null },
  region: QoderRegion,
  models: QoderModelInfo[],
): QoderModelInfo[] {
  const saved = new Set(offModelKeysOf(config, region))
  const selection = saved.size > 0
    ? saved
    : new Set(defaultOffModelIds(models.map(offCapabilityOf)))
  return withEffectiveOff(models, selection)
}

/**
 * 目录里**用户能看见的那部分**：两条读点判据合在一处。
 *
 * 拆成两条判据而不是一条，是因为理由不同（见 `catalog.ts` 的两处注释）：
 *
 *   1. `withoutAbstractModels` —— 那几行只有一个抽象形容词，看不出背后是谁；
 *   2. `withoutForeignRegionModels` —— 国内版上游**根本没有**这几条，
 *      列出来是一个点下去就失败的选项。
 *
 * 合在一个函数里是为了「所有读点用同一份判定」：此前两处调用点各自写一遍，
 * 加第二条判据时必然漏掉一处（issue #37 之后的真实风险 —— 兜底目录两个区域
 * 共用，漏掉的那处会把 `Sonus` 摆到国内版用户面前）。
 */
function visibleModels(models: QoderModelInfo[], region: QoderRegion): QoderModelInfo[] {
  return withoutAbstractModels(withoutForeignRegionModels(models, region), region)
}

/**
 * 把用户的两项显式选择（图片输入、可关闭思考）盖印到运行时目录上。
 *
 * 两者机制相同：上游声明不可全信，用户的选择是唯一权威；未保存过时用核对表/
 * 内置规则作种子。合在一处便于所有运行时目录路径（启动、刷新、保存）一次盖齐，
 * 避免漏盖导致「某条路径上模型能力与另一条不一致」。
 */
function stampRuntimeCatalog(
  config: { regions?: Record<string, unknown> | null },
  region: QoderRegion,
  models: QoderModelInfo[],
): QoderModelInfo[] {
  // **那两条「不该出现」的判据在这里再去掉一次。**
  //
  // 上游 `configuredModels` 已经过滤过（它管的是「这次配什么」），这一处管的是
  // 「装进运行时目录的东西」。两者不是重复：`stampRuntimeCatalog` 是
  // `catalog.set()`（运行时目录）与 `cardCatalog` 的**唯一共同入口**，而
  // `configuredModels` 只覆盖 `applySelection` 那条路。`refreshRegionCatalog`
  // （点「刷新模型」走的路径）直接调 `stampRuntimeCatalog`，不经过
  // `configuredModels` —— 停掉这一处之后那条路径仍会把抽象条目装回去。
  //
  // 放在这里的好处是三处同时生效：模型选择器（运行时目录）、卡片
  // （`cardCatalog`）与池视图（读卡片那份），不会出现「卡片里没了、选择器里
  // 还在」的半截状态。
  const visible = visibleModels(models, region)
  const images = new Set(imageModelKeysOf(config, region))
  const withImages = withImageSelection(visible, images, imageSelectionSavedOf(config, region))
  return stampOffSelection(config, region, withImages)
}

/** 某区域保存的 enabledModelKeys。 */
function enabledModelKeysOf(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): readonly string[] {
  const state = regionStateOf(config, region)
  return Array.isArray(state.enabledModelKeys) ? (state.enabledModelKeys as string[]) : []
}

/** 某区域保存的 pool 偏好。 */
function poolPreferencesOf(config: { regions?: Record<string, unknown> | null }, region: QoderRegion): {
  enabled: boolean
  targetModelId: string
  probeInputTokens: number
  memberAccountIds: readonly string[]
  orderAccountIds: readonly string[]
  /**
   * 用户是否要求插件每天自己签到（issue #36）。
   *
   * 形状与 schema 一致：这里恒给布尔，而**判据是 `=== true`** —— 老 profile 里
   * 根本没有这个键，缺席必须读成「关」，因为这个开关授权的是一次真实领取。
   */
  autoCheckin: boolean
} {
  const state = regionStateOf(config, region)
  const raw = (state.pool ?? {}) as Record<string, unknown>
  return {
    enabled: raw.enabled === true,
    targetModelId: typeof raw.targetModelId === 'string' ? raw.targetModelId : '',
    probeInputTokens: typeof raw.probeInputTokens === 'number' ? raw.probeInputTokens : 0,
    memberAccountIds: Array.isArray(raw.memberAccountIds) ? (raw.memberAccountIds as string[]) : [],
    orderAccountIds: Array.isArray(raw.orderAccountIds) ? (raw.orderAccountIds as string[]) : [],
    autoCheckin: raw.autoCheckin === true,
  }
}

/** 把保存的目录条目解析为模型信息（历史兼容）。 */
export function modelFromStored(raw: Record<string, unknown>): QoderModelInfo | undefined {
  if (typeof raw.key !== 'string' || typeof raw.displayName !== 'string') return undefined
  // 活动规则：落盘形状就是解析后的 camelCase，读回只做校验。校验不过时当作
  // 「这条目录条目没有活动」——这比带着一份读不懂的规则去判定要好。
  const promotion = readPromotion(raw.promotion)
  const isFree = raw.isFree === true
  return {
    key: raw.key,
    displayName: raw.displayName,
    // 与实时目录 / 兜底目录同一契约：明确免费固定 0；付费只接受有限非负原始值，
    // 缺失/非法保持 null（未知），绝不默认成 1。
    priceFactor: isFree ? 0 : trustedPriceFactorOf(raw.priceFactor),
    // 存档里的 contextWindow 是保存那一刻的生效窗口（可能正是被改写的 400K 档），
    // 读回同样过改写表，否则旧快照会在实时目录缺席时把 400K 又显示回来。
    contextWindow: typeof raw.contextWindow === 'number' ? mapContextTier(raw.contextWindow) : 200_000,
    maxOutputTokens: typeof raw.maxOutputTokens === 'number' ? raw.maxOutputTokens : 32_768,
    supportsImages: raw.supportsImages === true,
    supportsThinking: raw.supportsThinking === true,
    canDisableThinking: raw.canDisableThinking === true,
    isDefault: raw.isDefault === true,
    isFree,
    isNew: raw.isNew === true,
    ...Array.isArray(raw.contextTiers) ? { contextTiers: mapContextTiers((raw.contextTiers as unknown[]).filter((v): v is number => typeof v === 'number')) } : {},
    // 思考强度档位：从保存的目录里读回来，否则重启后模型行不再显示档位选择器。
    ...Array.isArray(raw.thinkingEfforts) && raw.thinkingEfforts.length > 0
      ? { thinkingEfforts: (raw.thinkingEfforts as unknown[]).filter((v): v is string => typeof v === 'string') }
      : {},
    ...typeof raw.defaultThinkingEffort === 'string' && raw.defaultThinkingEffort !== ''
      ? { defaultThinkingEffort: raw.defaultThinkingEffort }
      : {},
    // 活动规则：落盘形状就是解析后的 camelCase，读回只做校验（见上）。
    ...promotion === undefined ? {} : { promotion },
  }
}

/** 某区域当前应展示的目录（保存 → 运行期 → fallback）。 */
function configuredModels(
  config: { regions?: Record<string, unknown> | null },
  region: QoderRegion,
  live: QoderModelInfo[],
): QoderModelInfo[] {
  const state = regionStateOf(config, region)
  const saved = state.lastCatalog
  if (Array.isArray(saved) && saved.length > 0) {
    const parsed = saved
      .map(item => modelFromStored((item ?? {}) as Record<string, unknown>))
      .filter((m): m is QoderModelInfo => m !== undefined)
    // 旧存档里的 `auto` 路由器在读点去掉（写点已由 `fetchModels` 拦下）。
    // 刻意不迁移存档本身：存档保持上次刷新写下的原样，加载时不悄悄改写用户数据。
    //
    // 那几个「不该出现」的条目（Fast / Ultimate / Efficient，以及国内版没有的
    // Sonus / Cantus）同样在读点去掉 —— 它们可能已经在别人的存档里，也可能来自
    // 两个区域共用的兜底表。判定与 `stampRuntimeCatalog` 用同一个 `visibleModels`。
    const models = visibleModels(withoutRouters(parsed), region)
    if (models.length > 0) return models
  }
  const fallback = visibleModels(QODER_FALLBACK_MODELS.map(fallbackModelInfo), region)
  return live.length > 0 ? visibleModels(live, region) : fallback
}

/**
 * 专属积分列表（新形状，`remain` / `size` / `counted`）。
 *
 * 口径与 `credit-rules.ts` 的 `creditsOf` 完全一致：Qwen 系专属积分计入合计、
 * 其余只展示（`counted: false`）；不再像旧版那样把 QBot 包整个从列表里隐藏 ——
 * 它在界面里单独一行并标「不计入合计」，而不是从读数里消失。
 *
 * 保留这个导出名只为兼容既有调用方；新代码直接读 `creditsOf(usage).dedicatedPackages`。
 */
export function dedicatedPackagesOf(usage: QoderUsage): QoderWebDedicatedPackage[] {
  return [...(creditsOf(usage).dedicatedPackages ?? [])]
}

/**
 * 把签到批次的到期推算并进积分视图。
 *
 * 分成两步（而不是把批次塞进 `creditsOf`）的理由：`creditsOf` 是纯的、只吃
 * 一次 usage 报文；批次是**另一份状态**，进程重启后才需要落盘。分开之后，
 * 「没有批次」是一个自然状态（新装的插件、从没签到过），而不是一种要特判的错误。
 */
export function creditsWithExpiry(
  credits: QoderWebCredits,
  batches: readonly QoderCheckinBatch[],
  nowMs: number = Date.now(),
): QoderWebCredits {
  const expiry = creditExpiryOf(batches, nowMs)
  return {
    ...credits,
    expiringSoon: expiry.expiringAmount,
    ...(expiry.nearestExpiryMs === undefined ? {} : { nearestExpiryMs: expiry.nearestExpiryMs }),
  }
}

interface QoderRegionStack {
  upstream: QoderUpstreamClient
  catalog: QoderCatalog
  shim: QoderShim
  store: QoderAccountStore
  probeClient: QoderProbeClient
  adapter?: QoderAdapter
  /** Runtime probe store (batch tests + live failures), mirrors the disk store. */
  poolRuntime: Record<string, QoderPoolProbe>
  /**
   * 已经对用户播报过的换号事实（见 `shouldAnnounceFailoverOnce`）。
   *
   * 有界：只在「同一件事重复发生」时增长，条目上限见
   * `FAILOVER_ANNOUNCE_MAX_ENTRIES`，且账号一旦不再被排除就被清掉——上游恢复
   * 后必须能重新说一次，否则「今天说过」会变成「永远不再说」。
   */
  announcedFailovers: Map<string, number>
}

/**
 * 换号播报去重的条目上限。
 *
 * 真实的键只有「失败账号 × 失败种类 × 接管账号」的组合，数量个位数；上限只是
 * 防止某个病态上游把两种 kind 交替着发、把 Map 撑大。超出时淘汰最久没用的
 * 那条 —— 淘汰只可能让用户**多看**一条，不会让一条该看的提示消失。
 */
const FAILOVER_ANNOUNCE_MAX_ENTRIES = 32

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

export function apply(ctx: Context, config: Config): void {
  const settingsNs = settingsNamespaceOf(ctx)
  const log = (message: string): void => ctx.logger.warn(`dsh-connect-qoder: ${message}`)
  let stopped = false

  const stacks = {} as Record<QoderRegion, QoderRegionStack>
  /**
   * 每区域最近一次**上游明说**的额度耗尽（`liveQuotaExhaustion` 的落点）。
   *
   * 与 `stacks[].poolRuntime` 分开存：那份按账号、服务于池的换号决策；这份按
   * 区域、只服务于 UI——usage 路由把它带进文档，卡片显示「最近一次」。进程内
   * 状态（重启即清）：它说的是「上游最近一次说过」，不是「现在仍然耗尽」，
   * 事实性由时间戳保证，不需要落盘承诺。
   */
  const quotaExhaustionByRegion: Partial<Record<QoderRegion, QoderWebQuotaExhaustion>> = {}
  const usageCache: Partial<Record<QoderRegion, {
    usage: QoderUsage | undefined
    atMs: number
    error?: string
    /**
     * 上一次**重读**失败了，但 `usage` 快照完好。路由把它映射成文档的
     * `refreshError` 覆盖层，卡片据此说「刷新失败了，显示的是上次数据」。
     */
    staleError?: string
    /** 这份读数归属于哪个账号与哪一组选择身份。 */
    accountId: string
    selectionId: string
    sourcesKey: string
    generation: number
  }>> = {}
  const registration: Record<QoderRegion, { adapter?: AdapterRegistrationHandle, directory?: DirectoryRegistrationHandle }> = { cn: {}, global: {} }
  /**
   * 今日签到状态快照（区域 → 成员 id → 是否已领）。签到批次回写、成员表读取。
   * 进程内即可：它描述的是「今天」，重启后由下一次签到重新写入。
   */
  const checkinState: Record<QoderRegion, Record<string, boolean>> = { cn: {}, global: {} }
  /**
   * 每区域的签到快照：每个成员「是否已领」+「下一窗何时刷新」（epoch 毫秒，
   * 来自上游活动行的 `endAt`）。
   *
   * 为什么不能只留 `checkinState` 那个布尔表：「已领取」这句话离开「还有多久
   * 刷新」是不完整的 —— 领取不是「今天到此为止」，只是这一窗从 `CLAIMABLE`
   * 变成 `CLAIMED`，下一窗什么时候开上游早就写在 `endAt` 里了（实测活动窗是
   * 当天 10:00 → 次日 09:59 UTC+8）。用户实拍里官网页面上那个 `09:22:23`
   * 就是这个 `endAt − 当前时间`。
   *
   * 同样只在进程内：它描述的是「今天」，重启后由下一次签到重新写入。
   */
  const checkinSnapshots: Record<QoderRegion, Record<string, { claimed: boolean, refreshAtMs?: number }>> = { cn: {}, global: {} }

  /**
   * 每区域、每账号的**签到积分批次**（issue #31 建议 3）。
   *
   * 上游只在活动里给过 `validity.days`（30 天），`checkinSnapshots` 里没有
   * 「什么时候领的」，所以算不出「这批 100 分什么时候作废」。这里补上
   * `claimAtMs`（领取那一刻，本地记）与数额，由 `credit-expiry.ts` 按 FIFO
   * 记账、按**悲观上界**显示。
   *
   * 与 `checkinSnapshots` 不同的是它**会落盘**：积分是有寿命的资产，进程重启
   * 不该让「手上还有 100 分、30 天后过期」变成「不知道什么时候过期」。
   */
  const creditBatches: Record<QoderRegion, Record<string, QoderCheckinBatch[]>> = { cn: {}, global: {} }

  /**
   * 每区域、每账号**落过盘**的当日窗口结束时刻（issue #32 第三条）。
   *
   * 进程内快照 `checkinSnapshots` 一重启就没了，而 code 110 的 30 分钟兜底恰恰
   * 只在「窗口时刻不知道」时生效 —— 于是兜底从「几乎不生效」变成「经常生效」。
   * 这份是从 `$DSH_HOME/.qoder-pool.<region>.json` 的 `windows` 键读回来的。
   */
  const persistedWindows: Record<QoderRegion, Record<string, number>> = { cn: {}, global: {} }

  /**
   * 正在飞的批量动作（签到或测试）已处理完的那几行，按区域一个槽位。
   *
   * 为什么要它：两种批量都是**串行**的真实请求（一池六个号就是几分钟）。此前
   * 卡片只能等整个响应回来才一次性写活动日志，于是六行日志盖上**同一个时刻**
   * 落在一起（用户实拍：全是 05:44:54）——那几分钟里日志是空的，看起来跟卡死
   * 没有区别。现在每处理完一个账号就往这里追加一行（带完成时刻），卡片用
   * `action=progress` 每秒读一次，逐条落行、时间也是真的。
   *
   * 两个动作共用一把锁，所以不需要区分并发；批次结束即清空——完整结果本来就在
   * 响应里，这个槽位只服务「在飞期间」。
   */
  const poolBatches: Partial<Record<QoderRegion, {
    id: string
    action: 'checkin' | 'test'
    done: Array<{ atMs: number, row: QoderWebPoolTestRow | QoderWebPoolCheckinRow }>
  }>> = {}
  let poolBatchSeq = 0

  /**
   * 开一批，返回它的 id。
   *
   * 此前 `endPoolBatch(region)` 是裸 `delete`，而单账号测试不 `begin` 却照样在
   * `finally` 里调它 —— 一次行内测试就能把并行的批量测试、或后台签到正在累积的
   * 进度清掉；反过来，批量收尾也会清掉签到的那一槽。
   */
  function beginPoolBatch(region: QoderRegion, action: 'checkin' | 'test'): string {
    const id = `${action}-${++poolBatchSeq}`
    poolBatches[region] = { id, action, done: [] }
    return id
  }

  /** 只有还占着这一槽的那一批才能追加一行；别的批次（或空槽）是 no-op。 */
  function recordPoolBatchRow(
    region: QoderRegion,
    batchId: string,
    row: QoderWebPoolTestRow | QoderWebPoolCheckinRow,
  ): void {
    const batch = poolBatches[region]
    if (batch === undefined || batch.id !== batchId) return
    batch.done.push({ atMs: Date.now(), row })
  }

  /** 结束**自己的**那一批；结束别人那批（或已经结束的）是 no-op。 */
  function endPoolBatch(region: QoderRegion, batchId: string): void {
    const batch = poolBatches[region]
    if (batch === undefined || batch.id !== batchId) return
    delete poolBatches[region]
  }

  /**
   * 每区域最近一次**实时**拉到的完整目录（含上游声明的思考档位），未过滤。
   *
   * 为什么要单独存：`stacks[region].catalog` 装的是**过滤后**（只含勾选模型）
   * 的运行时目录，卡片不能用它；而保存的 `lastCatalog` 可能是**旧快照**，
   * 上游新声明的思考档位会缺失（用户实拍「还是没有思考强度」——即使刚刚
   * 「从 Qoder 刷新」成功过，卡片读的仍是那份没有档位的旧快照）。
   * 实时目录优先于保存快照，才能反映上游当前声明了什么。
   */
  const fullCatalog: Record<QoderRegion, readonly QoderModelInfo[]> = { cn: [], global: [] }

  /**
   * 每区域**完整**的（未勾选过滤的）目录，由 `applySelection` / `refreshRegionCatalog`
   * 写入 —— 卡片在「本进程还没成功拉到实时目录」时的兜底。
   *
   * 为什么不能退回运行时目录（issue #33）：运行时目录被 `deriveCatalog` 按勾选裁过，
   * 用它兜底会让「未勾选的模型从卡片上消失」，而这正是 `displayModels` 的注释里
   * 说要避免的那件事 —— 注释与实现自相矛盾。更关键的是，池的目标解析（以及测试
   * 路由）读的就是 `displayModels`：兜底一旦是被裁的那份，用户「手选了一个没勾的
   * 模型」或「自动档唯一的免费模型没被勾」就会在**冷启动、首次实时拉取失败**这个
   * 窗口里解不出目标，症状与 issue #33 一模一样。
   */
  const cardCatalog: Record<QoderRegion, readonly QoderModelInfo[]> = { cn: [], global: [] }

/**
 * 卡片展示用的模型列表（workbuddy 的 `displayModels` 同规）。
 *
 * 与运行时目录（`stacks[region].catalog`）的区别只有一条，但它是关键：
 * **运行时目录只含用户勾选的模型**（DSH 的选择器读它），而卡片必须看到**完整
 * 目录**，否则未勾选的模型根本不出现在卡片里，用户再也勾不上它们。
 *
 * 实时目录（`fullCatalog`）优先于运行时目录：实时目录反映上游**当前**声明了
 * 什么（含思考档位），而运行时目录是启动时由保存的 lastCatalog 装配的 ——
 * 那是上一次保存时的旧快照（issue #32 的教训：保存槽位丢了目录时必须显示
 * 实时目录，否则卡片会把用户正在用的模型报成「已下架」）。
 *
 * 「思考强度有时候有、有时候没有」（用户实拍）的机制也在这条读路径上：
 * `fullCatalog` 是纯内存的、只在启动时拉一次；启动那次失败的话，卡片每次
 * 读到的都是启动装配的旧快照 —— 一个档位都没有，直到用户手动点一次
 * 「从 Qoder 刷新」。所以读到「本进程还没成功拉过实时目录 + 手上的目录一个
 * 档位都没声明」时，**触发一次后台重拉**（fire-and-forget，见
 * ensureCatalogRefresh）并且**继续服务手上的目录** —— 模型不能从卡片上消失，
 * 缺的只是档位，拉回来之后下一次读取自然补上。
 */
function displayModels(region: QoderRegion): readonly QoderModelInfo[] {
  const full = fullCatalog[region]
  // 兜底顺序：实时目录 → `applySelection` 写下的完整目录 → 运行时目录。
  // 第三档只是最后一道保险（理论上 `applySelection` 在装配时就写过一次）：
  // 它可能被裁过，但「有一份能显示的目录」仍好过空表。
  const live = full.length > 0
    ? full
    : cardCatalog[region].length > 0 ? cardCatalog[region] : stacks[region].catalog.current()
  if (full.length === 0) {
    // 判据与动作打包在 serveSavedCatalog 里（空档位目录 → 触发一次拉取）。
    // 只在还没有实时目录时判：真拉到的目录没档位是上游的诚实答案，再判就是
    // 白白在读路径上打网络。
    serveSavedCatalog(live, () => { ensureCatalogRefresh(region) })
  }
  // catalog 构造时种了静态兜底列表、`set()` 拒绝空数组，live 恒非空，
  // 不需要再垫一层空兜底。
  return live
}

  /**
   * 幂等地触发一次该区域的目录拉取（**不等待**）。
   *
   * 为什么不等待：`displayModels` 是**读**路径，被 `/usage` 路由同步调用；在里面
   * await 网络会让「卡片读一次快照」这个纯读动作每次都等一次上游。改为
   * fire-and-forget + 在飞标记去重，拉取完成后下一次读取自然拿到新目录。
   *
   * 为什么需要它：目录此前**只在启动时拉一次**（`refreshModels`），而 `fullCatalog`
   * 是纯内存的。于是「思考强度」在重启后必然退化成那份空快照 —— 除非用户恰好
   * 去点一次「从 Qoder 刷新」。有没有点过刷新、以及进程活多久，就是「有时候有、
   * 有时候没有」的全部来源。
   */
  const catalogRefreshInFlight: Partial<Record<QoderRegion, boolean>> = {}
  const ensureCatalogRefresh = (region: QoderRegion): void => {
    if (catalogRefreshInFlight[region] === true) return
    catalogRefreshInFlight[region] = true
    // 不 await：读路径不能被网络拖住。
    refreshModels(region).finally(() => { catalogRefreshInFlight[region] = false })
  }

  let invalidateCatalog = (): void => {}

  /**
   * 一个区域此刻的探针运行态 —— **唯一真源**（`stacks[region].poolRuntime`）。
   *
   * 此前这里有两份引用：`apply` 里的闭包变量与 `stacks[region].poolRuntime`。
   * 实时失败写闭包，手动测试却整体替换 stack 上那一份，替换之后两者指向不同
   * 对象：刚被上游拒掉的账号仍在排名里，已经恢复的账号又被旧记录挡住。现在
   * 只保留 stack 上那一个，读写一律经过这两个函数。
   */
  function poolProbesOf(region: QoderRegion): Record<string, QoderPoolProbe> {
    const stack = stacks[region]
    return stack === undefined ? {} : stack.poolRuntime
  }

  /**
   * 把一批探针合并进该区域的运行态，返回**真正被采纳**的那部分。
   * 合并规则见 `mergePoolProbesInto`（观测时间不倒退）；原地改对象。
   */
  function mergePoolProbes(
    region: QoderRegion,
    patch: Readonly<Record<string, QoderPoolProbe | undefined>>,
  ): Record<string, QoderPoolProbe> {
    const stack = stacks[region]
    if (stack === undefined) return {}
    const current = stack.poolRuntime
    const previous: Record<string, QoderPoolProbe | undefined> = {}
    for (const accountId of Object.keys(patch)) previous[accountId] = current[accountId]
    const applied = mergePoolProbesInto(current, patch)
    /**
     * 一次真实的**恢复**（被排除 → 可用）要清掉该账号的播报登记，下一次再以
     * 同样原因失败时还能再说一次。目标模型取自保存的那一个（不调 `poolTargetOf`，
     * 它会为了补档位触发一次目录重拉）；用户没手选模型时传 undefined。
     */
    try {
      const modelId = poolPreferencesOf(config, region).targetModelId || undefined
      for (const accountId of recoveriesOf(previous, applied, Date.now(), modelId)) {
        clearAnnouncedFailoversFrom(stack.announcedFailovers, accountId)
      }
    } catch { /* 恢复清理不该影响探针落地 */ }
    return applied
  }

  // 每个区域：上游客户端 + 回环 shim + vault store + 池运行期。
  for (const region of QODER_REGIONS) {
    const upstream = new QoderUpstreamClient(region, { logger: log })
    const catalog = new QoderCatalog(QODER_FALLBACK_MODELS.map(fallbackModelInfo))
    const store = new QoderAccountStore(region)
    // 开屏的磁盘读数**合并**进已有的运行期记录，而不是整个替换：`probeThrough`
    // 等在 `apply` 期间就已经在跑，它们写的探针若被这次替换覆盖，等于上线后
    // 一分钟内的失败判定被悄悄忘掉（磁盘那次读可能更旧）。
    //
    // 同一次读顺带装回签到批次与窗口时刻（issue #31 建议 3 / #32 第三条）：
    // 这两份是「领到的积分什么时候作废」与「当日窗口何时结束」的唯一来源，
    // 只活在进程内时，一次重启就把它们清零 —— 而它们描述的其实都是**已经
    // 发生过的事实**，与进程活多久无关。
    void readPoolDocument(region).then((document) => {
      mergePoolProbes(region, document.probes ?? {})
      // 内存里已经有的（本次进程刚签过）优先，磁盘的只补空缺。
      creditBatches[region] = { ...document.credits, ...creditBatches[region] }
      persistedWindows[region] = { ...document.windows, ...persistedWindows[region] }
      // 不能只靠 UI 打开时才量到的余额：把上次落盘的纯数值快照装回内存，
      // 排名与面板共用这一份；比内存里已有的旧读数新才覆盖。
      if (document.creditSnapshot !== undefined
        && (poolCreditsSnapshotAt[region] ?? 0) < document.creditSnapshot.atMs) {
        const restored = new Map<string, QoderPoolCredits>()
        for (const [accountId, reading] of Object.entries(document.creditSnapshot.readings)) restored.set(accountId, reading)
        poolCreditsSnapshot[region] = restored
        poolCreditsSnapshotAt[region] = document.creditSnapshot.atMs
        poolCreditsRequested[region] = Object.keys(document.creditSnapshot.readings).join('\u0000')
      }
      // 积分总账与对话账本恢复成一个一致状态：磁盘读完成前到达的采样、请求
      // 与失败按原始顺序排队，这里以持久化账本为基线回放。绝不再把空账本上
      // 先采样出的内存结果和磁盘账本 merge（那会让新基线跨过第一笔余额差）。
      hydrateCreditRegion(region, document)
    }).catch(() => {
      hydrateCreditRegion(region, undefined)
    })
    // 换号播报去重：与 `poolRuntime` 同生命周期、每区域一份。
    const announcedFailovers = new Map<string, number>()
    /** 上一轮判定里这个账号是否被排除 —— 只有 true→false 的翻转才清播报记录。 */
    const excludedAccounts = new Map<string, boolean>()

    const shim = createQoderShim({
      upstream,
      credential: () => resolveServingPat(region),
      modelKeyOf: selector => catalog.keyOf(selector),
      supportsImagesOf: selector => catalog.supportsImagesOf(selector),
      // 设置里为这个模型保存的思考强度（模型选择器名 → 档位名）。目录换代后
      // 旧 key 自然失配（返回 undefined），请求退回模型默认档，不需要额外清理。
      reasoningEffortOf: selector => {
        const key = catalog.keyOf(selector)
        if (key === undefined) return undefined
        return thinkingEffortsOf(config, region)[key]
      },
      onConversationRequest: report => {
        recordConversationRequest(region, report)
      },
      logger: log,
      resolveServing: async () => {
        const serving = await resolveServing(region)
        return serving === undefined
          ? undefined
          : { accountId: serving.id, accountName: serving.accountName, pat: serving.pat }
      },
      failoverAccount: async (tried, modelKey) => nextFailoverCredential(region, tried, modelKey),
      // 上游说「排队中、等 N 秒」时，在这一层等掉（issue #29）：
      // 宿主的重试阶梯是递增的（5s → 10s → 20s），前两次一定短于上游申报的
      // 30 秒；`pi-ai` 路由又没有 `providerRetryAfterMs` 通道，插件只能自己等。
      queueWaitMaxMs: queueWaitMsOf(config, region) ?? 0,
      onServingFailure: (accountId, kind, message, context, modelKey) => {
        // 区域级通知先记（与池无关）：池关着时这是 code 110 唯一的 UI 出口。
        const exhaustion = liveQuotaExhaustion(kind, message, context, Date.now())
        if (exhaustion !== undefined) quotaExhaustionByRegion[region] = exhaustion
        // 池关着也要记账（只进内存）：否则「这个号今天已用尽」永远不知道，
        // 每个回合都要先撞一次 110、再白等 2 秒换号。
        //
        // issue #32：把「当日额度窗口何时结束」也递给它。真实请求撞 `110` 时
        // 报文里没有等待时长，此前这条路径只能落一条没有 `retryAtMs` 的记录，
        // 池子按 30 分钟兜底 —— 一个要等到次日窗口才恢复的号被每 30 分钟试探
        // 一次。探测路径早就接了这个值（`probeThrough`），这里此前没接。
        const probe = liveRequestProbe(kind, message, modelKey, {
          ...context,
          // 进程内快照 → 其次磁盘（issue #32 第三条：重启不该让兜底必然生效）。
          ...quotaRefreshOfStored(checkinSnapshots[region], persistedWindows[region], accountId),
        })
        if (probe === undefined || accountId === '') return
        /**
         * 落进运行态要过「观测时间不倒退」这一关：同一毫秒里已经有一条更新的
         * 测量时，以那条为准，也不把它再写成「刚被实时请求标记过」。
         */
        const applied = mergePoolProbes(region, { [accountId]: probe })
        if (applied[accountId] === undefined) return
        // 持久化仍只写「池开着 + 是成员」的账号：见 `shouldRecordPoolFailure`
        // 的两条守卫，那是写盘承诺，不该被内存记账顺手扩大。
        if (shouldRecordPoolFailure(poolPreferencesOf(config, region), accountId)) {
          void writePoolProbes(region, applied)
          log(`pool ${region}: ${maskPat(accountId)} marked ${probe.outcome} by live request`)
        }
      },
      // 已知被排除（例如当日用尽、次日才恢复）的换号候选不再重试：过去这里会
      // 先睡 2 秒、再拿同一个请求撞一次必然失败的上游。
      isAccountExcluded: (accountId, modelKey) => {
        const probe = poolProbesOf(region)[accountId]
        if (probe === undefined) return false
        // 请求路径一定带当前请求模型；缺席的旧/直接调用退回无作用域判据，
        // 而不是拿「测试用模型」顶替（这两个模型在 Qoder 上各有独立额度）。
        const excluded = exclusionOf(probe, Date.now(), modelKey === '' ? undefined : modelKey) !== undefined
        /**
         * 只有「从被排除回到可用」这一次**翻转**才清播报记录。此前对每个未排除
         * 的账号都清一次：正常候选的每次判定都会把上一轮登记抹掉，于是同一条
         * 事实在同一回合里被反复当成新事实。
         */
        if (!excluded && excludedAccounts.get(accountId) === true) {
          clearAnnouncedFailoversFrom(announcedFailovers, accountId)
        }
        excludedAccounts.set(accountId, excluded)
        return excluded
      },
      // 换号后把「哪个账号、因为什么」告诉用户。
      //
      // 与「将由账号 … 回答本次问题」不同：那条是关于**将要**发生的事，属于
      // 宿主的调度决定；这条是插件**已经**自作主张换了号，用户有权知道。不提示
      // 的话，用户看到一段正常回答，既不知道换过号，也不知道自己选的账号已经
      // 出问题，下次还会踩进去。
      //
      // 三种措辞（issue #29）：上游整体不可用 → 明说「不是该账号的问题」；
      // 单纯排队 → 「排队中」；其余走 kind 的通用理由。
      failoverNotice: (from, _to, kind, context) => {
        const label = { accountName: from.accountName, accountId: from.accountId }
        if (context?.queue?.isQueued === true && context.queue.serviceAvailable === false) {
          return upstreamDownFailoverNoticeText(label)
        }
        return context?.queue?.isQueued === true
          ? queuedFailoverNoticeText(label)
          : failoverNoticeText(label, kind)
      },
      // 同一个事实只说一次：一次 Agent 回合有十几轮调用，每轮都以同样的方式
      // 换号时，用户不该读到十几条一模一样的引用条。
      /** 正向语义：`true` = 这次应当播报，并在这一刻登记。 */
      shouldAnnounceFailoverOnce: (from, to, kind) =>
        shouldAnnounceFailoverOnce(announcedFailovers, {
          fromAccountId: from.accountId,
          toAccountId: to.accountId,
          kind,
        }),
    })

    stacks[region] = {
      upstream, catalog, shim, store, probeClient: buildProbeClient(region), poolRuntime: {},
      announcedFailovers,
    }
  }

  /** The region's source PATs (settings + env). */
  function sourcesOf(region: QoderRegion): { settingsPat?: string | undefined, envPat?: string | undefined } {
    const state = regionStateOf(config, region)
    const settingsPat = typeof state.pat === 'string' ? (state.pat as string).trim() : ''
    const envPat = patFromEnv(region)
    return {
      ...settingsPat === '' ? {} : { settingsPat },
      ...envPat === undefined ? {} : { envPat },
    }
  }

  /** The region's auto-resolved serving PAT (settings → env). Vault is async. */
  function resolveServingPat(region: QoderRegion): string | undefined {
    const sources = sourcesOf(region)
    if (sources.settingsPat) return sources.settingsPat
    if (sources.envPat) return sources.envPat
    return undefined
  }

  /** Full serving credential via the store (honors selection + vault). */
  async function resolveServing(region: QoderRegion): Promise<
    { id: string, pat: string, accountName: string, source: 'settings' | 'env' | 'vault' } | undefined
  > {
    return stacks[region].store.resolve(sourcesOf(region), selectedAccountId(config, region))
  }

  /**
   * Shared ranking input for every "who would serve next" answer: failover
   * (current request model), the composer account table and the settings pool
   * view (test target model). All three read the SAME fresh snapshot, skip
   * credentials that no longer resolve, and share the selection rule.
   *
   * `excludeAccountIds` is only used by failover (ids already tried on this
   * request). A ghost member stays out of every path's candidates.
   */
  async function poolRankCandidates(
    region: QoderRegion,
    excludeAccountIds: readonly string[] = [],
  ): Promise<QoderPoolMember[]> {
    const store = stacks[region].store
    const prefs = poolPreferencesOf(config, region)
    const probes = poolProbesOf(region)
    const snapshot = freshPoolCreditsSnapshot(region)
    const excluded = new Set(excludeAccountIds)
    const seen = new Set<string>()
    const candidates: QoderPoolMember[] = []
    for (const accountId of prefs.memberAccountIds) {
      if (seen.has(accountId) || excluded.has(accountId)) continue
      seen.add(accountId)
      const credit = await store.credentialFor(accountId, sourcesOf(region))
      if (credit === undefined) continue
      const probe = probes[accountId]
      const reading = snapshot?.get(accountId)
      candidates.push({
        account: { id: credit.id, accountName: credit.accountName },
        ...reading === undefined ? {} : { credits: reading },
        ...probe === undefined ? {} : { probe },
      })
    }
    return candidates
  }

  /**
   * The single answer to "which member would serve next for this model".
   * An empty/absent `modelId` keeps the legacy unscoped reading; do NOT fall
   * back to the test target — Qoder limits/quotas are per model.
   */
  async function pickPoolAccountId(
    region: QoderRegion,
    modelId?: string,
    excludeAccountIds: readonly string[] = [],
  ): Promise<string | undefined> {
    const prefs = poolPreferencesOf(config, region)
    if (!poolAllowsFailover(prefs)) return undefined
    const candidates = await poolRankCandidates(region, excludeAccountIds)
    return pickPoolAccount(
      candidates,
      Date.now(),
      modelId === undefined || modelId === '' ? undefined : modelId,
      prefs.orderAccountIds,
    )?.id
  }

  /**
   * Next usable PAT for failover: the shared picker over members, skipping
   * tried ids. `requestModelId` is the model the failed request was actually
   * for; never substitute `poolTargetOf`'s test target (per-model limits).
   */
  async function nextFailoverCredential(
    region: QoderRegion,
    tried: readonly string[],
    requestModelId?: string,
  ): Promise<QoderServingAccount | undefined> {
    const chosen = await pickPoolAccountId(region, requestModelId, tried)
    if (chosen === undefined) return undefined
    const credit = await stacks[region].store.credentialFor(chosen, sourcesOf(region))
    return credit === undefined ? undefined : { accountId: credit.id, accountName: credit.accountName, pat: credit.pat }
  }

  /**
   * 成员积分快照：请求路径不能上网，排名只能用最近一次读数。
   *
   * 来源统一为三处：`/usage` 完整文档、输入框账号表、池开启后的后台刷新；
   * 进程重启时还会从 `.qoder-pool.<region>.json` 的 `creditSnapshot` 恢复
   * （仅账号 id 与数值，无任何凭据）。这样「按余额/临期选号」不依赖设置页
   * 或 composer 是否打开。
   */
  const poolCreditsSnapshot: Partial<Record<QoderRegion, ReadonlyMap<string, QoderPoolCredits>>> = {}
  const POOL_CREDITS_SNAPSHOT_MS = 10 * 60_000
  const poolCreditsSnapshotAt: Partial<Record<QoderRegion, number>> = {}
  /** 这份快照是「问哪几个账号」问出来的：请求的成员集合变了就不能复用。 */
  const poolCreditsRequested: Partial<Record<QoderRegion, string>> = {}
  /** 同一组账号的成员 usage 读合并成一个 Promise（卡片/后台/并发首屏共用）。 */
  const poolCreditsInflight: Partial<Record<QoderRegion, {
    requested: string
    promise: Promise<ReadonlyMap<string, QoderPoolCredits>>
  }>> = {}
  /**
   * 后台刷新周期：不低于 5 分钟。`pollMinutes` 是 UI（设置页 + composer）
   * 的轮询档位（1/5/10/30/60）；后台取 `max(5, pollMinutes)`，避免 1 分钟档位
   * 把每个成员各一次 usage 读变成整分钟的常驻上游压力。
   */
  const POOL_CREDITS_BACKGROUND_MS = 5 * 60_000
  const poolCreditsRefreshTimers: Partial<Record<QoderRegion, ReturnType<typeof setTimeout>>> = {}
  /**
   * 卡片读数的复用窗口。
   *
   * 批量在飞时卡片每 2.5 秒重读一次 usage，而每次读取都会**为每个成员各发一次**
   * usage 请求（`poolMemberCredits`）——六个号就是每分钟 144 次上游调用，纯属
   * 浪费，还可能撞限流。积分不是秒级变化的东西，15 秒内复用同一份读数，肉眼
   * 看不出差别，上游负载降一个数量级。（签到领了分是例外：那时会主动作废，
   * 见 `runCheckinBatch` 末尾。）
   */
  const POOL_CREDITS_CARD_TTL_MS = 15_000

  // -------------------------------------------------------------------------
  // 积分消耗估算账本（仅由成功/失败的只读 usage 读数驱动）
  // -------------------------------------------------------------------------
  const creditLedgers: Partial<Record<QoderRegion, QoderCreditLedger>> = {}
  const conversationCreditStores: Partial<Record<QoderRegion, QoderConversationCreditStore>> = {}
  /**
   * 每次有效账本更新/恢复递增的版本号：对话历史汇总缓存的失效键之一
   * （另一个是本日日期边界）。不能拿账本对象引用当键——相同引用不代表内容
   * 未变，而任何有效更新都必须让下一次历史请求读到新汇总。
   */
  const creditRevision: Partial<Record<QoderRegion, number>> = {}
  /** 按区域缓存「纯汇总报告」；标题与返回副本由缓存层按请求附加。 */
  const conversationCreditReports = createConversationCreditReportCache()
  /** 两本账共用一条 per-region 写链：同一次采样只写入一个原子文档快照。 */
  const creditWriteChains: Partial<Record<QoderRegion, Promise<void>>> = {}
  const creditHydrated: Partial<Record<QoderRegion, boolean>> = {}
  const creditQueues: Partial<Record<QoderRegion, QoderCreditStateOperation[]>> = {}
  /** 回复页脚按需触发的逐账号余额读数：同账号并发合流，短时间内不重复打上游。 */
  const conversationCreditSampleInflight = new Map<string, Promise<void>>()
  const conversationCreditSampleAttemptAt = new Map<string, number>()
  const activeProbeCount: Partial<Record<QoderRegion, number>> = {}
  const lastProbeAtMs: Partial<Record<QoderRegion, number>> = {}

  function probeOverlapNow(region: QoderRegion): boolean {
    if ((activeProbeCount[region] ?? 0) > 0) return true
    return Date.now() - (lastProbeAtMs[region] ?? 0) < 120_000
  }

  function enterProbeWindow(region: QoderRegion): void {
    activeProbeCount[region] = (activeProbeCount[region] ?? 0) + 1
  }

  function leaveProbeWindow(region: QoderRegion): void {
    activeProbeCount[region] = Math.max(0, (activeProbeCount[region] ?? 1) - 1)
    lastProbeAtMs[region] = Date.now()
  }

  /**
   * 原子持久化两本账：每次把当前采样之后的 `creditLedger` 与
   * `conversationCredit` 放进**同一个** `writePoolDocument` 调用，并用
   * per-region 链串行。两次独立写之间进程退出会让磁盘只剩新总账基线 + 旧对话
   * 待结算事件；现在同一次文件锁内读改写只会同时出现两本账的同一代快照。
   * 只传积分两键，`probes` / `credits` / `windows` 等由 `writePoolDocument`
   * 在文件锁内读改写保留，不扩大跨区锁。
   */
  function scheduleCreditWrite(region: QoderRegion, state: QoderCreditState): void {
    const prior = creditWriteChains[region] ?? Promise.resolve()
    const write = prior
      .catch(() => {})
      .then(() => writePoolDocument(region, {
        creditLedger: state.ledger,
        conversationCredit: state.conversation,
      }))
      .catch(() => {})
    creditWriteChains[region] = write
  }

  /**
   * 推进两本账的唯一入口。磁盘读完成前所有操作（余额采样、失败读数、请求）
   * 按到达顺序排队；恢复后按同一顺序应用并调度一次原子写入。
   */
  function updateCreditState(region: QoderRegion, operation: QoderCreditStateOperation): void {
    if (creditHydrated[region] !== true) {
      const queue = creditQueues[region] ?? []
      queue.push(operation)
      creditQueues[region] = queue
      return
    }
    const current: QoderCreditState = {
      ledger: creditLedgers[region] ?? emptyCreditLedger(),
      conversation: conversationCreditStores[region] ?? emptyConversationCreditStore(),
    }
    const next = operation(current)
    if (next.ledger === current.ledger && next.conversation === current.conversation) return
    creditLedgers[region] = next.ledger
    conversationCreditStores[region] = next.conversation
    creditRevision[region] = (creditRevision[region] ?? 0) + 1
    scheduleCreditWrite(region, next)
  }

  /**
   * 恢复总账与对话账本。`document` 来自磁盘读（undefined = 读取失败）；磁盘缺
   * 总账但有旧版 `creditSnapshot` 时，仍按原意从快照播种总账基线。
   */
  function hydrateCreditRegion(
    region: QoderRegion,
    document: {
      creditLedger?: QoderCreditLedger | undefined
      creditSnapshot?: { atMs: number, readings: Record<string, QoderPoolCredits> } | undefined
      conversationCredit?: QoderConversationCreditStore | undefined
    } | undefined,
  ): void {
    if (creditHydrated[region] === true) return
    const queued = creditQueues[region] ?? []
    const storedLedger = document?.creditLedger
    const storedConversation = document?.conversationCredit
    const persistedLedger = storedLedger
      ?? (document?.creditSnapshot === undefined ? undefined : creditLedgerFromSnapshot(document.creditSnapshot))
    const hydrated = hydrateCreditState(persistedLedger, storedConversation, queued)
    creditQueues[region] = []
    creditLedgers[region] = hydrated.ledger
    conversationCreditStores[region] = hydrated.conversation
    creditRevision[region] = (creditRevision[region] ?? 0) + 1
    creditHydrated[region] = true
    const ledgerChanged = storedLedger === undefined
      ? hydrated.ledger.startedAtMs !== undefined
        || Object.keys(hydrated.ledger.accounts).length > 0
        || hydrated.ledger.buckets.length > 0
      : hydrated.ledger !== storedLedger
    const conversationChanged = storedConversation === undefined
      ? hydrated.conversation.startedAtMs !== undefined
        || Object.keys(hydrated.conversation.accounts).length > 0
        || hydrated.conversation.buckets.length > 0
        || hydrated.conversation.aggregates.length > 0
        || hydrated.conversation.unattributed.length > 0
      : hydrated.conversation !== storedConversation
    if (queued.length > 0 || ledgerChanged || conversationChanged) scheduleCreditWrite(region, hydrated)
  }

  /**
   * 把一次既有 usage 读数的结果并入两本账，并排队写入池文档。
   *
   * 这里不发起任何上游请求，也不碰探测；`attemptedAccountIds` 与 `readings`
   * 的区别让失败/缺失不被误当成 0。两本账共用同一份 sample（含动态 `maxGapMs`），
   * 因此分类与缺口阈值不会分叉，写入也由同一个原子快照保证一致。
   */
  function recordCreditLedgerSample(
    region: QoderRegion,
    atMs: number,
    attemptedAccountIds: readonly string[],
    readings: ReadonlyMap<string, QoderPoolCredits>,
  ): void {
    const sample = {
      atMs,
      attemptedAccountIds,
      readings,
      probeOverlap: probeOverlapNow(region),
      maxGapMs: Math.max(2 * poolCreditsRefreshIntervalMs(), 15 * 60_000),
    }
    updateCreditState(region, state => applyCreditStateBalanceSample(state, sample))
  }

  /**
   * 从完整目录找对话统计权重倍率：免费固定 0；付费用原始精度的可信基准倍率
   * （活动折扣不舍入）；原始倍率未知或找不到模型返回 null，绝不默认成 1 倍。
   */
  function conversationPriceFactorOf(region: QoderRegion, modelKey: string, atMs: number): number | null {
    const candidates = [...fullCatalog[region], ...cardCatalog[region], ...stacks[region].catalog.current()]
    const info = candidates.find(model => model.key === modelKey)
    return info === undefined ? null : conversationWeightMultiplierOf(info, new Date(atMs))
  }

  /** 把一次成功请求记进按对话统计；排队期间倍率已按完成时目录算好，不随恢复延迟漂移。 */
  function recordConversationRequest(
    region: QoderRegion,
    event: {
      requestId: string
      ref?: string | undefined
      sessionId?: string | undefined
      accountId: string
      modelKey: string
      inputTokens: number
      outputTokens: number
      cachedTokens?: number | undefined
      atMs: number
    },
  ): void {
    const { requestId, ...usage } = event
    const priced = { ...usage, id: requestId, priceFactor: conversationPriceFactorOf(region, event.modelKey, event.atMs) }
    updateCreditState(region, (state) => {
      const conversation = recordConversationRequestEvent(state.conversation, priced)
      return conversation === state.conversation ? state : { ...state, conversation }
    })
  }

  /** 只读查询 DSH 会话标题（不触发模型请求、不读对话正文）。 */
  function sessionTitleOfSessionKey(sessionId: string): string | undefined {
    if (sessionId === '__unassigned__') return undefined
    try {
      const ctxAny = ctx as unknown as { get?: (name: string) => any }
      const sessionTitle = ctxAny.get?.('sessionTitle')
      const sessions = ctxAny.get?.('sessions')
      if (sessionTitle === undefined || typeof sessionTitle.get !== 'function' || sessions === undefined) return undefined
      const session = typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined
      if (session === undefined) return undefined
      const snap = sessionTitle.get(session) as { title?: unknown } | undefined
      if (snap !== undefined && snap !== null && typeof snap.title === 'string' && snap.title.trim() !== '') {
        return snap.title.trim().slice(0, 120)
      }
    } catch {
      // 老宿主没有 sessionTitle 服务时静默降级（面板显示 session id 尾缀）
    }
    return undefined
  }

  /**
   * 设置面板按需读取的对话历史报告。纯汇总按（区域、账本版本、本地日边界）
   * 缓存，单次账本遍历同时算出 3 个周期与 30 个日桶；每次请求只复制报告并
   * 去重附加标题（同 sessionId 跨周期/跨日只查一次，标题不写缓存也不落盘）。
   */
  function conversationCreditWebSummaryOf(region: QoderRegion): QoderWebCreditHistory['conversation'] {
    return conversationCreditReports.titledReport({
      region,
      revision: creditRevision[region] ?? 0,
      nowMs: Date.now(),
      store: conversationCreditStores[region] ?? emptyConversationCreditStore(),
      titleOf: sessionTitleOfSessionKey,
    })
  }

  /**
   * 回复页脚只查它点名的请求引用。两本区域账本都可能是它的来源，而且
   * aggregates.recentTurns 已经带了结算状态；引用全局唯一，因此不要求浏览器
   * 猜当前对话用哪个 provider。
   */
  function conversationCreditLookupOf(refs: readonly string[]): Map<string, QoderConversationRefState & { region: QoderRegion }> {
    const out = new Map<string, QoderConversationRefState & { region: QoderRegion }>()
    const rank = (state: QoderConversationRefState): number => state.state === 'settled' ? 2 : state.state === 'unmeasured' ? 1 : 0
    for (const region of QODER_REGIONS) {
      const store = conversationCreditStores[region]
      if (store === undefined) continue
      for (const [ref, state] of conversationCreditRefStates(store, refs)) {
        const existing = out.get(ref)
        if (existing === undefined || rank(state) > rank(existing)) out.set(ref, { ...state, region })
      }
    }
    return out
  }

  /**
   * 为一条待结算的回复请求补一次真实余额读数。它不改变现有余额差分口径，
   * 只是把「下一拍」提前到页脚需要时；同账号并发请求共享同一次读取。
   */
  async function sampleConversationCreditAccount(region: QoderRegion, accountId: string): Promise<void> {
    const key = `${region}\u0000${accountId}`
    const running = conversationCreditSampleInflight.get(key)
    if (running !== undefined) return running
    const now = Date.now()
    if (now - (conversationCreditSampleAttemptAt.get(key) ?? 0) < 1500) return
    conversationCreditSampleAttemptAt.set(key, now)
    const promise = (async (): Promise<void> => {
      const credit = await stacks[region].store.credentialFor(accountId, sourcesOf(region)).catch(() => undefined)
      if (credit === undefined) return
      const usage = await stacks[region].upstream.fetchUsage(credit.pat).catch(() => undefined)
      if (usage === undefined) return
      const atMs = Date.now()
      const view = poolCreditsViewOf(region, accountId, usage, atMs)
      const conversation = conversationCreditStores[region]
      const baselineTotal = conversation?.accounts[accountId]?.lastBalanceTotal
      if (conversation !== undefined && baselineTotal !== undefined
        && Math.abs(view.total - baselineTotal) < 1e-9
        && hasRecentPendingConversationEvent(conversation, accountId, atMs, 5_000)) {
        // 刚完成的请求可能还没在上游落账；不把暂时的“余额没变”当成免费。
        return
      }
      recordCreditLedgerSample(region, atMs, [accountId], new Map([[accountId, view]]))
    })().finally(() => {
      if (conversationCreditSampleInflight.get(key) === promise) conversationCreditSampleInflight.delete(key)
    })
    conversationCreditSampleInflight.set(key, promise)
    return promise
  }

  /**
   * GET /round-credits 的 Host 实现：查询引用 → 对仍待结算的账号触发一次
   * 合流余额读数 → 再查询。账本还没恢复完时把未知引用答成 pending，让页脚
   * 的有限重试自然恢复，而不是把历史消息永久判成未计量。
   */
  async function roundCreditsOf(refs: readonly string[]): Promise<Record<string, QoderRoundCreditView>> {
    const requested = [...new Set(refs)]
    let found = conversationCreditLookupOf(requested)
    const jobs: Array<Promise<void>> = []
    for (const state of found.values()) {
      if (state.state === 'pending') jobs.push(sampleConversationCreditAccount(state.region, state.accountId))
    }
    if (jobs.length > 0) {
      await Promise.all(jobs)
      found = conversationCreditLookupOf(requested)
    }
    const hydrating = QODER_REGIONS.some(region => creditHydrated[region] !== true)
    const out: Record<string, QoderRoundCreditView> = {}
    for (const ref of requested) {
      const state = found.get(ref)
      if (state === undefined) out[ref] = hydrating ? { state: 'pending' } : { state: 'unknown' }
      else if (state.state === 'settled') out[ref] = { state: 'settled', credits: state.credits }
      else if (state.state === 'unmeasured') out[ref] = { state: 'unmeasured' }
      else out[ref] = { state: 'pending' }
    }
    return out
  }

  /** The numeric ranking/ledger shape of one fresh usage reading. */
  function poolCreditsViewOf(
    region: QoderRegion,
    accountId: string,
    usage: QoderUsage,
    atMs: number,
  ): QoderPoolCredits {
    const view = creditsWithExpiry(creditsOf(usage), creditBatches[region]?.[accountId] ?? [], atMs)
    return {
      total: view.total,
      expiringSoon: view.expiringSoon,
      ...(view.nearestExpiryMs === undefined ? {} : { nearestExpiryMs: view.nearestExpiryMs }),
      ...(view.planExpiresAtMs === undefined ? {} : { planExpiresAtMs: view.planExpiresAtMs }),
    }
  }

  /** 新鲜快照（或 undefined）。所有选号/展示路径共用这一个判据。 */
  function freshPoolCreditsSnapshot(
    region: QoderRegion,
    now = Date.now(),
  ): ReadonlyMap<string, QoderPoolCredits> | undefined {
    if (now - (poolCreditsSnapshotAt[region] ?? 0) > POOL_CREDITS_SNAPSHOT_MS) return undefined
    return poolCreditsSnapshot[region]
  }

  function poolCreditsRefreshIntervalMs(): number {
    return Math.max(POOL_CREDITS_BACKGROUND_MS, pollMinutesOf(config) * 60_000)
  }

  function schedulePoolCreditsRefresh(region: QoderRegion, delayMs: number): void {
    if (stopped) return
    const existing = poolCreditsRefreshTimers[region]
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      if (poolCreditsRefreshTimers[region] === timer) delete poolCreditsRefreshTimers[region]
      void poolCreditsRefreshTick(region)
    }, delayMs)
    timer.unref?.()
    poolCreditsRefreshTimers[region] = timer
  }

  /**
   * 后台一拍：池开启且成员非空时，为全部成员读一次 usage 并写入共享快照。
   * 失败只丢这一拍；定时器无论成败都按周期重挂，不因一次上游抖动停摆。
   */
  async function poolCreditsRefreshTick(region: QoderRegion): Promise<void> {
    if (stopped) return
    const prefs = poolPreferencesOf(config, region)
    if (!poolAllowsFailover(prefs) || prefs.memberAccountIds.length === 0) return
    try {
      await poolMemberCredits(region, prefs.memberAccountIds)
    } catch { /* best effort: keep the previous snapshot; retry next interval */ }
    if (stopped) return
    const after = poolPreferencesOf(config, region)
    if (!poolAllowsFailover(after) || after.memberAccountIds.length === 0) return
    schedulePoolCreditsRefresh(region, poolCreditsRefreshIntervalMs())
  }

  /** 按当前配置挂上/撤掉后台刷新。配置更新时重复调用是幂等的。 */
  function syncPoolCreditsRefresh(): void {
    if (stopped) return
    for (const region of QODER_REGIONS) {
      const prefs = poolPreferencesOf(config, region)
      const wanted = poolAllowsFailover(prefs) && prefs.memberAccountIds.length > 0
      if (!wanted) {
        const timer = poolCreditsRefreshTimers[region]
        if (timer !== undefined) clearTimeout(timer)
        delete poolCreditsRefreshTimers[region]
        continue
      }
      if (poolCreditsRefreshTimers[region] === undefined) {
        // 首拍不从 0 开始：挂载期不额外打上游（UI/测试的请求计数保持原样），
        // 重启后先恢复落盘快照；一个周期后即便没开过设置页也会开始续读。
        schedulePoolCreditsRefresh(region, poolCreditsRefreshIntervalMs())
      }
    }
  }

  /**
   * 池成员的最新积分（每成员一次 usage 读数）。由卡片/后台付费——卡片正在看的
   * 数字与排名快照同一次读取（workbuddy 的 poolMembersOf 同规），单个账号失败
   * 只让那一行显示「—」，不拖垮整张表。同一组账号的并发调用合流为一个 Promise。
   */
  function poolMemberCredits(region: QoderRegion, accountIds: readonly string[]): Promise<ReadonlyMap<string, QoderPoolCredits>> {
    const requested = accountIds.join('\u0000')
    const cached = poolCreditsSnapshot[region]
    if (cached !== undefined
      && poolCreditsRequested[region] === requested
      && Date.now() - (poolCreditsSnapshotAt[region] ?? 0) <= POOL_CREDITS_CARD_TTL_MS) {
      return Promise.resolve(cached)
    }
    const running = poolCreditsInflight[region]
    if (running !== undefined && running.requested === requested) return running.promise
    const promise = (async (): Promise<ReadonlyMap<string, QoderPoolCredits>> => {
      const store = stacks[region].store
      const now = Date.now()
      const entries = await Promise.all(accountIds.map(async accountId => {
        const credit = await store.credentialFor(accountId, sourcesOf(region)).catch(() => undefined)
        if (credit === undefined) return undefined
        const usage = await stacks[region].upstream.fetchUsage(credit.pat).catch(() => undefined)
        if (usage === undefined) return undefined
        // issue #31：临期金额只有一个来源 —— 签到批次。上游 usage 报文不带批次的
        // 到期时刻，而那个伪装成 `packages[].expiresAtMs` 的 `expiresAt` 其实是
        // 账号套餐到期，不该在这里被当成积分紧急度。
        return [accountId, poolCreditsViewOf(region, accountId, usage, now)] as const
      }))
      const map = new Map(entries.filter((entry): entry is NonNullable<typeof entry> => entry !== undefined))
      const atMs = Date.now()
      recordCreditLedgerSample(region, atMs, accountIds, map)
      poolCreditsSnapshot[region] = map
      poolCreditsSnapshotAt[region] = atMs
      poolCreditsRequested[region] = requested
      if (map.size > 0) {
        const readings: Record<string, QoderPoolCredits> = {}
        for (const [accountId, reading] of map) readings[accountId] = reading
        // 只落账号 id 与数值，不落凭据/名称/上游文本；写失败由 store 吞掉。
        void writePoolDocument(region, { creditSnapshot: { atMs, readings } })
      }
      return map
    })().finally(() => {
      if (poolCreditsInflight[region]?.promise === promise) delete poolCreditsInflight[region]
    })
    poolCreditsInflight[region] = { requested, promise }
    return promise
  }

  /**
   * 首屏用的成员积分：只答**已经量过**的那份快照，一次上游都不打。
   *
   * `poolMemberCredits` 是诚实但昂贵的版本——每个成员一次真实 usage 读数，串在
   * usage 文档的尾巴上 await。冷进程（或上游慢/被限流）时它能把设置页的账号
   * 列表扣住几十秒，这正是同族插件 issue #77 报的症状。
   *
   * 快照新鲜度仍按 `POOL_CREDITS_SNAPSHOT_MS` 判：过期的读数拿来当「现在」是
   * 另一种谎，宁可让那一列显示「—」（没量过），完整文档随后立刻补上真数字。
   * 返回 `undefined` 表示这一区还什么都没量过。
   */
  function cachedMemberCredits(region: QoderRegion, accountIds: readonly string[]): ReadonlyMap<string, QoderPoolCredits> | undefined {
    const snapshot = freshPoolCreditsSnapshot(region)
    if (snapshot === undefined) return undefined
    // 快照是多问出来的那批 id 的答案；只挑这次要的那几个，避免把已退出成员
    // 的旧读数算进去。
    const picked = new Map<string, QoderPoolCredits>()
    for (const accountId of accountIds) {
      const reading = snapshot.get(accountId)
      if (reading !== undefined) picked.set(accountId, reading)
    }
    return picked.size === 0 ? undefined : picked
  }

  /** A probe client for one region backed by chatStream. */
  function buildProbeClient(region: QoderRegion): QoderProbeClient {
    return {
      probeChat: async (credential, modelKey, opts) => {
        let firstBytes = 0
        let error: QoderUpstreamError | undefined
        try {
          await stacks[region].upstream.chatStream(credential.pat, modelKey, [
            { role: 'user', content: probeUserMessage(opts.inputTokens) },
          ], {
            ...opts.signal === undefined ? {} : { signal: opts.signal },
            isReasoning: false,
            isVl: false,
            onDelta: (delta: QoderChatDelta) => {
              // 探针只关心“有没有吐出首包”。
              if (firstBytes === 0) firstBytes = cheapProbeLength(delta)
            },
          })
        } catch (caught: unknown) {
          if (isQoderUpstreamError(caught)) error = caught
          else throw caught
        }
        if (error !== undefined) {
          // issue #26：上游**自己申报**的两件事此前在这里被丢掉 ——
          // ① `retryAfterMs`（「等 30 秒」被放大成 30 分钟冷却）；
          // ② `queue`（`isQueued` ⇒ 明明在排队，却被报成「连不上上游」）。
          // 两者都已经在上游客户端里解析好了（`QoderUpstreamError`），这一行
          // 只是把它们带过门槛。
          const probeError: QoderProbeError = {
            kind: error.kind,
            status: error.status,
            message: error.message,
            ...error.code === undefined ? {} : { code: error.code },
            ...error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs },
            ...error.queue === undefined ? {} : { queue: error.queue },
          }
          return {
            ok: false,
            status: error.status,
            retryAfter: null,
            ...error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs },
            body: error.message,
            error: probeError,
          }
        }
        return { ok: true, status: 200, retryAfter: null }
      },
    }
  }

  /** Cheap text length of a delta for probe first-byte accounting. */
  function cheapProbeLength(delta: QoderChatDelta): number {
    let length = delta.content.length
    if (delta.reasoningContent.length > 0) length += delta.reasoningContent.length
    if (delta.toolCalls !== undefined) length += delta.toolCalls.length
    return length
  }

  /** One real probe of one model through one credential. Never throws. */
  async function probeThrough(region: QoderRegion, credential: { pat: string, accountName: string }, modelId: string, signal?: AbortSignal): Promise<QoderWebProbeResult> {
    enterProbeWindow(region)
    try {
      return await probeModel({
        client: stacks[region].probeClient,
        credential,
        modelKey: modelId,
        nowMs: Date.now(),
        // 「当日用量用尽」的恢复时刻是**次日窗口开启**，不是 30 分钟。
        //
        // `cooldownOf` 本来就支持这条来源（Retry-After > 上游报文里的重置时刻 >
        // out-of-credit 的额度刷新点），但这一路此前**没有任何调用方传过**
        // `quotaRefreshAtMs`，于是 out-of-credit 永远走 `atMs + 30min` 兜底：
        // 一个要等到明天才恢复的号，30 分钟后就被当成可用号重新挑中，请求再
        // 撞一次 110，如此循环。
        //
        // 来源用签到快照里的每日窗口结束时刻（`refreshAtMs`，上游给的
        // `daily.endAt`），快照缺席时再看落过盘的那份（issue #32 第三条）。
        // 两者都没有时仍然不传 —— 宁可用 30 分钟兜底，也不在本机编一个「次日
        // 零点」：官方页面上那个数字才是准的，编出来的会让用户在错的时候回来。
        ...quotaRefreshOfStored(
          checkinSnapshots[region],
          persistedWindows[region],
          qoderAccountId(credential.pat),
        ),
        ...(signal === undefined ? {} : { signal }),
      })
    } finally {
      leaveProbeWindow(region)
    }
  }

  /**
   * 对一个区域勾选的成员逐个签到（领取当日 Credits）。
   *
   * 与 `test` 批次同构：只跑**真的有凭据**的成员（幽灵 id 跳过，见 test 里那段
   * 注释），逐个之间留间隔避免撞限流。每个成员独立成败——一个账号失败不影响
   * 其余账号，结果逐行回报（workbuddy 的 checkin 批次同规）。
   *
   * 三种状态分得很清：`claimed`（这次领到）/ `already`（今天已领，幂等，
   * **不是**失败）/ `failed`（真的失败：凭据被拒、上游报错）。
   */
  /**
   * 把一行的签到结果并进快照：成员表据此显示「已签到 / 未签到」以及「还有多久刷新」。
   *
   * `claimed` 与 `already` 都算「今天已领」——两者的区别只对**本次操作**有意义
   * （领到了 vs 早就领过），对「今天是否已签到」这个事实没有区别。
   *
   * 失败**不**写 `refreshAtMs`：这一次没拿到上游的开窗时间，宁可不说，也不把
   * 上一次成功留下的时间当成这次的答案。
   */
  function applyCheckinRow(region: QoderRegion, row: QoderWebPoolCheckinRow): Promise<void> {
    const next = { ...(checkinState[region] ?? {}) }
    const nextSnapshot = { ...(checkinSnapshots[region] ?? {}) }
    if (row.status === 'claimed' || row.status === 'already') {
      next[row.accountId] = true
      nextSnapshot[row.accountId] = {
        claimed: true,
        ...(row.refreshAtMs === undefined ? {} : { refreshAtMs: row.refreshAtMs }),
      }
    } else if (row.status === 'failed') {
      next[row.accountId] = false
      nextSnapshot[row.accountId] = { claimed: false }
    }
    checkinState[region] = next
    checkinSnapshots[region] = nextSnapshot

    // ---- 落盘的两件事（issue #31 建议 3 / #32 第三条）----
    //
    // 只对 `claimed` 记批次：`already` 是「今天早上/别人的进程领过」，我们不知道
    // 那一刻、也不知道数额。按「宁缺勿错」写一个猜出来的 `claimAtMs` 会让「这批
    // 积分 30 天后作废」这个提醒整体失真 —— 而它存在的意义就是准时。
    const patches: {
      credits?: Readonly<Record<string, readonly QoderCheckinBatch[]>>
      windows?: Readonly<Record<string, number>>
    } = {}
    if (row.status === 'claimed' && row.validityDays !== undefined) {
      const now = Date.now()
      const batches = appendCheckinBatch(
        creditBatches[region][row.accountId] ?? [],
        {
          atMs: now,
          validityDays: row.validityDays,
          ...(row.credit === undefined ? {} : { amount: row.credit }),
        },
        now,
      )
      creditBatches[region] = { ...creditBatches[region], [row.accountId]: batches }
      patches.credits = { [row.accountId]: batches }
    }
    if (row.refreshAtMs !== undefined) {
      persistedWindows[region] = { ...persistedWindows[region], [row.accountId]: row.refreshAtMs }
      patches.windows = { [row.accountId]: row.refreshAtMs }
    }
    // 落盘的 Promise 交回给批次，而不是 fire-and-forget：切换号/重启之间只要
    // 差几百毫秒，这一批积分就会在重启后彻底失去「何时作废」这个事实。批次
    // 本来就是串行的（每个账号之间还有间隔），等这一次文件写没有任何代价。
    if (patches.credits === undefined && patches.windows === undefined) return Promise.resolve()
    return writePoolDocument(region, patches)
  }

  /**
   * 一个区域里「真的能签」的成员：名单 ∩ 能解析出凭据。
   *
   * 为什么要单独一个函数：后台签到需要**先知道分母**（这一窗一共几个账号），
   * 再决定签哪些；而 `runCheckinBatch` 原来是在循环中途才解析凭据的，于是它
   * 既拿不到分母、也无法只签「还欠着的那些」。两件事共用这一份枚举，判据就
   * 不可能分叉（`memberAccountIds` 里的幽灵 id —— 用户删了 PAT —— 在这里就被
   * 丢掉了，正如测试批次里那样）。
   */
  async function checkinTargetsOf(region: QoderRegion): Promise<Array<{ accountId: string, accountName: string }>> {
    const store = stacks[region].store
    const prefs = poolPreferencesOf(config, region)
    const targets: Array<{ accountId: string, accountName: string }> = []
    for (const accountId of prefs.memberAccountIds) {
      const credit = await store.credentialFor(accountId, sourcesOf(region))
      if (credit === undefined) continue
      targets.push({ accountId, accountName: credit.accountName })
    }
    return targets
  }

  /**
   * 对一个区域的成员逐个签到。
   *
   * `only` 是**后台签到**用的收窄目标：它只签「这一窗还欠着的那些」。手动按钮
   * 不传，仍然走整张名单 —— 用户点「签到勾选的账号」时期望的是「全部都看一眼」，
   * 包括确认那些已经领过的（结果逐行写明「已领」）。后台则相反：它每一拍都可能
   * 重跑，把已经完成的账号再打一遍纯属浪费请求。
   *
   * `options` 只由后台批次传入：`signal` 透传给 `claimDailyCredits`，`allowed`
   * 在等待前后 / 读取凭据前后 / 发请求前重新校验开关、池配置与成员资格。
   * 手动批次不传，保持原有行为；取消不记为上游失败，已成功落定的行仍会保留。
   */
  async function runCheckinBatch(
    region: QoderRegion,
    only?: readonly { accountId: string, accountName: string }[],
    options?: {
      signal?: AbortSignal
      allowed?: (accountId?: string) => boolean
      onSettled?: (row: QoderWebPoolCheckinRow) => void
    },
  ): Promise<QoderWebPoolCheckinRow[]> {
    const store = stacks[region].store
    const prefs = poolPreferencesOf(config, region)
    const client = stacks[region].upstream
    const rows: QoderWebPoolCheckinRow[] = []
    const batchId = beginPoolBatch(region, 'checkin')
    // 仅后台批次带 options：手动按钮不传，行为与引入取消机制之前一致。
    const background = options !== undefined
    const allowed = (accountId?: string): boolean => options?.allowed?.(accountId) ?? true
    const canceled = (accountId?: string): boolean =>
      (background && options?.signal?.aborted === true) || !allowed(accountId)
    let canceledDuringBatch = false
    /**
     * 可被 signal 打断的账号间隔。
     *
     * 不能用裸 `setTimeout`：取消若落在 400ms 间隔里，旧批次仍会在醒来后给下一个
     * 账号发请求。返回 `false` 表示 signal 已中止（不是异常，调用方按取消收尾）。
     */
    const waitForGapOrAbort = async (ms: number, signal: AbortSignal): Promise<boolean> => {
      if (signal.aborted) return false
      return await new Promise<boolean>(resolve => {
        let timer: ReturnType<typeof setTimeout> | undefined
        let settled = false
        const onAbort = (): void => {
          if (settled) return
          settled = true
          if (timer !== undefined) clearTimeout(timer)
          resolve(false)
        }
        signal.addEventListener('abort', onAbort, { once: true })
        if (signal.aborted) {
          onAbort()
          return
        }
        timer = setTimeout(() => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', onAbort)
          resolve(true)
        }, ms)
      })
    }
    try {
      const scope: readonly { accountId: string, accountName?: string }[] = only ?? prefs.memberAccountIds.map(accountId => ({ accountId }))
      let first = true
      for (const target of scope) {
        const accountId = target.accountId
        // 后台批次：读取凭据前先校验开关 / 成员资格 / 池配置。取消不是上游失败，
        // 更不能拿已被移出成员或已关闭开关的旧快照继续发请求。
        if (background && canceled(accountId)) {
          canceledDuringBatch = true
          break
        }
        const credit = await store.credentialFor(accountId, sourcesOf(region))
        // credentialFor 是异步读盘：回来后再校验一次，避免等待期间资格已经变化。
        if (background && canceled(accountId)) {
          canceledDuringBatch = true
          break
        }
        if (credit === undefined) continue
        if (!first) {
          let proceed = true
          if (options?.signal === undefined) {
            await new Promise(resolve => setTimeout(resolve, POOL_BATCH_GAP_MS))
          } else {
            proceed = await waitForGapOrAbort(POOL_BATCH_GAP_MS, options.signal)
          }
          if (!proceed) {
            canceledDuringBatch = true
            break
          }
          // 间隔里可能发生取消或配置变化：等待后、发请求前必须再校验一次。
          if (background && canceled(accountId)) {
            canceledDuringBatch = true
            break
          }
        }
        first = false
        const base = { accountId, accountName: credit.accountName }
        let row: QoderWebPoolCheckinRow | undefined
        try {
          const outcome = options?.signal === undefined
            ? await client.claimDailyCredits(credit.pat)
            : await client.claimDailyCredits(credit.pat, options.signal)
          // 「下一窗何时刷新」**两种成功都要带**（claimed 与 already）。上游的
          // `endAt` 就是这个数，不带它 UI 只能说「已领取」，用户会以为要等到明天
          // 零点 —— 而官网页面上写着次日 10:00（用户实拍）。
          const refresh = outcome.status === 'unavailable' ? {} : outcome.nextRefreshAtMs === undefined ? {} : { refreshAtMs: outcome.nextRefreshAtMs }
          if (outcome.status === 'claimed') {
            row = {
              ...base,
              status: 'claimed',
              ...(outcome.amount === undefined ? {} : { credit: outcome.amount }),
              ...(outcome.validityDays === undefined ? {} : { validityDays: outcome.validityDays }),
              ...refresh,
            }
          } else if (outcome.status === 'already-claimed') {
            row = { ...base, status: 'already', ...refresh }
          } else {
            // 取消恰好落在上游返回 unavailable 的竞态里：这是取消，不是上游失败。
            if (background && canceled(accountId)) {
              canceledDuringBatch = true
              break
            }
            row = { ...base, status: 'failed', message: outcome.message }
          }
        } catch (error: unknown) {
          if (background && (canceled(accountId)
            || (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError'))) {
            canceledDuringBatch = true
            break
          }
          row = { ...base, status: 'failed', message: error instanceof Error ? error.message : String(error) }
        }
        if (row === undefined) continue
        rows.push(row)
        // 已落定的结果（尤其 claimed / already）立刻交给调用方记住：即使取消
        // 恰好发生在响应返回之后，这一笔真实领取也不能因为控制流退出而丢掉。
        options?.onSettled?.(row)
        // 每签完一个就写进快照：成员表的「已签到 / 还有多久刷新」逐个落位。签到
        // 不再抬遮罩（用户要求），界面靠这次即时写入加卡片在飞期间的轮询看到进度；
        // 等整批结束才写，那几秒里表是不动的。
        await applyCheckinRow(region, row)
        // 同时交给进度槽位：卡片的活动日志据此**逐条**落行（用户实拍：六条日志
        // 全压在同一秒，因为原先等整批响应回来才一次性写）。
        recordPoolBatchRow(region, batchId, row)
        if (background && canceled()) {
          canceledDuringBatch = true
          break
        }
      }
    } finally {
      endPoolBatch(region, batchId)
    }
    if (canceledDuringBatch) {
      // 取消后不再补读 usage：那一发同样是一次后台上游请求。已经成功落定的
      // 账号由调用方保留，取消的账号不产生任何结果行。
      return rows
    }
    // 签到会改变积分余额：必须**重新拉一次**，否则这个区域的积分会一直停在签到
    // 前的数字，直到某个**与签到无关**的动作（改配置 / 点「从 Qoder 刷新」）
    // 顺带触发 `refreshUsage` —— 用户看到的就是「我领了积分，但积分没刷新」
    // （用户实拍）。此前这里只 `delete usageCache[region]`：作废了缓存却没有
    // 任何人来重新填充它，等于把「读到新值」这件事推给了一个不会到来的下一次
    // 无关动作。
    //
    // **await 而非 fire-and-forget**：客户端在收到签到响应后立刻调 `onChanged()`
    // 重新读一次 usage（`AccountPool.runCheckinBatch` 末尾）。若这里不等待，
    // 这次重读会发生在上游返回之前、读到刚被作废的空缓存，积分仍然不刷新 ——
    // 竞态，而不是修复。
    //
    // 失败不影响签到本身：结果已经如实回报给用户了，积分补读失败只是这一格数字
    // 没更新，下一次轮询会再试。
    await refreshUsageCoalesced(region).catch(() => {})
    // 成员积分读了会走卡片那个 15 秒复用窗口（见 `poolMemberCredits`）：签到
    // 刚改过余额，这份快照必须作废，否则用户「领了分但积分没动」——正是这条
    // 刷新逻辑当初要修的那个观感，只是换了个位置复现。
    poolCreditsSnapshotAt[region] = 0
    return rows
  }

  /**
   * 「这一拍该读哪个账号」的**同步**期望值。
   *
   * 积分缓存此前只按区域分桶，于是切号之后卡上仍是上一个账号的余额，旧账号的
   * 凭据被拒也会被当成新账号的结论。判据只用同步可得的两项：显式选择与
   * settings/env 两个来源的派生身份（`pat-<16hex>`，原始 PAT 不进键）。
   */
  function usageIdentityOf(region: QoderRegion): { selectionId: string, sourcesKey: string } {
    const sources = sourcesOf(region)
    const settingsId = sources.settingsPat === undefined ? '' : qoderAccountId(sources.settingsPat)
    const envId = sources.envPat === undefined ? '' : qoderAccountId(sources.envPat)
    return {
      selectionId: selectedAccountId(config, region) ?? '',
      sourcesKey: `${settingsId}|${envId}`,
    }
  }

  /** 缓存条目是否仍属于「此刻该读的那个账号」。 */
  function usageEntryMatches(
    entry: { selectionId: string, sourcesKey: string },
    identity: { selectionId: string, sourcesKey: string },
  ): boolean {
    return entry.selectionId === identity.selectionId && entry.sourcesKey === identity.sourcesKey
  }

  /**
   * Cached usage read for one region —— 只在它的归属仍然成立时才算数。
   *
   * 归属不一致返回 `undefined`（而不是沿用上一次的读数）：宁可这一拍没有数字，
   * 也不能把 A 的余额挂在 B 名下。
   */
  function usageEntryOf(region: QoderRegion, accountId?: string): {
    usage?: { credits: QoderWebCredits, atMs: number }
    error?: string
    staleError?: string
  } | undefined {
    const entry = usageCache[region]
    if (entry === undefined) return undefined
    if (!usageEntryMatches(entry, usageIdentityOf(region))) return undefined
    // 自动档（没有显式选择、settings/env PAT）时，`selectionId` / `sourcesKey`
    // 与具体 vault 账号无关：同一个区域里删掉首个 serving 账号后，缓存仍会
    // 匹配而把旧账号的余额挂到新的 serving 账号名下。调用方拿到当前解析出的
    // serving id 时把它带进来比对，归属不符宁可返回「没有读数」。
    if (accountId !== undefined && entry.accountId !== accountId) return undefined
    return {
      ...(entry.usage === undefined ? {} : { usage: { credits: creditsOf(entry.usage), atMs: entry.atMs } }),
      ...(entry.error === undefined ? {} : { error: entry.error }),
      ...(entry.staleError === undefined ? {} : { staleError: entry.staleError }),
    }
  }

  /**
   * 在飞的积分刷新（区域 → { accountId, generation, promise }）。
   *
   * 合流的键从「区域」换成「区域 + 解析出来的账号 + 身份期望」：用户在 A 的读
   * 还没回来时切到 B，B 不能 join A 那次在飞请求，否则拿到的其实是 A 的余额。
   * 合流只在同一个账号（且身份没变）内成立；所有积分读都必须经过这里。
   */
  const usageRefreshInFlight: Partial<Record<QoderRegion, {
    accountId: string
    selectionId: string
    sourcesKey: string
    generation: number
    promise: Promise<void>
  }>> = {}
  /** 每次积分读的代号（按区域独立）：只有同一区域最新一代的答复允许落地。 */
  const usageReadGeneration: Record<QoderRegion, number> = { cn: 0, global: 0 }

  /** One upstream credits read per **account**, not per region; late callers join it. */
  const refreshUsageCoalesced = (region: QoderRegion): Promise<void> => {
    let resolving: ReturnType<typeof resolveServing>
    try {
      resolving = resolveServing(region)
    } catch (error: unknown) {
      log(`usage refresh for ${region} could not resolve a credential: ${String((error as Error)?.message ?? error)}`)
      return Promise.resolve()
    }
    return Promise.resolve(resolving).then((serving) => {
      if (serving === undefined) return
      const identity = usageIdentityOf(region)
      const running = usageRefreshInFlight[region]
      if (running !== undefined
        && running.accountId === serving.id
        && running.selectionId === identity.selectionId
        && running.sourcesKey === identity.sourcesKey) {
        return running.promise
      }
      const generation = ++usageReadGeneration[region]
      const record = {
        accountId: serving.id,
        selectionId: identity.selectionId,
        sourcesKey: identity.sourcesKey,
        generation,
        promise: undefined as unknown as Promise<void>,
      }
      record.promise = refreshUsage(region, serving, identity, generation).finally(() => {
        if (usageRefreshInFlight[region] === record) delete usageRefreshInFlight[region]
      })
      usageRefreshInFlight[region] = record
      return record.promise
    }).catch((error: unknown) => {
      log(`usage refresh for ${region} failed before reaching upstream: ${String((error as Error)?.message ?? error)}`)
    })
  }

  /**
   * 读一次上游积分，并把结果落到它**自己的账号**名下。
   *
   * 三条纪律：落地前确认代次没变（更新的一次已发起就丢弃本次答复）；「保留旧值」
   * 的降级只在同一身份内成立；`staleError` 只在真的沿用了旧读数、或这一区此前
   * 本来就没有数时才写，不把「没有数」说成「旧数」。
   */
  const refreshUsage = async (
    region: QoderRegion,
    serving: { id: string, pat: string },
    identity: { selectionId: string, sourcesKey: string },
    generation: number,
  ): Promise<void> => {
    const isCurrent = (): boolean => usageReadGeneration[region] === generation
    const prior = usageCache[region]
    const priorUsable = prior !== undefined && prior.accountId === serving.id && usageEntryMatches(prior, identity)
    try {
      const usage = await withHardTimeout(
        stacks[region].upstream.fetchUsage(serving.pat, AbortSignal.timeout(USAGE_FETCH_TIMEOUT_MS)),
        USAGE_FETCH_TIMEOUT_MS,
      )
      if (!isCurrent()) return
      if (usage === undefined) {
        recordCreditLedgerSample(region, Date.now(), [serving.id], new Map())
        usageCache[region] = {
          accountId: serving.id,
          selectionId: identity.selectionId,
          sourcesKey: identity.sourcesKey,
          generation,
          usage: priorUsable ? prior.usage : undefined,
          atMs: priorUsable && prior.atMs !== undefined ? prior.atMs : Date.now(),
          ...priorUsable && prior.error !== undefined ? { error: prior.error } : {},
          staleError: priorUsable && prior.staleError !== undefined
            ? prior.staleError
            : 'credits read returned no data (timeout / transient upstream failure)',
        }
        return
      }
      const atMs = Date.now()
      recordCreditLedgerSample(
        region,
        atMs,
        [serving.id],
        new Map([[serving.id, poolCreditsViewOf(region, serving.id, usage, atMs)]]),
      )
      usageCache[region] = {
        accountId: serving.id,
        selectionId: identity.selectionId,
        sourcesKey: identity.sourcesKey,
        generation,
        usage,
        atMs,
      }
    } catch (error: unknown) {
      if (!isCurrent()) return
      recordCreditLedgerSample(region, Date.now(), [serving.id], new Map())
      const kind = isQoderUpstreamError(error) ? error.kind : undefined
      const context = isQoderUpstreamError(error)
        ? { status: error.status, code: error.code }
        : undefined
      usageCache[region] = {
        accountId: serving.id,
        selectionId: identity.selectionId,
        sourcesKey: identity.sourcesKey,
        generation,
        usage: undefined,
        atMs: Date.now(),
        error: kind === 'auth' ? credentialOutcomeOf(context) : (kind ?? 'unknown'),
      }
    }
  }

  /**
   * The region's catalog projected into the pool target picker's shape.
   *
   * 读的是**卡片那一份**目录（`displayModels`，含未勾选的模型），不是运行时目录
   * （`stacks[region].catalog`，被 `deriveCatalog` 按勾选裁剪过）。这是 issue #33
   * 的修法：「能不能测某个模型」与「它在不在 DSH 选择器里」是两件事，勾选管的是
   * 后者。用运行时目录会让「手选了一个没勾的模型」或「自动档唯一的免费模型没被勾」
   * 直接解不出目标 —— 测试路由回 `rows: []`，卡片却写着「测试用模型 X」。
   */
  function poolModelsOf(region: QoderRegion): QoderPoolModel[] {
    return displayModels(region).map(model => poolModelOf(model))
  }

  /**
   * 这个区域**该测哪个模型**（issue #26 的「自动」挑法）。
   *
   * 「自动」这一档不再永远钉在最热门的免费模型上：那个模型一旦排队，每一次
   * 探测都会撞同一个队列（用户实拍：整池躺了半小时）。现在的规则是
   * 「最近测成功过的优先 → 跳过刚被排过队的 → 上下文最大的」。
   *
   * 用户手选的模型**永远优先**（`resolveTargetModel` 里就短路了）—— 绝不因为
   * 它在排队就偷偷换人测，那会与卡片上写的「测试用模型」对不上。
   *
   * 解析规则与目录都走共享的 `resolvePoolTarget`：池视图（卡片）与测试路由、
   * 请求路径的换号判据必须解出**同一个**目标，否则「卡片写 A、实测 B」这类
   * 分叉会在别处重新长出来（issue #33）。
   */
  function poolTargetOf(region: QoderRegion): QoderPoolTarget {
    return resolvePoolTarget({
      catalog: poolModelsOf(region),
      preferredId: poolPreferencesOf(config, region).targetModelId,
      probes: poolProbesOf(region),
      nowMs: Date.now(),
    })
  }

  // -------------------------------------------------------------------------
  // 目录 / 注册同步
  // -------------------------------------------------------------------------

  /** On-demand model read for discovery + refresh. */
  async function discoverModels(region: QoderRegion, signal?: AbortSignal): Promise<QoderModelInfo[]> {
    const serving = await resolveServing(region)
    if (!serving) return []
    const upstream = await stacks[region].upstream.fetchModels(serving.pat, signal)
    const parsed = upstream.map(parseUpstreamModel)
    return applyContextBudgets(parsed, contextBudgetsOf(config, region))
  }

  /**
   * 拉取并安装一个区域的动态目录。返回安装后的目录；拉取失败抛错——
   * 路由层据此答 500，启动路径自己吞掉落回兜底目录。
   */
  async function refreshRegionCatalog(region: QoderRegion, pat: string): Promise<QoderModelInfo[]> {
    const upstream = await stacks[region].upstream.fetchModels(pat)
    const parsed = upstream.map(parseUpstreamModel)
    const withTiers = applyContextBudgets(parsed, contextBudgetsOf(config, region))
    const stamped = stampRuntimeCatalog(config, region, withTiers)
    // 运行时目录 = **只含勾选的模型**（workbuddy 同规）。DSH 的选择器通过适配器的
    // `getModels()` 读它，所以这里过滤才是「选择器只列出我勾的那些」真正生效的地方。
    // 卡片另走 `displayModels()`（完整目录），否则未勾选的模型会从卡片里消失、
    // 用户再也勾不上——两个视图分开正是 workbuddy 的做法。
    const saved = new Set(enabledModelKeysOf(config, region))
    // 完整目录（含上游声明的思考档位）另存一份给卡片；运行时目录只留勾选的。
    // 两者必须分开：卡片要看到未勾选的模型才勾得上，而档位信息只有实时目录里
    // 才有（保存的 lastCatalog 可能是旧快照，甚至被旧 schema 剥掉档位字段）。
    fullCatalog[region] = stamped
    // 卡片在「实时目录还没到手」时的兜底也是完整目录（issue #33）：退回运行时
    // 目录会让未勾选的模型在冷启动窗口里从卡片与目标解析里一起消失。
    cardCatalog[region] = stamped
    stacks[region].catalog.set(deriveCatalog(stamped, saved))
    invalidateCatalog()
    return stamped
  }

  /**
   * 路由层（卡片「从 Qoder 刷新」按钮）用的完整刷新：装目录 + 刷积分。
   * 此前的路由只调只读的 discoverModels——返回了新模型给卡片，却从不写入
   * 运行时目录，卡片随后重取 usage 文档看到的仍是旧目录，刷了个寂寞。
   */
  async function refreshRegionForRoute(region: QoderRegion): Promise<QoderModelInfo[]> {
    const serving = await resolveServing(region)
    if (!serving) throw new Error(`no PAT configured for ${region}`)
    const models = await refreshRegionCatalog(region, serving.pat)
    void refreshUsageCoalesced(region)
    return models
  }

  const refreshModels = (region: QoderRegion): Promise<void> => {
    return (async () => {
      const serving = await resolveServing(region)
      if (!serving) {
        log(`models refresh skipped for ${region}: no PAT configured`)
        return
      }
      try {
        await refreshRegionCatalog(region, serving.pat)
      } catch (error: unknown) {
        log(`dynamic ${region} model catalog unavailable; serving the static fallback list: ${String((error as Error)?.message ?? error)}`)
      }
      // 积分与目录独立成败：目录拉取失败绝不能拖死积分——此前 refreshUsage
      // 链在目录成功的分支里，目录一挂积分永远不来，卡片上「看不到积分」。
      void refreshUsageCoalesced(region)
    })()
  }

  const syncRegionRegistration = (value: Config): void => {
    for (const region of QODER_REGIONS) {
      const enabled = regionEnabled(value, region)
      const handle = registration[region].adapter
      if (handle === undefined) continue
      try {
        handle.replace(enabled ? [QODER_PROVIDERS[region]] : [])
      } catch (error: unknown) {
        log(`region ${region} adapter sync failed: ${String((error as Error)?.message ?? error)}`)
      }
    }
    const dirHandle = registration.cn.directory
    if (dirHandle === undefined) return
    try {
      dirHandle.replace(QODER_REGIONS
        .filter(region => regionEnabled(value, region))
        .map(region => ({
          provider: QODER_PROVIDERS[region],
          displayName: QODER_PROVIDER_DISPLAY_NAMES[region],
          settingsNs,
          settingsPath: [],
          declared: false,
        })))
    } catch (error: unknown) {
      log(`provider directory sync failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  const applySelection = (value: Config): void => {
    for (const region of QODER_REGIONS) {
      const full = configuredModels(value, region, stacks[region].catalog.current())
      const withTiers = applyContextBudgets(full, contextBudgetsOf(value, region))
      const stamped = stampRuntimeCatalog(value, region, withTiers)
      // **必须在这里也过滤**：`applySelection` 在每次配置写入时跑，它若把完整
      // 目录重新装回运行时目录，就会覆盖 refreshRegionCatalog 的过滤结果——
      // 这正是「保存了模型，选择器里还是一整份」的原因（用户实拍两次）。
      // 运行时目录只含勾选的；完整目录由 displayModels() 供卡片。
      const saved = new Set(enabledModelKeysOf(value, region))
      cardCatalog[region] = stamped
      stacks[region].catalog.set(deriveCatalog(stamped, saved))
    }
    invalidateCatalog()
    syncRegionRegistration(value)
    for (const region of QODER_REGIONS) void refreshUsageCoalesced(region)
    // 池开启时把「成员积分采样」从 UI 轮询的副作用变成后台自有节奏；
    // 关闭池/清空成员时撤掉定时器（sync 函数幂等）。
    syncPoolCreditsRefresh()
  }

  applySelection(config)

  // -------------------------------------------------------------------------
  // 自动签到（issue #36）
  // -------------------------------------------------------------------------

  /**
   * 每天在后台替用户领一次签到。
   *
   * 每个区域一个定时器，**只在用户勾了开关时才挂上**。规则住在
   * `src/auto-checkin.ts`（纯函数），记忆住在 `src/auto-checkin-store.ts`；这一块
   * 只持有那两份模块刻意不持有的两样东西：真时钟与真批次调用。
   *
   * ## 为什么是「重新挂一次的一次性定时器」而不是 `setInterval`
   *
   * 间隔不是常数：失败按逐级放宽的退避走、做完的一窗挂空闲心跳、翻页时全部重置。
   * `setInterval` 只能表达固定周期，所以每一拍自己算出下一次延迟、在自己的
   * `finally` 里重新挂上。反过来做 —— 一个 30 分钟的 `setInterval` 加「到点了吗」
   * 判断 —— 会把 30 秒 / 60 秒的头几次重试睡过去，一次瞬时抖动看起来就像 30 分钟
   * 的中断。
   *
   * ## 为什么定时器永不停死
   *
   * 即使这一窗做完了，它也按 {@link AUTO_CHECKIN_IDLE_MS} 重新挂一次。一个在第一天
   * 成功后停死的定时器**发现不了下一次翻页**，于是这个功能会安静地只工作一天 ——
   * 正是这套设计要避免的失效形态。空闲的那一拍不花任何请求：`isDue` 在
   * 「没有待办」时先于任何 I/O 给出答案。
   *
   * ## 为什么与手动按钮并存是安全的
   *
   * `claimDailyCredits` 先拉活动列表看 `claimStatus`，已是 `CLAIMED` 就报
   * already 而**不发**领取请求。批次也是串行的，所以最坏情况是每账号多一次
   * 读请求。
   */
  const autoCheckinTimers: Partial<Record<QoderRegion, ReturnType<typeof setTimeout>>> = {}
  /** 落盘状态的内存镜像，免去每拍都读文件。 */
  const autoCheckinState: Partial<Record<QoderRegion, AutoCheckinState>> = {}
  /** 在途的后台批次；取消时连同槽位一起摘掉，避免旧请求阻挡重新启用。 */
  interface AutoCheckinRun {
    controller: AbortController
    /** 开拍时的池配置 / 成员签名；配置一变这份目标快照就过期。 */
    signature: string
  }
  const autoCheckinRuns: Partial<Record<QoderRegion, AutoCheckinRun>> = {}
  /** 上一次同步时的池配置签名，用来发现成员/池偏好变化。 */
  const autoCheckinSignatures: Partial<Record<QoderRegion, string>> = {}

  /** 用户是否要求这个区域自己签到。 */
  function autoCheckinEnabled(region: QoderRegion): boolean {
    if (!autoCheckinRegions().includes(region)) return false
    return poolPreferencesOf(config, region).autoCheckin === true
  }

  /** 池偏好 + 成员名单的同步签名（配置对象是活的，直接读取）。 */
  function autoCheckinSignature(region: QoderRegion): string {
    return JSON.stringify(poolPreferencesOf(config, region))
  }

  function clearAutoCheckinTimer(region: QoderRegion): void {
    const timer = autoCheckinTimers[region]
    if (timer !== undefined) clearTimeout(timer)
    delete autoCheckinTimers[region]
  }

  /**
   * 取消在途后台批次。
   *
   * 先把槽位摘掉再 abort：旧批次即使尚未醒来/收尾，也不再占用 running 槽位，
   * 重新启用（或成员变化）后的新批次可以立刻开跑；旧批次随后看到自己不是当前
   * run，只会保留已成功结果，不会写失败、不会重挂定时。
   */
  function cancelAutoCheckinRun(region: QoderRegion): void {
    const run = autoCheckinRuns[region]
    if (run === undefined) return
    delete autoCheckinRuns[region]
    run.controller.abort()
  }

  function autoCheckinRunCurrent(region: QoderRegion, run: AutoCheckinRun): boolean {
    return !stopped && autoCheckinRuns[region] === run && !run.controller.signal.aborted
  }

  /**
   * 当前这一窗，以及它的开门时刻。
   *
   * 开门时刻来自**上游说过的那一个**（成员快照里的 `refreshAtMs`，其次落过盘的
   * `windows`）—— 与卡片倒计时同一个来源。都没有时才退回按固定边界算的日键，
   * 绝不在这里编一个「次日 10:00」。
   */
  function checkinWindowNow(region: QoderRegion, nowMs: number): CheckinWindow {
    const fromSnapshot = Object.values(checkinSnapshots[region] ?? {}).map(entry => entry.refreshAtMs)
    const fromDisk = Object.values(persistedWindows[region] ?? {})
    const refreshAtMs = latestRefreshAt(fromSnapshot, nowMs) ?? latestRefreshAt(fromDisk, nowMs)
    return checkinWindowOf(nowMs, refreshAtMs)
  }

  /**
   * 一拍：决定、执行、折算、落盘、重新挂上。
   *
   * 刻意**永不抛**：一个后台功能若因为一次磁盘错误把 `apply`（或之后的某一拍）
   * 带走，比没有这个功能更糟。
   */
  async function autoCheckinTick(region: QoderRegion): Promise<void> {
    if (stopped || autoCheckinRuns[region] !== undefined) return
    if (!autoCheckinEnabled(region)) return
    const run: AutoCheckinRun = {
      controller: new AbortController(),
      signature: autoCheckinSignature(region),
    }
    autoCheckinRuns[region] = run
    try {
      const nowMs = Date.now()
      const window = checkinWindowNow(region, nowMs)
      const stored = autoCheckinState[region] ?? await readAutoCheckinState(region)
      if (!autoCheckinRunCurrent(region, run)) return
      if (!autoCheckinEnabled(region) || autoCheckinSignature(region) !== run.signature) return
      // 换窗即整份重置 —— 这是「翻页了，重新看一眼」的唯一入口。
      const state = stateForWindow(stored, window)
      autoCheckinState[region] = state
      const targets = pendingTargets(await checkinTargetsOf(region), state)
      if (!autoCheckinRunCurrent(region, run)) return
      if (!autoCheckinEnabled(region) || autoCheckinSignature(region) !== run.signature) return
      if (!isDue(state, targets.length, nowMs)) {
        // 此刻不欠任何事。重新挂上，**不发**任何请求 —— 就是这一支让空闲的一天
        // 零成本。
        scheduleAutoCheckin(region, targets.length === 0 ? idleDelayMs(window, nowMs) : AUTO_CHECKIN_IDLE_MS)
        return
      }
      const rows = await runCheckinBatch(region, targets, {
        signal: run.controller.signal,
        // 每个 await 之后、每次真正发请求之前都重新核对：开关、池配置签名、
        // 运行身份，以及该账号此刻是否仍是池成员。
        allowed: accountId => autoCheckinRunCurrent(region, run)
          && autoCheckinEnabled(region)
          && autoCheckinSignature(region) === run.signature
          && (accountId === undefined || poolPreferencesOf(config, region).memberAccountIds.includes(accountId)),
        onSettled: row => {
          if (row.status !== 'claimed' && row.status !== 'already') return
          const current = autoCheckinState[region]
          if (current === undefined || current.doneAccountIds.includes(row.accountId)) return
          autoCheckinState[region] = { ...current, doneAccountIds: [...current.doneAccountIds, row.accountId] }
        },
      })
      const stillValid = autoCheckinRunCurrent(region, run)
        && autoCheckinEnabled(region)
        && autoCheckinSignature(region) === run.signature
      if (!stillValid) {
        // 被取消 / 被新配置取代：不把取消或旧配置下的失败写进结果，也不重挂本拍；
        // 但本拍已经成功领取的账号必须留在这窗的 done 里并落盘，否则重新启用时
        // 会把已领账号再打一遍。只折算成功行，取消的账号不产生失败记录。
        const successes = rows.filter(row => row.status === 'claimed' || row.status === 'already')
        if (successes.length > 0) {
          const latestWindow = checkinWindowNow(region, Date.now())
          const prior = stateForWindow(autoCheckinState[region], latestWindow)
          const successIds = new Set(successes.map(row => row.accountId))
          // onSettled 已先行记下成功 id；先剔除再折算，让 foldAttempt 仍能把它
          // 认成「有进展」（重置连续失败计数）。
          const base = {
            ...prior,
            doneAccountIds: prior.doneAccountIds.filter(id => !successIds.has(id)),
          }
          const folded = foldAttempt(
            base,
            successes,
            Date.now(),
            Math.max(prior.scopeSize, targets.length + state.doneAccountIds.length),
          )
          autoCheckinState[region] = folded
          await writeAutoCheckinState(region, folded)
        }
        return
      }
      // 分母 = 这一拍的面 + 这一窗已经落定的那些：即使中途改过成员资格，这才是
      // 「N / M」诚实的那个 M。
      const folded = foldAttempt(state, rows, nowMs, targets.length + state.doneAccountIds.length)
      autoCheckinState[region] = folded
      await writeAutoCheckinState(region, folded)
      if (!autoCheckinRunCurrent(region, run)) return
      if (!autoCheckinEnabled(region)) return
      // 折完之后重新算一遍窗口：这一拍很可能刚刚拿到上游的 `endAt`，而那个时刻
      // 比开拍前按边界算出来的准得多 —— 用它决定下一次醒来是什么时候。
      const after = checkinWindowNow(region, Date.now())
      const pending = pendingTargets(await checkinTargetsOf(region), folded).length
      if (!autoCheckinRunCurrent(region, run)) return
      if (!autoCheckinEnabled(region)) return
      const delay = nextDelayMs(folded, pending) ?? idleDelayMs(after, Date.now())
      scheduleAutoCheckin(region, delay)
    } catch (error: unknown) {
      // 取消导致的 AbortError 不是故障：不记日志，也不挂重试。
      if (!autoCheckinRunCurrent(region, run)
        || (typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError')) return
      // 这里抛出来的是**我们自己的**问题（读文件、枚举池子），不是上游的。记一笔，
      // 然后按慢时钟重新挂上，别让一拍坏掉就把这个功能停到明天。
      log(`auto check-in tick failed (${region}): ${String((error as Error)?.message ?? error)}`)
      if (autoCheckinEnabled(region)) scheduleAutoCheckin(region, AUTO_CHECKIN_IDLE_MS)
    } finally {
      if (autoCheckinRuns[region] === run) delete autoCheckinRuns[region]
    }
  }

  /** 挂上下一拍，替换掉还挂着的那一个。 */
  function scheduleAutoCheckin(region: QoderRegion, delayMs: number): void {
    if (stopped) return
    const existing = autoCheckinTimers[region]
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      if (autoCheckinTimers[region] === timer) delete autoCheckinTimers[region]
      void autoCheckinTick(region)
    }, delayMs)
    // 一个待跑的签到不该把宿主进程留住：这是便利功能，正在退出的宿主没理由为它
    // 等 30 分钟。（测试的假定时器没有 `unref`。）
    timer.unref?.()
    autoCheckinTimers[region] = timer
  }

  /**
   * 按存着的开关，给每个区域挂上或撤掉定时器。
   *
   * `apply` 时调一次，之后每次配置写入再调一次，于是拨动开关不必重启。
   * 撤掉是**清定时器**而不是等它自己发现：关掉必须立刻停，不能等到下一拍。
   */
  function syncAutoCheckin(): void {
    if (stopped) return
    for (const region of autoCheckinRegions()) {
      const signature = autoCheckinSignature(region)
      const changed = autoCheckinSignatures[region] !== signature
      autoCheckinSignatures[region] = signature
      if (!autoCheckinEnabled(region)) {
        // 关掉开关不只是撤定时器：在途批次也必须立刻中止。
        cancelAutoCheckinRun(region)
        clearAutoCheckinTimer(region)
        continue
      }
      if (changed) {
        // 开关打开或成员/池配置变化：旧目标快照已经过期，取消在途批次、撤掉
        // 旧定时器，按新配置立刻开一拍（不等旧批次收尾）。
        cancelAutoCheckinRun(region)
        clearAutoCheckinTimer(region)
        scheduleAutoCheckin(region, 0)
        continue
      }
      // 没变化：保留在途批次与已挂的下一拍；都空时才补一拍（apply 首调）。
      if (autoCheckinRuns[region] === undefined && autoCheckinTimers[region] === undefined) {
        scheduleAutoCheckin(region, 0)
      }
    }
  }

  /** 撤掉所有定时器并中止在途批次；卸载时调用。 */
  function stopAutoCheckin(): void {
    stopped = true
    for (const region of autoCheckinRegions()) {
      clearAutoCheckinTimer(region)
      cancelAutoCheckinRun(region)
    }
  }

  syncAutoCheckin()
  ctx.effect(() => () => { stopAutoCheckin() })

  // -------------------------------------------------------------------------
  // web-status deps
  // -------------------------------------------------------------------------

  const accountDeps = (region: QoderRegion): QoderAccountDeps => {
    const store = stacks[region].store
    return {
      accounts: sources => store.accounts(sources ?? sourcesOf(region)),
      credentialFor: (accountId, sources) => store.credentialFor(accountId, sources ?? sourcesOf(region)),
      resolve: (sources, selectedId) => store.resolve(sources ?? sourcesOf(region), selectedId ?? selectedAccountId(config, region)),
      add: (pat, name) => store.add(pat, name),
      vaultAccounts: () => store.vaultAccounts(),
      remove: accountId => store.remove(accountId),
      rename: (accountId, name) => store.rename(accountId, name),
    }
  }

  const accountValidationDeps: QoderAccountValidationDeps = {
    validateForRegion: async (region, pat) => {
      const job = await stacks[region].upstream.exchangeJobToken(pat)
      return { name: job.name || '' }
    },
  }

  /** Region-dispatch table for the single pool deps the route gets. */
  function poolFor(region: QoderRegion): QoderPoolDeps {
    const store = stacks[region].store
    return {
      preferences: reg => poolPreferencesOf(config, reg),
      poolProbes: reg => poolProbesOf(reg),
      credentialFor: (reg, accountId) => store.credentialFor(accountId, sourcesOf(reg)),
      probeOne: (reg, credit, modelId) => probeThrough(reg, credit, modelId),
      // 两个区域**都有**每日签到（sash 的 campaigns 活动，已实测）。
      // 差别只在认证细节：国际版额外需要设备风控头（本机 UMID 组件的三件套），
      // 由 upstream 按 region 条件附加（见 QoderRegionConfig.requiresDeviceRisk）。
      // 本机没有 Qoder 客户端（取不到组件）时，签到会在读取那一步如实报错，
      // 而不是把「取不到设备身份」伪装成「今天没有活动」。
      checkinSupported: () => true,
      checkin: async reg => runCheckinBatch(reg),
      // `onlyAccountId` 是卡片**行级**「测试」按钮的路径：那一行只碰那一行。
      // 不给就还是整批（工具栏「测试全部」按钮、以及旧客户端的调用）。
      test: async (reg, onlyAccountId) => {
        const prefs = poolPreferencesOf(config, reg)
        const target = poolTargetOf(reg)
        if (target.modelId === undefined) return []
        const deps: QoderPoolRunnerDeps = {
          credentialFor: accountId => store.credentialFor(accountId, sourcesOf(reg)),
          probe: (credit, modelId) => probeThrough(reg, credit, modelId),
        }
        const targets: Array<{ accountId: string, accountName: string }> = []
        // 行级：只处理点名的那一个。**刻意不要求它是成员**——用户可能正在
        // 犹豫要不要把一个号加进池，先测一下才决定。整批路径才按成员遍历。
        const scope = onlyAccountId === undefined ? prefs.memberAccountIds : [onlyAccountId]
        for (const accountId of scope) {
          // 只测**真的还有凭据**的成员。用户的 PAT 被删除后 memberAccountIds
          // 里会留下幽灵 id（配置里的名单不会随 vault 自动收缩），它们既测不出
          // 结果、又会往池里写一条假的「凭据被拒」——用户看到的就是「有 2 个
          // 已保存的账号当前没有可用的 PAT」这种本该自动消失的提示。
          const credit = await store.credentialFor(accountId, sourcesOf(reg))
          if (credit === undefined) continue
          targets.push({ accountId, accountName: credit.accountName })
        }
        const modelIdOfTarget = target.modelId
        // 单账号走 `testOne`（不 sleep：没有「下一行」要等），整批走批量 runner。
        //
        // 整批把每一行的测量在**它测完的那一刻**写进快照：批量是串行的真实探针，
        // 一池六个号就是几分钟，界面据此逐行翻新状态（卡片在飞期间会重读快照）。
        // 等整批结束才一次性写，用户在那几分钟里看到的就是一张不动的表 ——
        // 那种「没有进度」和「卡死」在界面上分不出来，用户把它当成卡住过。
        /**
         * 只有**整批**才占进度槽；行内「测试」从来不是一批（结果直接回给按钮），
         * 所以它连槽都不碰。`batchId` 同时是所有权凭证：不是自己那一批就不能写/清。
         */
        const batchId = onlyAccountId === undefined ? beginPoolBatch(reg, 'test') : undefined
        /**
         * 每条结果的探针在**这一行测完的那一刻**定型并记下 `atMs`；批次收尾只
         * 复用同一批对象再合并一次，绝不再调用 `Date.now()` 重新打时间戳。
         *
         * 收尾重打时间戳会让早期行的旧结论获得比批次期间发生的 live 失败更晚的
         * `atMs`，从而绕过 `probeSupersedes` 的“观测时间不倒退”保护。
         */
        const probes: Record<string, QoderPoolProbe> = {}
        const rememberProbe = (row: QoderWebPoolTestRow): void => {
          const probe = poolProbeFromResult(row.result, Date.now())
          if (probe === undefined) return
          probes[row.accountId] = probe
          const applied = mergePoolProbes(reg, { [row.accountId]: probe })
          if (applied[row.accountId] === undefined) return
          void writePoolProbes(reg, applied)
        }
        const rows = await (async (): Promise<QoderWebPoolTestRow[]> => {
          try {
            return batchId === undefined
              ? await Promise.all(targets.map(async (target) => {
                  const row = await testOne(target, modelIdOfTarget, deps)
                  const probe = poolProbeFromResult(row.result, Date.now())
                  if (probe !== undefined) probes[row.accountId] = probe
                  return row
                }))
              : await testAllAccounts(targets, modelIdOfTarget, deps, row => {
                  recordPoolBatchRow(reg, batchId, row)
                  rememberProbe(row)
                })
          } finally {
            if (batchId !== undefined) endPoolBatch(reg, batchId)
          }
        })()
        /**
         * 收尾这一发同样要过合并关：`rows` 是测试途中逐个产生的，期间同一账号
         * 可能已经被一次真实请求记成更新的失败，那条不能被这里的旧值写回去。
         * 落盘只写被采纳的部分，免得重启后旧观测又变「新」。
         */
        void writePoolProbes(reg, mergePoolProbes(reg, probes))
        return rows
      },
      applyProbes: async (reg, probes) => {
        void writePoolProbes(reg, mergePoolProbes(reg, probes))
      },
      updateMembership: (reg, memberAccountIds, enabled) => {
        // 只送**本次真正变化的 pool 字段**；`mutateField` 会在串行队列里基于最新
        // settings row 合并到该区域的 pool 上，保留 targetModelId / orderAccountIds /
        // autoCheckin / probeInputTokens 等未被这次操作改动的字段，也不会拿旧
        // config 快照覆盖并发的其它写入。
        const poolPatch: Record<string, unknown> = { memberAccountIds: [...memberAccountIds] }
        if (enabled !== undefined) poolPatch['enabled'] = enabled
        return submitRegionSettings(reg, { pool: poolPatch })
      },
    }
  }

  function buildPoolDeps(): QoderPoolDeps {
    return {
      preferences: region => poolPreferencesOf(config, region),
      // 注意这里**没有** `catalog`：池的模型目录只有一份，就是交给卡片的
      // `deps.catalogs`（`displayModels`，完整目录）。issue #33 的教训见
      // `QoderPoolDeps` 里那段注释 —— 有第二份就一定会分叉。
      poolProbes: region => poolProbesOf(region),
      batchProgress: region => poolBatches[region],
      memberCredits: (region, accountIds) => poolMemberCredits(region, accountIds),
      cachedMemberCredits: (region, accountIds) => cachedMemberCredits(region, accountIds),
      pickAccount: (region, modelId) => pickPoolAccountId(region, modelId),
      credentialFor: (region, accountId) => stacks[region].store.credentialFor(accountId, sourcesOf(region)),
      probeOne: (region, credit, modelId) => probeThrough(region, credit, modelId),
      test: (region, modelId) => poolFor(region).test(region, modelId),
      checkinSupported: region => poolFor(region).checkinSupported(region),
      checkin: region => poolFor(region).checkin!(region),
      checkinState: region => checkinState[region],
      checkinSnapshot: region => checkinSnapshots[region],
      /**
       * 后台签到这一窗的进度（issue #36）。
       *
       * 答的是运行器**内存里**那份状态 —— 与 tick 更新的是同一个对象，所以卡片
       * 不必猜「上一拍处理过哪些账号」。开关关着、或今天还没跑过，都回
       * `undefined`：卡片把它渲染成「没有状态行」，而不是「0 / N」。
       */
      autoCheckinToday: region => {
        if (!autoCheckinEnabled(region)) return undefined
        const state = autoCheckinState[region]
        if (state === undefined) return undefined
        // 分母是随状态一起记下的，所以这一支在卡片的轮询里不需要枚举凭据库
        // （见 `AutoCheckinState.scopeSize`）。
        //
        // 但要**按窗**检查：一个做完的窗在下一拍之前（最多 `AUTO_CHECKIN_IDLE_MS`）
        // 不会被重写，于是新窗刚开的头半小时里，内存中的状态描述的仍是上一窗。
        // 把它当成今天汇报，就是卡片在 10:05 写着「今日：N 个全部已签」而下表每行
        // 都是「未签到」—— 见 `summaryForWindow` 的注释。
        return summaryForWindow(state, checkinWindowNow(region, Date.now()))
      },
      applyProbes: async (region, probes) => poolFor(region).applyProbes(region, probes),
      updateMembership: (region, memberAccountIds, enabled) => poolFor(region).updateMembership(region, memberAccountIds, enabled),
    }
  }

  /** Build the transfer deps once (region-dispatched). */
  const transferDeps: QoderTransferDeps = {
    exportAccounts: async region => {
      // 必须经 transferRecordsFor 投影成 transfer 文件形状（`access_token` /
      // `uid` / `nickname` / `domain`）。此前这里直接吐 vault 原始字段
      // （`pat` / `accountName` / `id`）——**既没有 domain，字段名也不是
      // snake_case**，于是导出物再导入时被区域门整批判 skipped
      // （导出即导入 = 0 条成功）。投影留在 transfer.ts（而非内联在此），
      // 是为了往返回归测试能直接走同一条代码路径。
      const { transferRecordsFor } = await import('./transfer.ts')
      const vault = await stacks[region].store.vaultAccounts()
      return { accounts: transferRecordsFor(region, vault) }
    },
    previewImport: async (_region, text) => {
      const { previewTransferFile } = await import('./transfer.ts')
      return previewTransferFile(text)
    },
    importAccounts: async (region, text, indexes) => {
      const { mergeTransferRecords } = await import('./transfer.ts')
      const { changes, skipped } = mergeTransferRecords(region, text, indexes)
      /**
       * 逐条写，成功一条记一条；`changes` 已按账号身份去重，所以「导入了几个」
       * 必须报真正写进库里的条数（而不是输入文件里的记录数）。写到一半被拒绝
       * （例如 vault 损坏导致严格写前读取报错）时，错误里要交代已经落盘几条 ——
       * 否则用户既不知道失败原因之外的进度，也无法判断要不要清掉半截导入。
       */
      let written = 0
      for (const entry of changes.values()) {
        try {
          await stacks[region].store.add(entry.pat, entry.accountName)
          written += 1
        } catch (error: unknown) {
          throw new Error(`import stopped after ${written} of ${changes.size} account(s): ${safeMessage(error)}`)
        }
      }
      return { imported: written, skipped }
    },
  }

  // Settings service (0.1.7+ `configure`/`mutate` surface; captured once the
  // optional `settings` service is actually present).
  interface SettingsRow { ns: string, value: Record<string, unknown> }
  interface SettingsShapes {
    describe(): SettingsRow[]
    mutate(ns: string, ops: Array<{ op: 'set', path: string[], value: unknown }>, options?: unknown): Promise<void>
  }
  let settingsService: SettingsShapes | undefined
  const settingsNsOf = settingsNs
  ctx.inject(['settings'], (sctx) => {
    settingsService = (sctx as unknown as { settings?: SettingsShapes }).settings
  })

  const pluginRow = (): SettingsRow | undefined => {
    if (settingsService === undefined) return undefined
    return settingsService.describe().find(row => String(row.ns) === settingsNs)
  }

  /**
   * Region settings writes run one at a time.
   *
   * Two writers that both read the same row and then `mutate` whole objects can
   * overwrite each other (e.g. deleting the selected account clears `accountId`
   * and `memberAccountIds` in two writes; without serialisation the second write
   * can resurrect the old `accountId`). The tail is kept fulfilled even when one
   * task rejects so a failed write never blocks later settings changes.
   */
  let settingsWriteTail: Promise<void> = Promise.resolve()
  function enqueueSettingsWrite(task: () => Promise<void>): Promise<void> {
    const run = settingsWriteTail.then(task)
    settingsWriteTail = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Two-level merge a settings field write, then `mutate` it (workbuddy's
   * `__save` contract, so a partial payload never deletes sibling regions).
   *
   * The read of the current row happens **inside** the serial queue, so every
   * writer merges onto the latest persisted value instead of a stale snapshot.
   */
  function mutateField(field: string, incoming: unknown): Promise<void> {
    return enqueueSettingsWrite(async () => {
      const row = pluginRow()
      if (row === undefined) throw new Error('settings namespace not yet available')
      const service = settingsService
      if (service === undefined) throw new Error('settings namespace not yet available')
      const current = unwrapVolatileDeep((row.value?.[field] ?? {}) as unknown) as Record<string, unknown>
      const patch = (incoming ?? {}) as Record<string, unknown>
      const merged: Record<string, unknown> = { ...current }
      const isPlain = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
      for (const [key, slot] of Object.entries(patch)) {
        const prior = current[key]
        if (!isPlain(prior) || !isPlain(slot)) {
          merged[key] = slot
          continue
        }
        const nextSlot: Record<string, unknown> = { ...prior, ...slot }
        // 区域槽里的 `pool` 是一层嵌套对象：局部 pool 补丁（如只改成员）也必须基于
        // 最新 row 合并，不能把其它 pool 字段一并替换掉。
        if (field === 'regions' && isPlain(prior['pool']) && isPlain(slot['pool'])) {
          nextSlot['pool'] = { ...prior['pool'], ...slot['pool'] }
        }
        merged[key] = nextSlot
      }
      await service.mutate(row.ns, [{ op: 'set', path: [field], value: merged }], undefined)
    })
  }

  const settingsDeps: QoderSettingsDeps = {
    describe: () => (settingsService === undefined ? [] : settingsService.describe()),
    set: async (field, value) => {
      // `regions` 走两级合并（兄弟区域不能被吃掉）；`sidebarPanel` 是顶层标量，
      // 没有兄弟槽，所以直接 set 到它自己那条路径上 —— 这正是 workbuddy
      // `__save` 对 `UPSTREAM_SWITCH_FIELDS` 的处理（每个都是完整独立的值，
      // `set` 在它自己的 path 上不可能覆盖旁边任何东西）。
      if (field === QODER_SIDEBAR_PANEL_FIELD || field === QODER_POLL_MINUTES_FIELD) {
        // 顶层标量：没有兄弟槽，直接 set 到它自己那条路径上 —— 这正是 workbuddy
        // `__save` 对 `UPSTREAM_SWITCH_FIELDS` 的处理（每个都是完整独立的值，
        // `set` 在它自己的 path 上不可能覆盖旁边任何东西）。
        const row = pluginRow()
        if (row === undefined) throw new Error('settings namespace not yet available')
        await settingsService!.mutate(row.ns, [{ op: 'set', path: [field], value }], undefined)
        return
      }
      if (field !== 'regions') throw new Error(`unsupported settings field: ${String(field)}`)
      await mutateField(field, value)
    },
  }

  /**
   * Write one region's settings patch.
   *
   * Only the region's own patch is submitted (not the whole old `regions` dict
   * built from an in-memory `config` snapshot): `mutateField` runs in the serial
   * queue and merges the patch onto the latest row's region slot, preserving
   * sibling regions and untouched fields. Returns the write Promise so callers
   * that clear selection/membership can await actual persistence.
   */
  async function submitRegionSettings(region: QoderRegion, patch: Record<string, unknown>): Promise<void> {
    await mutateField('regions', { [region]: patch })
  }

  /** Fresh per-account credit balances for the composer panel. */
  async function accountCreditsOf(region: QoderRegion, signal?: AbortSignal): Promise<QoderWebAccountCredit[]> {
    const store = stacks[region].store
    const accounts = await store.accounts(sourcesOf(region))
    const prefs = poolPreferencesOf(config, region)
    const probes = poolProbesOf(region)
    const now = Date.now()
    const targetModelId = poolTargetOf(region).modelId
    const selectedId = selectedAccountId(config, region)
    const sources = sourcesOf(region)
    const out: QoderWebAccountCredit[] = []
    /** 本次已经付过费的逐号 usage 读数：同步给共享排名快照，不再重复拉取。 */
    const readings = new Map<string, QoderPoolCredits>()
    const attemptedAccountIds: string[] = []
    for (const account of accounts) {
      const credit = await store.credentialFor(account.id, sources)
      const pat = credit?.pat
      if (!pat) continue
      attemptedAccountIds.push(account.id)
      let usage: QoderUsage | undefined
      try {
        usage = await stacks[region].upstream.fetchUsage(pat, signal)
      } catch {
        usage = undefined
      }
      const probe = probes[account.id]
      const excludedBy = exclusionOf(probe, now, targetModelId)
      const selected = account.id === selectedId || (account.source !== 'vault' && selectedId === undefined)
      const credits = usage === undefined ? undefined : creditsOf(usage)
      if (credits !== undefined) {
        readings.set(account.id, poolCreditsViewOf(region, account.id, usage!, now))
      }
      out.push({
        id: account.id,
        accountName: account.accountName || account.source,
        selected,
        ...excludedBy === undefined ? {} : { excludedBy },
        // 原始探针结论（不做目标模型过滤，与 AccountPool.tsx 的 stateColor
        // 吃到同一事实）——面板把「能不能用」折算成绿/红两种颜色。
        ...probe === undefined ? {} : { probeOutcome: probe.outcome },
        // 解禁时刻：原因里写「约 N 分钟后解禁」要的就是它。只有上游明确给过
        // retryAtMs 的探针才有；缺席时面板只显示原因，不编倒计时。
        ...probe?.retryAtMs === undefined ? {} : { retryAtMs: probe.retryAtMs },
        // 这个时刻是谁给的（issue #32）：上游申报 vs 签到快照推的，卡片要分开说。
        ...probe?.retrySource === undefined ? {} : { retrySource: probe.retrySource },
        ...credits === undefined ? {} : { credits: credits.total },
        // 组成（2026-12-04）：同一个 `creditsOf` 的拆包结果，免费带下来。只有真读到
        // usage 的行才有 —— 缺席表示「这个号这次没读成」，界面就不画组成行。
        ...credits === undefined ? {} : { creditPackages: credits.packages },
        // 专属积分包（issue #38）：**逐号各读自己那一份**。这张表本来就为每个号
        // 付了一次 usage 读数，所以多带这一个字段不增加任何上游调用 —— 而把它
        // 挂在区域级文档上就只能显示「读那份文档的那个号」的包，别的行全是错的。
        ...credits === undefined ? {} : credits.baseExpiresAtMs === undefined ? {} : { baseExpiresAtMs: credits.baseExpiresAtMs },
        ...credits === undefined ? {} : credits.dedicatedPackages === undefined ? {} : { dedicatedPackages: credits.dedicatedPackages },
      })
    }
    // 输入框面板的逐号余额是真实读到的：立刻写回三处共用的快照。否则这里刚
    // 显示的新数字要等到下一次后台/设置页刷新才影响选号，而面板可能正用旧
    // 快照的优先级标记「当前」。
    const atMs = Date.now()
    recordCreditLedgerSample(region, atMs, attemptedAccountIds, readings)
    if (readings.size > 0) {
      poolCreditsSnapshot[region] = readings
      poolCreditsSnapshotAt[region] = atMs
      poolCreditsRequested[region] = [...readings.keys()].join('\u0000')
      const stored: Record<string, QoderPoolCredits> = {}
      for (const [accountId, reading] of readings) stored[accountId] = reading
      void writePoolDocument(region, { creditSnapshot: { atMs, readings: stored } })
    }
    /**
     * 池开启时的**接管候选**：与请求路径/设置页共享同一个 picker 与同一份
     * 快照（requestModelId 用测试目标模型，因为这张表按它标记 excludedBy）。
     * 第一发仍打给选中号；只有第一发被排除时接管者才计费。
     */
    const priorityId = poolAllowsFailover(prefs)
      ? await pickPoolAccountId(region, targetModelId)
      : undefined
    /**
     * 每一发的第一击打给谁 —— 直接调 `resolveServing`，与 `src/shim.ts` 的
     * 请求路径逐字同判（同一个 `store.resolve`）。「在用」跟着第一击走，
     * 而不是跟着 picker 名次；只有第一击被排除**且池开着**时，实际买单的
     * 才是接管者 `priorityId`（全灭时无人 current）。
     */
    const firstShotId = (await resolveServing(region))?.id
    const firstShotExcluded = firstShotId !== undefined
      && exclusionOf(probes[firstShotId], now, targetModelId) !== undefined
    for (const row of out) {
      row.current = poolAllowsFailover(prefs) && firstShotExcluded
        ? priorityId === row.id
        : firstShotId === row.id
    }
    return out
  }

  /**
   * 一个区域的活动面：签到 + `VIEW_DETAILS` banner，供卡片「活动」区读。
   *
   * 复用 `resolveServing` 的同一份判定（settings → env → vault / 选中号），所以
   * 卡片上看到的「这一区有哪些活动」和用量面板读到的是同一个账号的活动。
   */
  async function campaignsOf(region: QoderRegion, signal?: AbortSignal): Promise<QoderCampaignFeed> {
    const serving = await resolveServing(region)
    // issue #47：这里是「未登录」的正常状态，不是上游故障。抛带 reason 的专用
    // 错误，让 /campaigns 路由回 401 + no-credential，卡片才能把「请添加 PAT」
    // 显示出来，而不是笼统的 HTTP 502。
    if (!serving) throw new QoderNoCredentialError()
    return stacks[region].upstream.fetchCampaignFeed(serving.pat, signal)
  }

  /**
   * 每区域共用一个只读可用性探测实例。
   *
   * `createAccountUsabilityProbe` 的判定缓存在闭包里：此前每次
   * `credentialRecoveryOf` 都新建一个，等于没有缓存——卡片轮询 `/usage` 时
   * 每个备用账号都会被重新打一遍上游。缓存键仍是「区域 + PAT 派生账号 id」，
   * PAT 换掉 id 就变，无需显式失效。
   */
  const usabilityProbes: Partial<Record<QoderRegion, ReturnType<typeof createAccountUsabilityProbe>>> = {}
  /** 按区域取账号与凭据，供探针与恢复建议共用；绝不改动选择。 */
  const probeStoreOf = (region: QoderRegion): QoderProbeStore => ({
    accounts: () => stacks[region].store.accounts(sourcesOf(region)).then(list => list.map(a => ({ id: a.id, accountName: a.accountName }))),
    credentialFor: (accountId: string) => stacks[region].store.credentialFor(accountId, sourcesOf(region)),
  })
  const usabilityProbeOf = (region: QoderRegion): ReturnType<typeof createAccountUsabilityProbe> =>
    (usabilityProbes[region] ??= createAccountUsabilityProbe({
      store: probeStoreOf,
      client: stacks[region].upstream,
    }))

  /**
   * 凭据被拒后的恢复建议：逐个探测本区域其余账号，只把**真正答过话**的那个
   * 承诺给用户。此前只建好了实现，路由依赖里却漏传了 `credentialRecovery`——
   * 正式 `/usage` 一直走「账号数 ≤ 1」的保守猜测，永远不会实测备用账号。
   */
  async function credentialRecoveryOf(region: QoderRegion, rejectedAccountId: string): Promise<QoderWebRecovery> {
    return resolveCredentialRecovery({
      region,
      store: probeStoreOf(region),
      rejectedAccountId,
      probe: usabilityProbeOf(region),
    })
  }

  /** The serving credential for a probe route (region's selection). */
  async function probeModelOf(region: QoderRegion, modelId: string, signal?: AbortSignal): Promise<QoderWebProbeResult> {
    const serving = await resolveServing(region)
    if (!serving) return { modelId, outcome: 'credential-rejected', message: '未配置凭据' }
    return probeThrough(region, { pat: serving.pat, accountName: serving.accountName }, modelId, signal)
  }

  // 宿主存活心跳：卡片用于「存活判定 / 一键不再显示」。
  void writeHostHeartbeat().catch(() => {})

  // 浏览器路由（webServer 可选注入；缺失时卡片读镜像即可）。
  ctx.inject(['webServer'], (ctxWithWeb) => {
    registerQoderWebRoutes(ctxWithWeb, {
      regionEnabled: region => regionEnabled(config, region),
      regionCreditsShown: region => regionCreditsShown(config, region),
      regionCampaignsShown: region => regionCampaignsShown(config, region),
      creditPosition: region => creditPosition(config, region),
      // GLOBAL，所以不带区域参数。`=== true`（见 `sidebarPanelEnabledOf`），
      // 不是 `!== false`：这一行占的是所有 bundle 共用的侧边栏座位，缺席必须
      // 读成「没要」。字段是 volatile，所以读取时先解包。
      sidebarPanelEnabled: () => sidebarPanelEnabledOf(config),
      // GLOBAL：与 sidebarPanel 同层，两个区域共用一条节奏（见 schema 注释）。
      pollMinutes: () => pollMinutesOf(config),
      lastQuotaExhaustion: region => quotaExhaustionByRegion[region],
      creditUsage: region => ({
        ledger: creditLedgers[region] ?? emptyCreditLedger(),
        alerts: creditAlertsOf(config, region),
      }),
      // 按对话统计的历史由设置面板按需读取；/usage（含 fast）只带轻量余额/总账。
      creditHistory: region => ({
        conversation: conversationCreditWebSummaryOf(region),
      }),
      roundCredits: refs => roundCreditsOf(refs),
      regionUsable: (region, usable) => {
        if (!usable) log(`region ${region} is signed out`)
      },
      store: accountDeps,
      credentialSources: sourcesOf,
      selectedAccountId: region => selectedAccountId(config, region),
      // 删除账号后清掉指向它的区域选择：凭据没了，这个选择也没意义了。写 `''`
      // 而不是删键——`''` 就是「自动」，正是 `writeAccountSlot` 在用户选「自动」
      // 时写的那个值，两条路径落到同一状态。
      clearSelection: region => submitRegionSettings(region, { accountId: '' }),
      // 卡片读的是**完整目录**（displayModels），不是过滤后的运行时目录。
      catalogs: {
        cn: { current: () => [...displayModels('cn')] },
        global: { current: () => [...displayModels('global')] },
      },
      contextBudgets: region => contextBudgetsOf(config, region),
      thinkingEfforts: region => thinkingEffortsOf(config, region),
      offModelKeys: region => offModelKeysOf(config, region),
      imageModelKeys: region => imageModelKeysOf(config, region),
      imageSelectionSaved: region => imageSelectionSavedOf(config, region),
      enabledModelKeys: region => enabledModelKeysOf(config, region),
      discoverModels,
      refreshModels: refreshRegionForRoute,
      usage: usageEntryOf,
      // /usage 路由每次请求先现场刷一次积分再读缓存（对齐 workbuddy）。此前
      // 缓存只在四个时机被写，聊天扣费后触发器数字永远不变，而面板表格（每
      // 账号现场读）会变 —— 同一个账号两个数（用户实拍 800 vs 738）。
      // 走合流版：卡片/composer/面板会几乎同时打到同一区域。
      refreshUsage: refreshUsageCoalesced,
      credentialRecovery: credentialRecoveryOf,
      probeModel: probeModelOf,
      accountCredits: accountCreditsOf,
      campaigns: campaignsOf,
      pool: buildPoolDeps(),
      transfer: transferDeps,
      accountValidation: accountValidationDeps,
      settings: settingsDeps,
      logger: log,
    })
  })

  // 0.1.7 在每次设置写入后发 `loader/volatile-update`；借此收敛目录/注册/用量。
  ;(ctx as unknown as { on(name: string, listener: () => void): unknown })
    .on('loader/volatile-update', () => {
      applySelection(config)
      // 自动签到的开关也住在同一个 volatile 槽里，所以拨动它（以及改动成员名单）
      // 在这里就生效，不必重启。
      syncAutoCheckin()
    })

  // 析构：关闭 shims + 清心跳（副作用一次执行）。
  let disposed = false
  ctx.effect(() => () => {
    if (disposed) return
    disposed = true
    // 卸载时直接停掉自动签到：另一个 effect 的清理顺序由宿主决定，不能只置
    // `stopped` 而把已经开跑的后台批次放到自然结束。
    stopAutoCheckin()
    for (const region of QODER_REGIONS) {
      const timer = poolCreditsRefreshTimers[region]
      if (timer !== undefined) clearTimeout(timer)
      delete poolCreditsRefreshTimers[region]
    }
    for (const region of QODER_REGIONS) void stacks[region].shim.close()
    void clearHostHeartbeat().catch(() => {})
  })

  // -------------------------------------------------------------------------
  // 每区域 shim 就绪后注册 provider
  // -------------------------------------------------------------------------

  void Promise.all(QODER_REGIONS.map(region => stacks[region].shim.ready))
    .then(async () => {
      if (stopped) return

      try {
        const adapters = {} as Record<QoderRegion, QoderAdapter>
        for (const region of QODER_REGIONS) {
          adapters[region] = createQoderAdapter({
            shim: stacks[region].shim,
            catalog: stacks[region].catalog,
            provider: QODER_PROVIDERS[region],
            displayName: QODER_PROVIDER_DISPLAY_NAMES[region],
            resolveAttachments: () => ctx.get('attachments'),
            // issue #24：重试预算可配（缺省 = 宿主默认，与升级前一致）。
            retryPolicy: retryPolicyOf(config, region),
            retryPolicyPath: `dsh-connect-qoder regions.${region}.retry`,
            // 逐模型的默认思考档位：用户在卡片里为某个模型选过档位时，那一次选择
            // 就是这个模型的默认值；没选过的模型跟随上游自己声明的默认档
            // （`src/default-effort.ts`）。适配器把它报给宿主，宿主的模型选择器
            // 于是显示那一档而不是「Default」，请求里也会带上它。
            defaultThinkingEfforts: () => thinkingEffortsOf(config, region),
          })
          stacks[region].adapter = adapters[region]
        }
        invalidateCatalog = () => {
          for (const region of QODER_REGIONS) adapters[region].invalidate()
        }

        const releaseAdapter = {} as Record<QoderRegion, (() => void) | undefined>
        let releaseDirectory: (() => void) | undefined
        try {
          for (const region of QODER_REGIONS) {
            releaseAdapter[region] = registration[region].adapter = ctx.llm.registerAdapter([QODER_PROVIDERS[region]], adapters[region].adapter)
          }
          // registerConfigurableProviders 一次登记**两个区域**的 provider 条目
          // （map 遍历 QODER_REGIONS），所以这里只有**一个**句柄。它沿用
          // `registration.cn.directory` 这个槽位只是为了不新增字段：整个目录
          // 条目集由这一个句柄持有，并按区域整体 replace（见 syncRegionRegistration）。
          // 不要读成「global 漏了 directory 句柄」。
          releaseDirectory = registration.cn.directory = ctx.llm.registerConfigurableProviders(
            QODER_REGIONS.map(region => ({
              provider: QODER_PROVIDERS[region],
              displayName: QODER_PROVIDER_DISPLAY_NAMES[region],
              settingsNs,
              settingsPath: [],
              declared: false,
            })),
          )
        } finally {
          const missing = QODER_REGIONS.some(region => releaseAdapter[region] === undefined) || releaseDirectory === undefined
          if (missing) {
            for (const region of QODER_REGIONS) releaseAdapter[region]?.()
            releaseDirectory?.()
          }
        }

        ctx.effect(() => () => {
          for (const region of QODER_REGIONS) releaseAdapter[region]?.()
          releaseDirectory?.()
        })

        syncRegionRegistration(config)

        ctx.llm.registerModelDiscovery(settingsNs, async (request, signal) => {
          const region = regionOfProvider(request.provider ?? '')
          if (region === undefined) return []
          if (!regionEnabled(config, region)) return []
          try {
            const models = await discoverModels(region, signal)
            const saved = new Set(enabledModelKeysOf(config, region))
            return deriveCatalog(models, saved.size > 0 ? saved : initialEnabledKeys(models)).map(model => ({
              id: model.key,
              name: modelDisplayName(model),
              contextWindow: model.contextWindow,
              maxTokens: model.maxOutputTokens,
              inputModalities: model.supportsImages ? ['text', 'image'] : ['text'],
            }))
          } catch {
            return []
          }
        })
      } catch (error: unknown) {
        ctx.logger.error('dsh-connect-qoder: provider registration failed', error)
        return
      }

      // 每区域异步刷新目录（失败静默，fallback 目录继续服务）。
      for (const region of QODER_REGIONS) refreshModels(region)
    })
    .catch((error: unknown) => {
      ctx.logger.error('dsh-connect-qoder: loopback endpoint failed to start; providers not registered', error)
    })

  /**
   * One batch result → a persisted pool probe.
   *
   * `atMs` must be the observation time captured when this row completed; callers
   * must not re-stamp an older row with `Date.now()` during batch finalisation
   * (that would defeat `probeSupersedes`'s "observation time never goes backwards"
   * guard and overwrite a newer live probe).
   */
  function poolProbeFromResult(result: QoderWebProbeResult, atMs: number): QoderPoolProbe | undefined {
    // 上游没发出请求、只是本方这一刻取不到凭据的传输失败行不能当成模型结论
    // 落盘——服务器删除/切换凭据期间会短暂出现，写成 credential-rejected 会把
    // 账号永久排除。与 account-pool-run 的 isTransportFailure 同一条判据。
    if (result.outcome === 'credential-rejected' && result.message?.startsWith('no stored credential') === true) {
      return undefined
    }
    return {
      outcome: result.outcome,
      atMs,
      source: 'test-batch',
      // 探针结果本来就带 modelId（测的就是某个模型），此前在这里被丢掉，
      // 于是落盘成一条**无作用域**的结论：模型 A 可用、模型 B 429，表格
      // 在两行都写「可用」。写进来是作用域的一半，另一半在读侧
      // （exclusionOf 的 modelId 参数）—— 只改一侧等于没改。
      ...(result.modelId === '' ? {} : { modelId: result.modelId }),
      ...(result.retryAtMs === undefined ? {} : { retryAtMs: result.retryAtMs }),
      // 解禁时刻的来源也要落盘（issue #32）：`retry-after` / `upstream-message`
      // 是上游给的，`quota-refresh` 是快照推的 —— 卡片要分开说，不能混成一句。
      ...(result.retrySource === undefined ? {} : { retrySource: result.retrySource }),
      // issue #32 第一条建议：探针这条路上同样会有「上游没说、快照也没有」的
      // 兜底冷却。与真实请求路径共用同一个判据函数，两条路才不会对同一件事
      // 给出两种说法。
      ...fallbackCooldownOf(result.outcome, result.retryAtMs, result.retrySource),
      // 排队信息（issue #26）：上游说「排在第 1027 位」是要显示给人看的。
      ...(result.queue === undefined ? {} : { queue: result.queue }),
      ...(result.message === undefined ? {} : { message: result.message }),
    }
  }
}

const FAIL_OVER_OUTCOME: Record<string, QoderWebProbeOutcome> = {
  // `auth` 不在这张表里：它要分「确认过」与「只是状态兜底猜的」两种处置，
  // 由 credentialOutcomeOf 按上游状态/业务码判定（issue #6）。放进表里就会
  // 又变成一张「一律永久排除」的表。
  'rate-limited': 'rate-limited',
  'quota-exhausted': 'out-of-credit',
  network: 'unavailable',
  transient: 'unavailable',
}

/**
 * 「凭据被拒」这条结论**有没有凭据**。
 *
 * `auth` 这个 kind 只说「像凭据问题」，不说「凭什么」。两种来源的处置必须不同
 * （issue #6）：
 *
 * - **业务码 `105` 确认**（官方码表：登录态或 Access Token 已过期）—— 令牌真的
 *   被拒了，等也没用，永久剔除是对的。
 * - **HTTP 401** —— 401 在这套上游语义里就是凭据被拒，同样永久剔除。
 * - **只是 HTTP 403 兜底猜的**（`classifyHttpStatus` 的 `401/403 → auth`）——
 *   上游把「当日用量用尽」「排队中」「限流」也装在 403 里（实测 403 + 码 110 /
 *   10605）。此时永久剔除会把一个几分钟到几小时就自愈的账号踢出池，而且
 *   **不自愈**：用户被要求换 PAT，换了也没用（问题从来不在凭据）。
 *
 * 所以这里只把**确认过**的拒绝记成永久排除，没确认的降级为冷却（`unavailable`
 * ⇒ `exclusionOf` 走冷却期，到期自动回池）。
 *
 * `context` 缺席（旧调用方 / 不知道来源）时保持原语义：永久排除 —— 宁可多剔除，
 * 也不让一个坏账号一直留在池里被反复选中。
 */
export function credentialOutcomeOf(
  context?: { status?: number | undefined, code?: string | undefined },
): QoderWebProbeOutcome {
  if (context === undefined) return 'credential-rejected'
  if (context.code === '105') return 'credential-rejected'
  if (context.status === 401) return 'credential-rejected'
  return 'unavailable'
}

/**
 * 一次**真实请求**失败要写进账号池的那条测量；kind 不可映射时返回 undefined
 * （不写：内容策略拒绝是「这一次输入」的事实，不是账号的事实，见
 * `exclusionOf` 的 policy-rejected 分支）。
 *
 * 抽成模块级纯函数并导出，是因为它此前是 `onServingFailure` 里的一段内联字面量，
 * 而那段代码有一个**已经发生过的**缺陷：上游原文被丢掉（参数写成 `_message`），
 * 于是池里只有一句结论、没有依据 —— 用户实拍那条 `credential-rejected` 记录连
 * `message` 都没有，卡片只能空口指控「PAT 被拒」，而真相（`code 110` 当日用量
 * 用尽）就在被丢掉的那串字符里。探针路径早就带原文（`redactUpstreamText`），
 * 两条路径写同一个文件却只有一个带。
 *
 * 按本项目的既有教训（「判据与动作打包，于是动作有没有真的发生也能被断言」），
 * 把它做成可测函数而不是留在接线里：接线变异掉，测试照样全绿过一次了。
 *
 * `context`（上游状态 + 业务码）决定「凭据被拒」是永久排除还是冷却，见
 * {@link credentialOutcomeOf}。
 */
export function liveRequestProbe(
  kind: UpstreamErrorKind,
  message: string,
  modelId?: string,
  context?: {
    status?: number | undefined
    code?: string | undefined
    /** 上游申报的等待时长（毫秒），issue #26。 */
    retryAfterMs?: number | undefined
    /** 上游说「我在排队」的证据，issue #26。 */
    queue?: { isQueued: boolean, queueCount?: number, queueType?: string, retryAfterSeconds?: number, serviceAvailable?: boolean } | undefined
    /**
     * 「当日用量用尽」的恢复时刻（签到快照里的 `refreshAtMs`），issue #32。
     *
     * 真实请求撞 `110` 时，上游报文里**没有**等待时长（那是 `10605` 排队信封
     * 才有的字段），于是这条路径此前只能落一条没有 `retryAtMs` 的记录，池子
     * 按 30 分钟兜底 —— 一个要等到次日窗口才恢复的号，每 30 分钟被真实请求
     * 撞一次。探测路径（`probeThrough`）早就接上了这个值，真实路径没有。
     *
     * 只在 `out-of-credit` 时采用，与 {@link cooldownOf} 同一顺序：上游申报的
     * 时长优先，其次才是快照推出来的窗口时刻。
     */
    quotaRefreshAtMs?: number | undefined
  },
): QoderPoolProbe | undefined {
  // 排队优先（issue #26）：上游明说「在排队、服务是好的、30 秒后再来」，
  // 那就不该被记成「连不上上游」（`unavailable`）。上游自己的话比 kind 更具体。
  //
  // 但「排队」有两个形态，必须分开（issue #29）：
  // - `serviceAvailable: true` → `queued`：等一等就好，换号也有意义；
  // - `serviceAvailable: false` → `unavailable`：上游整体在拒服务
  //   （现场 `queueCount: 0`），换号、换 PAT 都无效。记成账号级 `queued`
  //   会让用户以为自己的凭据坏了。
  const queuedByFlag = context?.queue?.isQueued === true
  // issue #44：`10605` 官方定义就是「模型请求排队」（docs.qoder.com/sdk/errors），
  // 是**业务码**层面的排队事实。现场报文被 UI 截断/内层形态导致 `queueOf` 没能
  // 读出 `isQueued` 时，仅靠 flag 会把明确的 403+10605 答复误判成
  // `transient → unavailable` →「连不上上游——上游没有给出可用答复」（两句都错）。
  // 所以业务码 10605 也作为排队信号：它比 flag 弱（flag 带 serviceAvailable 等
  // 更具体的信息），但比「按 kind 猜」强，且只认上游自己给的业务码，不猜字段。
  const queued = queuedByFlag || context?.code === '10605'
  // 「上游整体拒服务」只在 flag 明确给了 serviceAvailable:false 时成立（issue #29）。
  // 业务码 10605 这条兜底路没有 serviceAvailable 证据，不能据此判成整体不可用。
  const upstreamDown = queuedByFlag && context?.queue?.serviceAvailable === false
  const outcome = queued
    ? upstreamDown ? 'unavailable' : 'queued'
    : kind === 'auth' ? credentialOutcomeOf(context) : FAIL_OVER_OUTCOME[kind]
  if (outcome === undefined) return undefined
  const now = Date.now()
  const retryAfterMs = context?.retryAfterMs
  // 「什么时候能再用」有两个来源，必须分清（issue #32）：
  // - 上游申报的等待时长（排队信封）—— 上游明说的时间；
  // - 签到快照里的当日窗口结束时刻 —— **本地推算**的时间（上游只在活动页
  //   给过「次日 10:00」这种口径，`110` 报文本身不带时刻）。
  // 顺序与 `cooldownOf` 一致：申报值优先。`retrySource` 一路带到卡片，否则
  // 用户会把「快照推的」读成「上游说的」。
  const quotaRefreshAtMs = context?.quotaRefreshAtMs
  const retry = retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0
    ? { retryAtMs: now + retryAfterMs, retrySource: 'upstream-reported' as const }
    : outcome === 'out-of-credit' && quotaRefreshAtMs !== undefined && Number.isFinite(quotaRefreshAtMs)
      ? { retryAtMs: quotaRefreshAtMs, retrySource: 'quota-refresh' as const }
      : {}
  return {
    outcome,
    atMs: now,
    source: 'live-request',
    // 真实请求能说出「哪个模型」时就带上；说不准就不写（而不是写个猜的）。
    // 缺省时这条结论适用于任何模型，是修复前的粗糙行为，不是「所有模型都同意」。
    ...(modelId === undefined || modelId === '' ? {} : { modelId }),
    // 上游申报的等待时刻（issue #26）：上游说「等 30 秒」就是等 30 秒。此前这条
    // 路把申报值丢了，池子按 30 分钟兜底 —— 差 60 倍。
    // issue #32：申报值缺席时，`out-of-credit` 用签到快照的当日窗口时刻，别退
    // 回 30 分钟。
    ...retry,
    // issue #32 第一条建议：连窗口时刻都没有时，这次排除走的是**本地兜底节奏**。
    // `retryAtMs` 继续缺席（那个字段只放上游/推算给出的时刻），改用 `retrySource`
    // 留下痕迹 —— 否则它与「上游没说、我们也不打算再试」在数据里长得一模一样。
    ...fallbackCooldownOf(outcome, retry.retryAtMs, retry.retrySource),
    ...queued
      ? {
          queue: {
            ...context?.queue?.queueCount === undefined ? {} : { queueCount: context.queue.queueCount },
            ...context?.queue?.queueType === undefined ? {} : { queueType: context.queue.queueType },
          },
        }
      : {},
    // 空串不写：那是「没有原因」，与「原因是空」是两件事（卡片按 undefined 说
    // 「上游未给出」）。非空一律脱敏后带上 —— pt- 形态的凭据绝不能进落盘文件。
    ...(message === '' ? {} : { message: redactUpstreamText(message) }),
  }
}

/**
 * 一次真实请求的失败要不要记成**区域级**的「上游报额度耗尽」通知。
 *
 * 与 {@link liveRequestProbe} 的分工：那条按**账号**记、供池换号决策用，且有
 * 两道门（池关不记盘、非成员不记）；这条按**区域**记、纯粹给 UI 看——池关着时
 * 一次 code 110 的失败此前在任何面板上都无处显示（0.7.x 的「今日额度疑似已
 * 用尽」胶囊拆掉后留下的缺口）。只要 `kind` 是 `quota-exhausted`（上游业务码
 * 命中配额族）就记，展示口径「最近一次」——上游恢复正常不会主动通知，所以不
 * 设失效时刻，事实性由时间戳保证。
 *
 * 抽成纯函数的理由同 `liveRequestProbe`：接线变异掉时测试仍能钉住判据。
 */
export function liveQuotaExhaustion(
  kind: UpstreamErrorKind,
  message: string,
  context: { status?: number | undefined, code?: string | undefined } | undefined,
  nowMs: number,
): QoderWebQuotaExhaustion | undefined {
  if (kind !== 'quota-exhausted') return undefined
  return {
    ...(context?.code === undefined || context.code === '' ? {} : { code: context.code }),
    message: redactUpstreamText(message),
    atMs: nowMs,
  }
}

/** 「这个区域此刻允不允许替用户换号」所需要的那一个偏好位。 */
export interface PoolGate {
  enabled: boolean
  memberAccountIds: readonly string[]
}

/**
 * **池开关是换号的唯一授权。** 关闭时不得改用任何别的账号。
 *
 * 这一条此前**缺着**：`nextFailoverCredential` 只读成员名单、从不读
 * `enabled`，于是「关掉账号池」这个最核心的开关**对换号完全无效** —— 只要
 * 成员非空，插件就永远在失败后悄悄换到另一个 PAT 计费，而用户以为自己关掉了
 * 自动行为。默认值是 `enabled: false`，所以这是**每一条全新安装**都在踩的路径。
 *
 * 注意作用域：签到/测试这两个**手动**批量动作**不**挂在这个开关上 —— 它们由
 * 用户亲手点击，不属于「插件替你决定」。只有换号与失败记录设门。
 */
export function poolAllowsFailover(prefs: PoolGate): boolean {
  return prefs.enabled
}

/**
 * 该不该把一次「正在服务的请求失败」记成池状态。
 *
 * 两条守卫各挡一类误伤：
 *
 *  1. **池关不记**：关掉池子意味着插件不再替用户选号、也不再替用户换号。此时
 *     仍把失败写进池状态，用户下次开池会看到一堆根本没参与过任何决策的「上次
 *     失败」，也与「关了就完全回到手动选号」这条承诺冲突。
 *  2. **非成员不记**：勾选成员就是「我同意让这些号参与」。没勾的号不该因为一次
 *     恰好用了它的请求就被判出池 —— 那等于把用户没授权的开销当成默认值。
 *
 * `invalid-request` 一类不必在这里再挡：shim 的 `isFailoverEligible` 已经排除过
 * 它们（400 换谁都是 400），`liveRequestProbe` 不会为它们产出记录。
 */
/** 绑定错误消息的兜底展示文本（不吞掉 Error 的 message）。 */
function safeMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function shouldRecordPoolFailure(prefs: PoolGate, accountId: string): boolean {
  if (!prefs.enabled) return false
  if (accountId === '') return false
  return prefs.memberAccountIds.includes(accountId)
}

/**
 * 一条换号播报的去重键：**同一个事实**才合并。
 *
 * 键里刻意含接管账号与失败种类：换成另一个账号回答、或失败原因变了
 * （限流 → 用尽），都是新事实，应当再说一次。反之，一次 Agent 回合里十几轮
 * 调用都以「A 用尽 → B 回答」进行时，它们只是同一件事重复了十几遍。
 */
export function failoverAnnounceKey(input: {
  fromAccountId: string
  toAccountId: string
  kind: string
}): string {
  return `${input.fromAccountId}\u0000${input.toAccountId}\u0000${input.kind}`
}

/**
 * 记录并回答「这条播报是否应当发出」：第一次 true，之后同一个键 false。
 *
 * `seen` 是调用方的有界 Map（值只当作插入顺序序号用，不参与判断）。重复的键会
 * 被重新插入，从而在超限淘汰时保住仍然活跃的那一条。
 */
export function shouldAnnounceFailoverOnce(
  seen: Map<string, number>,
  input: { fromAccountId: string, toAccountId: string, kind: string },
): boolean {
  const key = failoverAnnounceKey(input)
  if (seen.has(key)) {
    seen.delete(key)
    seen.set(key, 0)
    return false
  }
  seen.set(key, 0)
  while (seen.size > FAILOVER_ANNOUNCE_MAX_ENTRIES) {
    const oldest = seen.keys().next()
    if (oldest.done === true) break
    seen.delete(oldest.value)
  }
  return true
}

/** 某个账号不再被排除时，把它参与过的播报记录一并清掉（下一次重新播报）。 */
export function clearAnnouncedFailoversFrom(seen: Map<string, number>, accountId: string): void {
  const prefix = `${accountId}\u0000`
  for (const key of [...seen.keys()]) {
    if (key.startsWith(prefix) || key.includes(`\u0000${accountId}\u0000`)) seen.delete(key)
  }
}

/**
 * @deprecated 用 {@link quotaRefreshOfAccount}（按账号 id）或
 * {@link quotaRefreshOfStored}（再叠一层磁盘）。
 *
 * 保留它只为**不删已发布过的导出**（1.17.4 的 `lib/index.d.ts` 里有这个名字，
 * 补丁版本不该把它拿走）。但它正是 issue #32 那个坑的形状：它替调用方把 PAT
 * 派生成 id，而真实请求路径手里**本来就是 id** —— 再派生一次得到
 * `pat-<hash(pat-…)>`，永远取不到，修复静默失效而纯函数测试全绿。
 *
 * 只在你手里确实是 PAT 时用它；其余情况直接用 id 那个入口。
 */
export function quotaRefreshOf(
  snapshot: Readonly<Record<string, { refreshAtMs?: number }>> | undefined,
  pat: string,
): { quotaRefreshAtMs?: number } {
  return quotaRefreshOfAccount(snapshot, qoderAccountId(pat))
}

/**
 * 「当日用量用尽」(code 110) 的恢复时刻，从签到快照按**账号 id** 取。
 *
 * 上游在签到报文里给了这个时刻（`daily.endAt`），签到批次把它存进快照；这里
 * 就按 id 取。取不到时返回 `{}`（不传）—— 这是**故意的保守**：宁可用 30 分钟
 * 兜底，也不在本机编一个「次日零点」。官方页面上那个数字才是准的，编出来的会
 * 让用户在错的时间回来（与 `cooldownOf` 的既有注释同一条规矩）。
 *
 * ⚠️ **键是账号 id（`pat-…`），不是 PAT**，这是 issue #32 那个坑：真实请求路径
 * （`onServingFailure`）只拿得到 `accountId`，而探测路径手里是 PAT。曾经有一个
 * 内部先 `qoderAccountId(pat)` 再取的入口，把 `pat-abc…` 再哈希一次得到
 * `pat-<hash(pat-…)>`，于是永远取不到、修复静默失效（纯函数测试还全绿）。
 * 现在派生一律由**调用方**做，本函数只认 id —— 少一个入口就少一处能踩。
 */
export function quotaRefreshOfAccount(
  snapshot: Readonly<Record<string, { refreshAtMs?: number }>> | undefined,
  accountId: string,
): { quotaRefreshAtMs?: number } {
  const refreshAtMs = snapshot?.[accountId]?.refreshAtMs
  return refreshAtMs === undefined ? {} : { quotaRefreshAtMs: refreshAtMs }
}

/**
 * 同上，但在进程内快照之外再看一眼**落过盘**的窗口时刻（issue #32 第三条）。
 *
 * 为什么需要第三个入口：`checkinSnapshots` 是进程内对象，注释里也写了「重启后
 * 由下一次签到重新写入」。而 110 的兜底冷却恰恰只在「窗口时刻不知道」时生效 ——
 * 于是进程一重启兜底就必然生效，用户看到的就是「这个号每半小时被试探一次」。
 * 窗口时刻本身是一个**绝对时间点**（上游活动行的 `endAt`），它跨重启仍然成立。
 *
 * 顺序：进程内快照优先（它带今天的 `claimed` 语境），其次磁盘。两者都没有时
 * 返回 `{}`，让调用方走兜底 —— 与这套代码一贯的「宁缺勿错」同规。
 */
export function quotaRefreshOfStored(
  snapshot: Readonly<Record<string, { refreshAtMs?: number }>> | undefined,
  stored: Readonly<Record<string, number>> | undefined,
  accountId: string,
  nowMs: number = Date.now(),
): { quotaRefreshAtMs?: number } {
  const fromSnapshot = quotaRefreshOfAccount(snapshot, accountId)
  if (fromSnapshot.quotaRefreshAtMs !== undefined) return fromSnapshot
  const fromDisk = stored?.[accountId]
  // 已经过去的窗口时刻不算数：拿一个旧日期去当「下次恢复时刻」会让这个号被
  // 判到很久以后才解禁，而那时上游早就恢复了。
  return fromDisk === undefined || fromDisk <= nowMs ? {} : { quotaRefreshAtMs: fromDisk }
}
