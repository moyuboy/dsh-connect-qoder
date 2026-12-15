/**
 * 积分口径的唯一实现（宿主 `index.js` 与 CLI `bin.js` 共用）。
 *
 * 纯 ESM、零外部依赖：不读文件、不联网、不引用宿主 peer。
 *
 * ## 已确认的口径（不可在此模块之外另算一份）
 *
 * - **合计** = `userQuota`（基础）+ `addOnQuota`（加量）+ **计入合计的专属积分**。
 *   专属积分按标题判定：中/英任一命中 `/qwen/iu` 的计入（Qwen 系模型就是本插件在
 *   DSH 里提供的模型，这笔额度会被真正花掉）；其余（如只在 Qoder Bot 界面抵扣的
 *   「Qoder Bot 专属积分」）只展示、不计入。标题缺席时按**不计入**处理 —— 宁可少算，
 *   也不多报一笔花不出去的钱。
 * - **团队资源包**（`orgResourcePackage`）只展示、不计入合计；`counted: false`，
 *   且仅在 `available !== false` 时出现在 `packages` 里（字段缺席不构成停用证据）。
 * - **基础积分到期**（`baseExpiresAtMs`）：`userQuota` 自身没有有效期字段，基础积分
 *   随套餐周期走，周期边界是上游同级的 `expiresAt` → `refreshAt`；只有 `packages`
 *   里真的有 `base` 时才带该字段。`planExpiresAtMs` 与专属积分的 `expiresAtMs` 同样
 *   走 `usableCreditExpiryMs` 过滤，哨兵 / 非正数 / 非有限值一律省略字段。
 * - **数值**：只接受有限数（`NaN` / `Infinity` 按缺席处理，不进入 `total` 与
 *   `packages`）。`remaining` 缺席不折成 0；到期缺席由界面显示「未知」。
 *
 * 排序分值由调用方从 `creditsOf(usage).total` 取得（`scoreOf`），因此口径变化会
 * 自动同步；本模块不参与排序本身。
 */

/**
 * 「一个时刻能不能当作可见的到期时间」的上界。
 *
 * 上游会用 `253402214400000`（= 9999-12-31T23:59:59.999Z）表示**没有到期** ——
 * 本机实测（2026-12-13，CN）某个长期账号的 `expiresAt` / `refreshAt` 就是这个值。
 * 直接渲染出来会把「永不到期」写成「9999 年 12 月 31 日」，比不显示更糟；而把它
 * 当成 0 又会读成「1970 年就过期了」。所以：**只有落在 (0, 9000 年) 区间里的
 * 时刻才算数**，其余一律视为「上游没给出有效时刻」，由界面显示为未知。
 */
const CREDIT_EXPIRY_MAX_MS = Date.UTC(9000, 0, 1);
/** 计入合计的专属积分：标题中英任一命中即计入。 */
const DEDICATED_COUNTED_TITLE = /qwen/iu;

/** 只接受有限数字；NaN / Infinity / 其它类型一律视为缺席。 */
function finiteNumber(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}

/**
 * 一个时刻能不能当作「可见的到期时间」。
 *
 * 返回 `undefined` 时，调用方/界面按「上游未返回有效时刻」处理（未知），
 * 绝不拿别的积分桶的时刻顶替。
 */
function usableCreditExpiryMs(value) {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return void 0;
	return value < CREDIT_EXPIRY_MAX_MS ? value : void 0;
}

/**
 * 基础积分（`userQuota`）的到期时刻，或 `undefined`（上游没给出可用时刻）。
 *
 * `userQuota` 自己没有任何有效期字段（实测只有 `total` / `used` / `remaining` /
 * `percentage` / `unit`）。基础积分随**套餐周期**走，周期边界是同级的
 * `expiresAt`（结束）→ `refreshAt`（重置）。两者都无法用作有效时刻时就是未知，
 * 绝不拿加量 / 团队 / 专属积分的时刻顶替。
 */
function baseCreditExpiresAtMs(usage) {
	if (usage === null || typeof usage !== "object") return void 0;
	return usableCreditExpiryMs(usage.expiresAt) ?? usableCreditExpiryMs(usage.refreshAt);
}

/**
 * 决定一笔专属积分要不要进合计。
 *
 * 只看**标题**（zh / en 任一命中 `qwen`）：`id` / `name` 是活动流水号
 * （实测形如 `act-20261201-362`），不承载语义；标题是上游对外展示、也是用户辨认
 * 「这笔钱能花在哪」的依据。标题缺失或结构异常时返回 false（不计入）。
 */
function dedicatedCountedInTotal(entry) {
	if (entry === null || typeof entry !== "object") return false;
	const title = entry.title;
	if (title === null || typeof title !== "object") return false;
	for (const value of [title.zh, title.en]) if (typeof value === "string" && DEDICATED_COUNTED_TITLE.test(value)) return true;
	return false;
}

/**
 * 把一次用量解析成卡片可渲染的积分包与合计。
 *
 * ⚠️ 上游 `qoderUsage.expiresAt` 是**账号级套餐 / 试用**的周期边界（实测它等于
 * `userId` 前缀 + 14 天），不是某一个积分包的到期承诺；因此：
 *   - 它不参与 `expiringSoon` / `nearestExpiryMs` / 池排序（那是签到批次的事）；
 *   - `baseExpiresAtMs` 借用它只是为了说明「基础积分随套餐周期刷新」，文案必须
 *     保留「随套餐周期」这个限定。
 *
 * @returns `{ total, packages, expiringSoon: 0, baseExpiresAtMs?, dedicatedPackages?, planExpiresAtMs? }`
 */
function creditsOf(usage) {
	const source = usage !== null && typeof usage === "object" ? usage : {};
	const packages = [];
	let total = 0;
	const add = (packageName, remaining, size, counted = true) => {
		if (!Number.isFinite(remaining) || !Number.isFinite(size) || size <= 0) return;
		const remain = Math.max(remaining, 0);
		if (counted) {
			const next = total + remain;
			if (!Number.isFinite(next)) return;
			total = next;
		}
		packages.push({
			packageName,
			remain,
			size,
			...counted ? {} : { counted: false }
		});
	};

	const userQuota = source.userQuota !== null && typeof source.userQuota === "object" ? source.userQuota : void 0;
	const userTotal = finiteNumber(userQuota?.total);
	if (userTotal !== void 0) add("base", Math.max(userTotal - (finiteNumber(userQuota.used) ?? 0), 0), userTotal);

	const addOnQuota = source.addOnQuota !== null && typeof source.addOnQuota === "object" ? source.addOnQuota : void 0;
	const addOnTotal = finiteNumber(addOnQuota?.total);
	if (addOnTotal !== void 0) add("addon", Math.max(addOnTotal - (finiteNumber(addOnQuota.used) ?? 0), 0), addOnTotal);

	const org = source.orgResourcePackage !== null && typeof source.orgResourcePackage === "object" ? source.orgResourcePackage : void 0;
	const orgCap = finiteNumber(org?.cap);
	if (orgCap !== void 0 && org.available !== false) add("org", Math.max(orgCap - (finiteNumber(org.used) ?? 0), 0), orgCap, false);

	/**
	* 基础积分的到期时刻只在这个区域真的有基础积分时才带上。
	* `userQuota.total === 0`（或负数）时连 `base` 包都不会进 `packages`（`add` 对
	* `size <= 0` 直接返回），此时挂到期时刻就是给一笔不存在的余额编故事。
	*/
	const baseExpiresAtMs = packages.some((entry) => entry.packageName === "base") ? baseCreditExpiresAtMs(source) : void 0;

	/**
	* 专属积分（上游 `dedicatedResourcePackages`）—— 一个数组，不是一个包。
	* 逐条投影、不合并：每笔额度绑不同模型系列，各有各的剩余与到期。
	*
	* 对非数组 / 非对象元素 / 畸形字段做防御：整块读不懂按空处理，单个元素跳过，
	* 数值非有限按缺席处理（不进入 total / packages）。
	*/
	const rawDedicated = Array.isArray(source.dedicatedResourcePackages) ? source.dedicatedResourcePackages : [];
	const dedicatedPackages = rawDedicated.filter((entry) => entry !== null && typeof entry === "object" && !Array.isArray(entry)).map((entry) => {
		const counted = dedicatedCountedInTotal(entry);
		const remainValue = finiteNumber(entry.remaining);
		const sizeValue = finiteNumber(entry.total);
		const expiresAtMs = usableCreditExpiryMs(entry.expiresAtMs);
		const title = entry.title !== null && typeof entry.title === "object" && !Array.isArray(entry.title) ? entry.title : void 0;
		const description = entry.description !== null && typeof entry.description === "object" && !Array.isArray(entry.description) ? entry.description : void 0;
		return {
			id: entry.id,
			...title === void 0 ? {} : { title },
			...description === void 0 ? {} : { description },
			...remainValue === void 0 ? {} : { remain: Math.max(remainValue, 0) },
			...sizeValue === void 0 ? {} : { size: sizeValue },
			...expiresAtMs === void 0 ? {} : { expiresAtMs },
			counted
		};
	});
	for (const entry of dedicatedPackages) {
		if (entry.counted !== true || entry.remain === void 0) continue;
		const next = total + entry.remain;
		if (Number.isFinite(next)) total = next;
	}

	const planExpiresAtMs = usableCreditExpiryMs(source.expiresAt);
	return {
		total,
		packages,
		expiringSoon: 0,
		...baseExpiresAtMs === void 0 ? {} : { baseExpiresAtMs },
		...dedicatedPackages.length === 0 ? {} : { dedicatedPackages },
		...planExpiresAtMs === void 0 ? {} : { planExpiresAtMs }
	};
}

/**
 * CLI `status` 用的合计（无副作用、可打印）。
 *
 * 与 `creditsOf(usage).total` 口径一致：基础 + 加量 + 计入合计的专属积分。
 * 区别只在**空数据语义**（沿用 CLI 既有行为）：没有任何可识别 quota 数据时返回
 * `undefined`（`status` 不输出 credits），而 `creditsOf({})` 仍返回 `total: 0`。
 *
 * 数值只接受有限数：`NaN` / `Infinity` / 非数字一律按缺席处理。
 */
function creditsTotal(usage) {
	if (usage === null || typeof usage !== "object") return void 0;
	let total = 0;
	let seen = false;

	const userQuota = usage.userQuota !== null && typeof usage.userQuota === "object" ? usage.userQuota : void 0;
	const userTotal = finiteNumber(userQuota?.total);
	if (userTotal !== void 0) {
		const remain = Math.max(userTotal - (finiteNumber(userQuota.used) ?? 0), 0);
		const next = total + remain;
		if (Number.isFinite(next)) total = next;
		seen = true;
	}

	const addOnQuota = usage.addOnQuota !== null && typeof usage.addOnQuota === "object" ? usage.addOnQuota : void 0;
	const addOnTotal = finiteNumber(addOnQuota?.total);
	if (addOnTotal !== void 0) {
		const remain = Math.max(addOnTotal - (finiteNumber(addOnQuota.used) ?? 0), 0);
		const next = total + remain;
		if (Number.isFinite(next)) total = next;
		seen = true;
	}

	const rawDedicated = Array.isArray(usage.dedicatedResourcePackages) ? usage.dedicatedResourcePackages : [];
	for (const pkg of rawDedicated) {
		if (pkg === null || typeof pkg !== "object" || Array.isArray(pkg)) continue;
		if (!dedicatedCountedInTotal(pkg)) continue;
		const remaining = finiteNumber(pkg.remaining);
		if (remaining === void 0) continue;
		const next = total + Math.max(remaining, 0);
		if (Number.isFinite(next)) total = next;
		seen = true;
	}
	return seen ? total : void 0;
}

export { baseCreditExpiresAtMs, creditsOf, creditsTotal, dedicatedCountedInTotal, usableCreditExpiryMs };
