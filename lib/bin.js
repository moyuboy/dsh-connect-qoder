#!/usr/bin/env node
import { S as isQoderUpstreamError, Z as deriveFingerprint, b as QoderUpstreamClient, d as QoderAccountStore, f as qoderAccountsPath, g as patFromEnv, i as readHostHeartbeat, n as isHeartbeatProcessAlive, o as qoderPoolStorePath, p as QODER_PAT_ENV_VARS, r as qoderHostHeartbeatPath, v as piAiRuntimeInfo, y as QODER_REGIONS } from "./host-heartbeat-BrpIt64I.js";
import { rm, stat } from "node:fs/promises";
//#region src/bin.ts
/**
* Standalone status/diagnostics CLI for the dsh-connect-qoder bundle.
*
* 参考：dsh-connect-workbuddy（MIT，Copyright (c) 2026 LaoDing）——三个子命令
* 的骨架（`doctor` / `status` / `logout`）、`--json` 输出、`safeMessage` 脱敏与
* 「凭据来源 + 上游连通性」诊断的结构由该项目设计。
* 改动（按 Qoder 上游的现实）：
*   - 凭据只读环境变量 + 本地 vault（CLI 运行于宿主之外，无法访问设置服务）；
*   - `doctor` 增加 cosy 指纹派生自检、pi-ai 代际、宿主心跳存活、vault 账号计数；
*   - `status` 汇报每区域凭据来源 + 上游可达性 + 当前剩余积分（总额）；
*   - `logout` 清除本区域的 vault 凭据与账号池测量副本（可 `--region` 指定，
*     否则两区域都清，并在 stderr 明确警告）；`--region` 的缺值与非法值**不再**
*     退回「两区域全清」，而是在任何删除之前以非零退出码拒绝；每个文件的结果
*     按 cleared / absent / failed 三类如实报告，任一失败即非零退出码。
*
* @module dsh-connect-qoder/bin
*/
const JSON_SCHEMA_VERSION = 2;
const REGION_KEYS = ["cn", "global"];
/** Remove token-like strings from an unexpected diagnostic message. */
function safeMessage(error) {
	return (error instanceof Error ? error.message : String(error)).replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, "[redacted token]").replace(/(\b(?:code|token|refresh_token|access_token)=)[^&\s]+/giu, "$1[redacted]");
}
/**
* 基础积分的到期时刻，或 `undefined`（上游没给出可用时刻）。
*
* 与宿主侧 `index.js` 的 `baseCreditExpiresAtMs` **同一套规则**（CLI 与插件界面
* 不能各说各话，也不能让 CLI 依赖宿主模块）：`userQuota` 自身没有有效期字段，
* 基础积分随套餐周期走，周期边界是同级的 `expiresAt` → `refreshAt`。
*
* 上界 9000 年是**哨兵过滤**：上游用 `253402214400000`（9999-12-31）表示「没有到期」，
* 本机实测某个长期账号就是此值。直接打印会变成「9999 年到期」，比 `unknown` 更糟。
*/
const CREDIT_EXPIRY_MAX_MS = Date.UTC(9000, 0, 1);
function usableCreditExpiryMs(value) {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return void 0;
	return value < CREDIT_EXPIRY_MAX_MS ? value : void 0;
}
function baseExpiresAtMs(usage) {
	if (usage === void 0) return void 0;
	return usableCreditExpiryMs(usage.expiresAt) ?? usableCreditExpiryMs(usage.refreshAt);
}
/**
* 这笔专属积分要不要进合计（与宿主侧 `dedicatedCountedInTotal` 同一条判据）。
*
* 只看标题里有没有 `qwen`：Qwen 系模型就是本插件在 DSH 里提供的模型，这笔额度会被
* 真正花掉；只在 Qoder Bot 界面抵扣的那类花不到，加进合计就是虚报。标题缺席不计入。
*/
const DEDICATED_COUNTED_TITLE = /qwen/iu;
function dedicatedCountedInTotal(entry) {
	for (const value of [entry.title?.zh, entry.title?.en]) if (typeof value === "string" && DEDICATED_COUNTED_TITLE.test(value)) return true;
	return false;
}
/**
* One region's total remaining credits from a usage read (secret-free).
*
* 口径与宿主侧 `creditsOf` 逐条一致：
*   基础（`userQuota`）+ 加量（`addOnQuota`）+ **计入合计的专属积分**（Qwen 那类）。
*
* 不进的两种，理由都写在同一处：
*   - 团队资源包（`orgResourcePackage`）是组织共享池，不是这个账号自己能花的额度；
*   - 只在 Qoder Bot 界面抵扣的专属积分，DSH 这边的请求花不到。
*
* 加错任何一种，`status` 报出的数就会比插件界面上那个大 —— 两个入口说两件事比不报更糟。
*/
function creditsTotal(usage) {
	if (usage === void 0) return void 0;
	let total = 0;
	let seen = false;
	const userQuota = usage.userQuota;
	if (userQuota !== void 0 && typeof userQuota.total === "number") {
		total += Math.max(userQuota.total - (userQuota.used ?? 0), 0);
		seen = true;
	}
	const addOnQuota = usage.addOnQuota;
	if (addOnQuota !== void 0 && typeof addOnQuota.total === "number") {
		total += Math.max(addOnQuota.total - (addOnQuota.used ?? 0), 0);
		seen = true;
	}
	for (const pkg of usage.dedicatedResourcePackages ?? []) {
		if (!dedicatedCountedInTotal(pkg)) continue;
		if (typeof pkg.remaining !== "number") continue;
		total += Math.max(pkg.remaining, 0);
		seen = true;
	}
	return seen ? total : void 0;
}
function printHelp() {
	process.stdout.write([
		"Usage: dsh-connect-qoder <doctor|status|logout> [--json] [--region cn|global]",
		"",
		"  doctor   PAT source, cosy fingerprint, pi-ai generation, heartbeat, vault (no network)",
		"  status   per-region PAT presence, upstream model-list reachability, credits",
		"  logout   clear the local vault accounts + pool measurements for a region",
		"  --json   emit one secret-free JSON document",
		"",
		"Credentials come from the environment:",
		`  ${QODER_PAT_ENV_VARS.global}   (global, qoder.sh)`,
		`  ${QODER_PAT_ENV_VARS.cn}       (CN, qoder.com.cn)`,
		"or from the local vault ($DSH_HOME/.qoder-accounts.<region>.json).",
		""
	].join("\n"));
}
function printJson(value) {
	process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
/**
* 区域参数的**三态**解析结果。
*
* 为什么必须是三态，而不是「拿到就一个、拿不到就全部」：`logout` 会删掉每个区域的
* vault 凭据与账号池测量文件，删除**不可撤销**。此前 `--region` 缺值或拼错
* （`--region cN`、`--region --json`、以 `--region` 结尾）一律退回 `REGION_KEYS`，
* 于是「参数写错」被当成了「用户要求清空两个区域」—— 一个输入错误放大了破坏范围。
*
*   1. 没出现 `--region`    → `{ kind: 'all' }`：保留「不写就是全清」的老语义，
*      但调用方必须先在 stderr 说清楚它要清哪两个区域；
*   2. 出现且是 `cn|global` → `{ kind: 'one', regions: [value] }`；
*   3. 出现但缺值 / 值本身像 flag / 值不合法 → `{ kind: 'invalid' }`：调用方必须在
*      **任何文件操作之前**终止，并以非零退出码退出。
*
* 只看**第一次**出现的 `--region`（与 `commandArgOf` 一样取第一处匹配）；重复传参
* 的取舍不归这个函数管。
*/
function regionArg() {
	const index = process.argv.indexOf("--region");
	if (index === -1) return {
		kind: "all",
		regions: REGION_KEYS
	};
	const value = process.argv[index + 1];
	if (value === void 0 || value === "" || value.startsWith("-")) return {
		kind: "invalid",
		reason: "--region requires a value"
	};
	if (!REGION_KEYS.includes(value)) return {
		kind: "invalid",
		reason: `--region ${JSON.stringify(value)} is not a known region`
	};
	return {
		kind: "one",
		regions: [value]
	};
}
/**
* 从 argv 里取出**命令词**：剥掉 flag 与区域实参，剩下的第一个就是。
*
* 必须是「保留**不是** flag、**不是**区域名的实参」。写反成
* `REGION_KEYS.includes(arg)`（只留 cn/global）会让命令词自己被过滤掉，
* 于是三条子命令全部只会打印 usage。抽成纯函数就是为了能对它断言。
*/
function commandArgOf(argv) {
	return argv.filter((arg) => arg !== "--json" && arg !== "--region" && !REGION_KEYS.includes(arg))[0];
}
async function doctor() {
	const piAi = piAiRuntimeInfo();
	const heartbeat = await readHostHeartbeat();
	const entries = [];
	for (const region of REGION_KEYS) {
		const fingerprint = deriveFingerprint("", `doctor:${region}`);
		const vault = await new QoderAccountStore(region).vaultAccounts();
		entries.push({
			region,
			gateway: QODER_REGIONS[region].gateway,
			patEnv: QODER_PAT_ENV_VARS[region],
			patPresent: patFromEnv(region) !== void 0,
			vaultAccounts: vault.length,
			fingerprint: {
				machineId: fingerprint.machineId,
				machineType: fingerprint.machineType,
				machineToken: fingerprint.machineToken
			}
		});
	}
	const report = {
		schemaVersion: JSON_SCHEMA_VERSION,
		piAi: {
			generation: piAi?.generation ?? "unknown",
			version: piAi?.version ?? "unknown"
		},
		heartbeat: {
			present: heartbeat !== void 0,
			alive: heartbeat !== void 0 && isHeartbeatProcessAlive(heartbeat),
			...heartbeat?.pid === void 0 ? {} : { pid: heartbeat.pid }
		},
		entries
	};
	if (process.argv.includes("--json")) {
		printJson(report);
		return report;
	}
	process.stdout.write(`pi-ai: ${report.piAi.generation} (${report.piAi.version})\n`);
	process.stdout.write(`heartbeat: ${report.heartbeat.present ? report.heartbeat.alive ? `alive (pid ${report.heartbeat.pid ?? "?"})` : "stale" : "absent"} — ${qoderHostHeartbeatPath()}\n`);
	for (const entry of entries) {
		process.stdout.write(`[${entry.region}] ${entry.gateway}\n`);
		process.stdout.write(`  PAT ${entry.patEnv}: ${entry.patPresent ? "present" : "missing"}\n`);
		process.stdout.write(`  vault: ${entry.vaultAccounts} account(s) — ${qoderAccountsPath(entry.region)}\n`);
		process.stdout.write(`  fingerprint: machineId=${entry.fingerprint.machineId} type=${entry.fingerprint.machineType}\n`);
	}
	const missing = entries.filter((entry) => !entry.patPresent && entry.vaultAccounts === 0);
	if (missing.length > 0) {
		process.stdout.write(`\nNo PAT in the environment or vault for: ${missing.map((entry) => entry.region).join(", ")}\n`);
		process.stdout.write("Set the variable above (or add an account in the plugin card) before using that region.\n");
	}
	return report;
}
async function status() {
	const entries = [];
	for (const region of REGION_KEYS) {
		const envPat = patFromEnv(region);
		const vault = await new QoderAccountStore(region).vaultAccounts();
		const pat = envPat ?? vault[0]?.pat;
		const patSource = envPat !== void 0 ? "env" : vault.length > 0 ? "vault" : "none";
		const entry = {
			region,
			gateway: QODER_REGIONS[region].gateway,
			...patSource === void 0 ? {} : { patSource },
			models: 0
		};
		if (pat === void 0) {
			entries.push(entry);
			continue;
		}
		try {
			const client = new QoderUpstreamClient(region);
			entry.models = (await client.fetchModels(pat)).length;
			try {
				const usage = await client.fetchUsage(pat);
				const credits = creditsTotal(usage);
				if (credits !== void 0) entry.creditsTotal = credits;
				/**
				* 只有**真的有基础积分**（`userQuota.total > 0`）才写这一行：与卡片同一
				* 条判据（卡片读 `packages` 里有没有 `base`）。`total === 0` 是「这个
				* 账号没有这一项」，不是「到期时间未知」，两者在输出里必须分得开。
				*
				* 有这一项但取不到可用时刻时写 `null`，输出层渲染成 `unknown` —— 留空
				* 会被读成「不过期」。取值与哨兵判据见上面 `baseExpiresAtMs`。
				*/
				if (usage !== void 0 && (usage.userQuota?.total ?? 0) > 0) entry.baseExpiresAtMs = baseExpiresAtMs(usage) ?? null;
				/**
				* 专属积分（`dedicatedResourcePackages`）：**一个包一行**，不合并。
				* 实测同一区域的两个账号里，`Qwen 专属积分` 与 `Qoder Bot 专属积分` 是数组里
				* 的两条，各有各的总额与到期；合并成一行就再也说不清「哪笔钱什么时候没」。
				*
				* 标题优先英文原文（CLI 输出是英文的），没有就退回中文原文、再退回通用词。
				* **Qwen 那类计入合计**（它抵扣的正是本插件在 DSH 里提供的模型），其余
				* （如只在 Qoder Bot 界面抵扣的）只展示不计入 —— 与宿主侧
				* `dedicatedCountedInTotal` 同一条判据、同一个理由。
				*/
				if (Array.isArray(usage?.dedicatedResourcePackages) && usage.dedicatedResourcePackages.length > 0) {
					entry.dedicatedPackages = usage.dedicatedResourcePackages.map((pkg) => ({
						title: pkg.title?.en ?? pkg.title?.zh ?? "dedicated credits",
						...pkg.remaining === void 0 ? {} : { remaining: pkg.remaining },
						...pkg.total === void 0 ? {} : { total: pkg.total },
						expiresAtMs: pkg.expiresAtMs ?? null,
						counted: dedicatedCountedInTotal(pkg)
					}));
				}
			} catch {}
		} catch (error) {
			if (isQoderUpstreamError(error)) entry.error = `${error.kind} (HTTP ${error.status}): ${safeMessage(error.message)}`;
			else entry.error = safeMessage(error);
		}
		entries.push(entry);
	}
	if (process.argv.includes("--json")) {
		printJson({
			schemaVersion: JSON_SCHEMA_VERSION,
			entries
		});
		return;
	}
	for (const entry of entries) {
		process.stdout.write(`[${entry.region}] ${entry.gateway}\n`);
		process.stdout.write(`  PAT: ${entry.patSource ?? "none"}\n`);
		if (entry.error !== void 0) process.stdout.write(`  upstream: FAILED (${entry.error})\n`);
		else if (entry.patSource !== "none") {
			const credits = entry.creditsTotal === void 0 ? "" : `, credits ${entry.creditsTotal}`;
			process.stdout.write(`  upstream: OK, ${entry.models} models${credits}\n`);
			/**
			* 只在**真的有 `userQuota`** 时打这一行（`baseExpiresAtMs` 缺席 = 没这一项，
			* 值为 `null` = 有这一项但上游没给可用时刻）。两种情况的读法完全不同，所以
			* 不能合并成一行空白。时刻按本地时区打印，与卡片一致。
			*/
			if (Object.hasOwn(entry, "baseExpiresAtMs")) {
				const at = entry.baseExpiresAtMs;
				const text = at === null ? "unknown (upstream reported no usable expiry)" : `${new Date(at).toLocaleString()} (${remainingDaysText(at)})`;
				process.stdout.write(`  base credits expire: ${text}\n`);
			}
			/** 专属积分逐条打印：标题来自上游，数量与到期各按各的，并标明是否已计入合计。 */
			for (const pkg of entry.dedicatedPackages ?? []) {
				const amount = pkg.remaining === void 0 ? "—" : `${pkg.remaining}${pkg.total === void 0 ? "" : ` / ${pkg.total}`}`;
				const exp = pkg.expiresAtMs === null ? "expiry unknown" : `valid until ${new Date(pkg.expiresAtMs).toLocaleDateString()}`;
				process.stdout.write(`  dedicated: ${pkg.title} — ${amount} left, ${exp} (${pkg.counted ? "in the total" : "not in the total"})\n`);
			}
		}
	}
}
/** `2026-12-17` 之后剩余多少天，给 CLI 一句人话；已过期时明说。 */
function remainingDaysText(atMs) {
	const left = atMs - Date.now();
	if (left <= 0) return "already past";
	const days = Math.floor(left / 864e5);
	if (days < 1) return "under 1 day left";
	return days === 1 ? "1 day left" : `${days} days left`;
}
/**
* 删一个数据文件，并**如实**报告发生了什么。
*
* 此前是 `rm(path, { force: true })` 套一个空 `catch`：`force` 让「本来就不存在」
* 也按成功结算，空 `catch` 把权限、占用、「路径其实是个目录」这些真实失败一起吞掉，
* 而结果一律 push 进 `cleared`、退出码仍然是 0 —— 用户和脚本都无法判断到底删掉了
* 什么。所以这里先 `stat` 分类（存在 / 不存在），再用**不带 `force`** 的 `rm` 真删：
* 不带 `force` 时 ENOENT 会抛出来，那恰好就是我们要报告的「别人已经删掉了」，
* 而不是被抹平成「我删掉了」。
*
* 文件锁**本次刻意没加**：`QoderAccountStore.mutate` 与 `writePoolDocument` 都是在
* `withFileLock(path, …)` 里做读改写，CLI 直接删文件与它们并发时，仍可能被「读到的
* 旧内容」写回来。要复用宿主那套 `@deepseek-ai/dsh-atomic-write` 的 `withFileLock`
* （同一路径、同一锁文件语义）才有效，而它是宿主 peer、CLI 不保证装得上，因此这块
* 交给宿主侧统一处理。
*/
async function removeDataFile(path) {
	try {
		await stat(path);
	} catch (error) {
		if (error?.code === "ENOENT") return {
			outcome: "absent",
			path
		};
		return {
			outcome: "failed",
			path,
			error: safeMessage(error)
		};
	}
	try {
		await rm(path);
		return {
			outcome: "cleared",
			path
		};
	} catch (error) {
		if (error?.code === "ENOENT") return {
			outcome: "absent",
			path
		};
		return {
			outcome: "failed",
			path,
			error: safeMessage(error)
		};
	}
}
async function logout() {
	const parsed = regionArg();
	if (parsed.kind === "invalid") {
		// 参数错误必须在**碰任何文件之前**结束：到这里一条 stat 都还没跑过。
		process.stderr.write(`dsh-connect-qoder: ${parsed.reason}\n`);
		process.stderr.write("Refusing to clear anything. Usage: dsh-connect-qoder logout [--json] [--region cn|global]\n");
		process.exitCode = 2;
		return;
	}
	if (parsed.kind === "all") process.stderr.write(`dsh-connect-qoder: no --region given — clearing ALL regions (${REGION_KEYS.join(", ")}). Pass --region cn|global to clear only one.\n`);
	const results = [];
	for (const region of parsed.regions) for (const path of [qoderAccountsPath(region), qoderPoolStorePath(region)]) results.push(await removeDataFile(path));
	const pathsOf = (outcome) => results.filter((entry) => entry.outcome === outcome).map((entry) => entry.path);
	const cleared = pathsOf("cleared");
	const absent = pathsOf("absent");
	const failed = results.filter((entry) => entry.outcome === "failed").map((entry) => ({
		path: entry.path,
		error: entry.error
	}));
	// 有任何一个删不掉就不能报成功：脚本靠退出码判断。
	if (failed.length > 0) process.exitCode = 1;
	if (process.argv.includes("--json")) {
		printJson({
			schemaVersion: JSON_SCHEMA_VERSION,
			cleared,
			absent,
			failed
		});
		return;
	}
	if (cleared.length === 0 && failed.length === 0) {
		// 与旧输出逐字一致：一台从没登录过的机器上，「没有文件」就是全部事实。
		process.stdout.write("Nothing to clear (no vault files present).\n");
		return;
	}
	if (cleared.length > 0) process.stdout.write(`Cleared:\n${cleared.map((path) => `  ${path}\n`).join("")}`);
	if (absent.length > 0) process.stdout.write(`Not present (nothing to do):\n${absent.map((path) => `  ${path}\n`).join("")}`);
	if (failed.length > 0) process.stderr.write(`Failed to clear:\n${failed.map((entry) => `  ${entry.path}: ${entry.error}\n`).join("")}`);
}
async function main() {
	const command = commandArgOf(process.argv.slice(2));
	if (command === "doctor") {
		await doctor();
		return;
	}
	if (command === "status") {
		await status();
		return;
	}
	if (command === "logout") {
		await logout();
		return;
	}
	printHelp();
	process.exitCode = command === void 0 ? 0 : 2;
}
main();
//#endregion
export { commandArgOf };
