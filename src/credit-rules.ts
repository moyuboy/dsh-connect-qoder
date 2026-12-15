/**
 * 积分口径的唯一实现（宿主与 CLI 共用）。
 *
 * 纯模块：不读文件、不联网、不引用宿主 peer，可被单元测试直接 import。
 *
 * ## 已确认的口径（不可在此模块之外另算一份）
 *
 * - **合计** = `userQuota`（基础）+ `addOnQuota`（加量）+ **计入合计的专属积分**。
 *   专属积分按标题判定：中/英任一命中 `/qwen/iu` 的计入（Qwen 系模型就是本插件
 *   在 DSH 里提供的模型，这笔额度会被真正花掉）；其余（如只在 Qoder Bot 界面
 *   抵扣的「Qoder Bot 专属积分」）只展示、不计入。标题缺席时按不计入处理 ——
 *   宁可少算，也不多报一笔花不出去的钱。
 * - **团队资源包**（`orgResourcePackage`）只展示、不计入合计；`counted: false`，
 *   且仅在 `available !== false` 时出现在 `packages` 里（字段缺席不构成停用证据）。
 * - **基础积分到期**（`baseExpiresAtMs`）：`userQuota` 自身没有有效期字段，基础
 *   积分随套餐周期走，周期边界是上游同级的 `expiresAt` → `refreshAt`；只有
 *   `packages` 里真的有 `base` 时才带该字段。`planExpiresAtMs` 与专属积分的
 *   `expiresAtMs` 同样走 `usableCreditExpiryMs` 过滤，哨兵 / 非正数 / 非有限值
 *   一律省略字段（由界面显示「未知」）。
 * - **数值**：只接受有限数（`NaN` / `Infinity` 按缺席处理，不进入 `total` 与
 *   `packages`）。`remaining` 缺席不折成 0。
 *
 * 排序分值由调用方从 `creditsOf(usage).total` 取得（`scoreOf`），因此口径变化会
 * 自动同步；本模块不参与排序本身。
 */

import type { QoderUsage } from './upstream.ts'
import type { QoderWebCredits, QoderWebCreditPackage, QoderWebDedicatedPackage } from './status-paths.ts'

/**
 * 「一个时刻能不能当作可见的到期时间」的上界。
 *
 * 上游会用 `253402214400000`（= 9999-12-31T23:59:59.999Z）表示**没有到期**。
 * 直接渲染出来会把「永不到期」写成「9999 年 12 月 31 日」，比不显示更糟；把它
 * 当成 0 又会读成「1970 年就过期了」。所以只接受 (0, 9000 年) 区间里的值，
 * 其余一律视为「上游没给出有效时刻」，由界面显示为未知。
 */
const CREDIT_EXPIRY_MAX_MS = Date.UTC(9000, 0, 1)

/** 计入合计的专属积分：标题中英任一命中即计入。 */
const DEDICATED_COUNTED_TITLE = /qwen/iu

/** 只接受有限数字；NaN / Infinity / 其它类型一律视为缺席。 */
function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 一个时刻能不能当作「可见的到期时间」。
 *
 * 返回 `undefined` 时，调用方/界面按「上游未返回有效时刻」处理（未知），
 * 绝不拿别的积分桶的时刻顶替。
 */
export function usableCreditExpiryMs(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  return value < CREDIT_EXPIRY_MAX_MS ? value : undefined
}

/**
 * 基础积分（`userQuota`）的到期时刻，或 `undefined`（上游没给出可用时刻）。
 *
 * `userQuota` 自身没有有效期字段（实测只有 `total` / `used` / `remaining` /
 * `percentage` / `unit`）。基础积分随套餐周期走，周期边界是同级的 `expiresAt`
 * （结束）→ `refreshAt`（重置）。两者都无法用作有效时刻时就是未知，绝不拿
 * 加量 / 团队 / 专属积分的时刻顶替。
 */
export function baseCreditExpiresAtMs(usage: QoderUsage | null | undefined): number | undefined {
  if (usage === null || usage === undefined || typeof usage !== 'object') return undefined
  return usableCreditExpiryMs(usage.expiresAt) ?? usableCreditExpiryMs(usage.refreshAt)
}

/**
 * 决定一笔专属积分要不要进合计。
 *
 * 只看**标题**（zh / en 任一命中 `qwen`）：`id` / `name` 是活动流水号，不承载
 * 语义；标题是上游对外展示、也是用户辨认「这笔钱能花在哪」的依据。标题缺失或
 * 结构异常时返回 false（不计入）。
 */
export function dedicatedCountedInTotal(entry: unknown): boolean {
  if (!isRecord(entry)) return false
  const title = entry['title']
  if (!isRecord(title)) return false
  for (const value of [title['zh'], title['en']]) {
    if (typeof value === 'string' && DEDICATED_COUNTED_TITLE.test(value)) return true
  }
  return false
}

/** 只拷贝字符串语言字段；结构异常返回 undefined。 */
function labelOf(value: unknown): { zh?: string, en?: string } | undefined {
  if (!isRecord(value)) return undefined
  return {
    ...typeof value['zh'] === 'string' ? { zh: value['zh'] } : {},
    ...typeof value['en'] === 'string' ? { en: value['en'] } : {},
  }
}

/**
 * 把一次用量解析成卡片可渲染的积分包与合计。
 *
 * ⚠️ 上游 `qoderUsage.expiresAt` 是**账号级套餐 / 试用**的周期边界，不是某一个
 * 积分包的到期承诺；因此它不参与 `expiringSoon` / `nearestExpiryMs` / 池排序
 * （那是签到批次的事），`baseExpiresAtMs` 借用它只是为了说明「基础积分随套餐
 * 周期刷新」，文案必须保留「随套餐周期」这个限定。
 */
export function creditsOf(usage: QoderUsage | null | undefined): QoderWebCredits {
  const source: QoderUsage = usage !== null && usage !== undefined && typeof usage === 'object' ? usage : {}
  const packages: QoderWebCreditPackage[] = []
  let total = 0

  const add = (packageName: string, remaining: number, size: number, counted = true): void => {
    if (!Number.isFinite(remaining) || !Number.isFinite(size) || size <= 0) return
    const remain = Math.max(remaining, 0)
    if (counted) {
      const next = total + remain
      if (!Number.isFinite(next)) return
      total = next
    }
    packages.push({
      packageName,
      remain,
      size,
      ...counted ? {} : { counted: false },
    })
  }

  const userQuota = source.userQuota
  const userTotal = finiteNumber(userQuota?.total)
  if (userTotal !== undefined) {
    add('base', Math.max(userTotal - (finiteNumber(userQuota?.used) ?? 0), 0), userTotal)
  }

  const addOnQuota = source.addOnQuota
  const addOnTotal = finiteNumber(addOnQuota?.total)
  if (addOnTotal !== undefined) {
    add('addon', Math.max(addOnTotal - (finiteNumber(addOnQuota?.used) ?? 0), 0), addOnTotal)
  }

  /** 团队资源包：只展示、不计入合计；available === false 时整条不发。 */
  const org = source.orgResourcePackage
  const orgCap = finiteNumber(org?.cap)
  if (orgCap !== undefined && org?.available !== false) {
    add('org', Math.max(orgCap - (finiteNumber(org?.used) ?? 0), 0), orgCap, false)
  }

  /**
   * 基础积分的到期时刻只在这个区域真的有基础积分时才带上：`userQuota.total`
   * 为 0 或负数时连 `base` 包都不会进 `packages`，此时挂到期时刻就是给一笔不
   * 存在的余额编故事。
   */
  const baseExpiresAtMs = packages.some(entry => entry.packageName === 'base')
    ? baseCreditExpiresAtMs(source)
    : undefined

  /**
   * 专属积分（上游 `dedicatedResourcePackages`）—— 一个数组，不是一个包。
   * 逐条投影、不合并：每笔额度绑不同模型系列，各有各的剩余与到期。
   *
   * 对非数组 / 非对象元素 / 畸形字段做防御：整块读不懂按空处理，单个元素跳过，
   * 数值非有限按缺席处理（不进入 total / packages）。
   */
  const rawDedicated: unknown = source.dedicatedResourcePackages
  const dedicatedPackages: QoderWebDedicatedPackage[] = (Array.isArray(rawDedicated) ? rawDedicated : [])
    .filter((entry): entry is Record<string, unknown> => isRecord(entry))
    .map(entry => {
      const counted = dedicatedCountedInTotal(entry)
      const remainValue = finiteNumber(entry['remaining'])
      const sizeValue = finiteNumber(entry['total'])
      const expiresAtMs = usableCreditExpiryMs(entry['expiresAtMs'])
      const title = labelOf(entry['title'])
      const description = labelOf(entry['description'])
      return {
        id: typeof entry['id'] === 'string' ? entry['id'] : '',
        ...title === undefined ? {} : { title },
        ...description === undefined ? {} : { description },
        ...remainValue === undefined ? {} : { remain: Math.max(remainValue, 0) },
        ...sizeValue === undefined ? {} : { size: sizeValue },
        ...expiresAtMs === undefined ? {} : { expiresAtMs },
        counted,
      }
    })
  for (const entry of dedicatedPackages) {
    if (entry.counted !== true || entry.remain === undefined) continue
    const next = total + entry.remain
    if (Number.isFinite(next)) total = next
  }

  const planExpiresAtMs = usableCreditExpiryMs(source.expiresAt)

  return {
    total,
    packages,
    expiringSoon: 0,
    ...baseExpiresAtMs === undefined ? {} : { baseExpiresAtMs },
    ...dedicatedPackages.length === 0 ? {} : { dedicatedPackages },
    ...planExpiresAtMs === undefined ? {} : { planExpiresAtMs },
  }
}

/**
 * CLI `status` 用的合计（无副作用、可打印）。
 *
 * 与 `creditsOf(usage).total` 口径一致：基础 + 加量 + 计入合计的专属积分。
 * 区别只在**空数据语义**（沿用 CLI 既有行为）：没有任何可识别 quota 数据时
 * 返回 `undefined`（`status` 不输出 credits），而 `creditsOf({})` 仍返回
 * `total: 0`。
 */
export function creditsTotal(usage: QoderUsage | null | undefined): number | undefined {
  if (usage === null || usage === undefined || typeof usage !== 'object') return undefined
  let total = 0
  let seen = false

  const userQuota = usage.userQuota
  const userTotal = finiteNumber(userQuota?.total)
  if (userTotal !== undefined) {
    const remain = Math.max(userTotal - (finiteNumber(userQuota?.used) ?? 0), 0)
    const next = total + remain
    if (Number.isFinite(next)) total = next
    seen = true
  }

  const addOnQuota = usage.addOnQuota
  const addOnTotal = finiteNumber(addOnQuota?.total)
  if (addOnTotal !== undefined) {
    const remain = Math.max(addOnTotal - (finiteNumber(addOnQuota?.used) ?? 0), 0)
    const next = total + remain
    if (Number.isFinite(next)) total = next
    seen = true
  }

  const rawDedicated: unknown = usage.dedicatedResourcePackages
  for (const pkg of Array.isArray(rawDedicated) ? rawDedicated : []) {
    if (!isRecord(pkg)) continue
    if (!dedicatedCountedInTotal(pkg)) continue
    const remaining = finiteNumber(pkg['remaining'])
    if (remaining === undefined) continue
    const next = total + Math.max(remaining, 0)
    if (Number.isFinite(next)) total = next
    seen = true
  }

  return seen ? total : undefined
}
