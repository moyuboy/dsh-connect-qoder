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
* One region's total remaining credits from a usage read (secret-free).
*
* 口径与宿主侧 `creditsOf` 逐条一致：**只算 `userQuota` + `addOnQuota`**。
* 团队资源包（`orgResourcePackage`）是组织共享池，不属于这个账号自己能花的额度，
* 加进来会让 `status` 报出的数字比插件界面上那个还大——两个入口说两件事比不报更糟。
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
				const credits = creditsTotal(await client.fetchUsage(pat));
				if (credits !== void 0) entry.creditsTotal = credits;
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
		}
	}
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
