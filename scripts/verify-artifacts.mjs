#!/usr/bin/env node
/**
 * dsh-connect-qoder 产物级校验。
 *
 * 为什么需要这个脚本：本仓库**只发布构建产物**（lib/client.js、lib/index.js、
 * lib/host-heartbeat-BrpIt64I.js、lib/bin.js、lib/index.d.ts），仓库里没有 src/、
 * tests/、tsconfig.json；package.json 里的 build / test / typecheck 指向的东西并不存在，
 * 等于没有任何校验。于是"改产物漏字段""locale 只加了一种语言""版本号忘了同步"
 * 这类问题只能等用户装上之后才发现。本脚本用零依赖的方式把 5 条断言固化成一条命令：
 *
 *   node scripts/verify-artifacts.mjs
 *
 * 全部断言确定性、不依赖 AI 判断，任何一条 FAIL 就以非零码退出。
 * 只读：不写 lib/、不改 package.json、不联网、不新增依赖。
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

/**
 * 从脚本自身位置推导仓库根，允许在仓库任意子目录下执行（cd docs && node ../scripts/...）。
 * 这里刻意不引 node:url：本脚本约定只用 node:fs / node:path / node:child_process。
 * file: URL 的 pathname 在 Windows 上是 "/E:/a/b"，所以要剥掉盘符前的斜杠。
 */
function repoRootFromImportMeta() {
  const { pathname } = new URL(import.meta.url);
  let dir = decodeURIComponent(pathname);
  if (process.platform === "win32") dir = dir.replace(/^\/(?=[A-Za-z]:)/, "");
  return path.resolve(path.dirname(dir), "..");
}

const REPO_ROOT = repoRootFromImportMeta();
const LIB_DIR = path.join(REPO_ROOT, "lib");

/**
 * lib/host-heartbeat-BrpIt64I.js 的文件名带构建哈希，重新打包后哈希会变。
 * 所以按 host-heartbeat-*.js 匹配，且要求**恰好一份**：
 * - 0 份：产物缺失 / 改名，明确报错而不是静默跳过第 4、5 项断言；
 * - >1 份：多半是重建后旧哈希产物没删干净，此时"取最新一份"会让断言去校验旧文件，
 *   因此同样报错（宁可拦住，也不给假 PASS）。
 */
function resolveHeartbeatArtifact() {
  const exact = path.join(LIB_DIR, "host-heartbeat-BrpIt64I.js");
  let candidates = [];
  try {
    candidates = readdirSync(LIB_DIR).filter((name) => /^host-heartbeat-.*\.js$/.test(name));
  } catch {
    candidates = [];
  }
  if (candidates.length === 1) return { path: path.join(LIB_DIR, candidates[0]) };
  if (candidates.length === 0) {
    return { path: exact, error: "lib/ 下找不到 host-heartbeat-*.js（产物缺失或已被改名）" };
  }
  return {
    path: exact,
    error: `lib/ 下有多份 host-heartbeat-*.js（${candidates.join(", ")}），无法确定校验目标（可能是旧构建残留）`,
  };
}

const HEARTBEAT = resolveHeartbeatArtifact();

/** 被校验的产物与清单文件（全部相对仓库根定位）。 */
const FILES = {
  client: path.join(LIB_DIR, "client.js"),
  index: path.join(LIB_DIR, "index.js"),
  heartbeat: HEARTBEAT.path,
  pkg: path.join(REPO_ROOT, "package.json"),
};

const rel = (abs) => path.relative(REPO_ROOT, abs) || abs;

/** 读文本；失败不抛，交给对应检查项报 FAIL（一项失败不影响其余检查继续跑）。 */
function readText(absPath) {
  try {
    return { ok: true, text: readFileSync(absPath, "utf8") };
  } catch (error) {
    return { ok: false, error: `${rel(absPath)} 读取失败（${error.code || error.message}）` };
  }
}

/** 读宿主心跳产物；解析失败时给出比 ENOENT 更有用的原因。 */
function readHeartbeat() {
  if (HEARTBEAT.error) return { ok: false, error: HEARTBEAT.error };
  return readText(FILES.heartbeat);
}

const occurrences = (haystack, needle) => haystack.split(needle).length - 1;

const truncate = (text, max = 800) =>
  text.length <= max ? text : `${text.slice(0, max)}…（共 ${text.length} 字符）`;

/* ------------------------------------------------------------------ *
 * 一个"够用"的 JS 词法扫描器
 *
 * 目的：在**不求值**的前提下，拿到 `const qoderLocales = { ... }` 里
 * zh / en 两个子对象第一层的 key 集合。为什么不 eval / JSON.parse：
 * 产物是普通 JS（模板字符串、${} 插值、注释、裸标识符 key），求值会真的执行构建产物；
 * JSON.parse 又解不了未加引号的 key 与模板字符串。
 * ------------------------------------------------------------------ */

/** 跳过 '...' / "..." 字符串，返回闭引号之后的下标。 */
function skipQuoted(src, start, quote) {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return i;
}

/** 跳过模板字面量（含 ${...} 里的代码），返回收尾反引号之后的下标。 */
function skipTemplate(src, start) {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") return i + 1;
    if (ch === "$" && src[i + 1] === "{") {
      i = skipTemplateExpression(src, i + 2);
      continue;
    }
    i += 1;
  }
  return i;
}

/** 从 `${` 之后开始跳过插值表达式，返回配对 `}` 之后的下标（可嵌套字符串/模板/花括号）。 */
function skipTemplateExpression(src, start) {
  let depth = 0;
  let i = start;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "/" && src[i + 1] === "/") {
      const lineEnd = src.indexOf("\n", i);
      i = lineEnd < 0 ? src.length : lineEnd;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      i = close < 0 ? src.length : close + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipQuoted(src, i, ch);
      continue;
    }
    if (ch === "`") {
      i = skipTemplate(src, i);
      continue;
    }
    if (ch === "{") {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === "}") {
      if (depth === 0) return i + 1;
      depth -= 1;
      i += 1;
      continue;
    }
    i += 1;
  }
  return i;
}

const skipSpaceFrom = (src, start) => {
  let i = start;
  while (i < src.length && /\s/.test(src[i])) i += 1;
  return i;
};

/**
 * 从 openIdx（必须指向 '{'）扫到与它配对的 '}'，返回该对象**第一层**的 key 列表。
 * 只收第一层：嵌套对象里的 key 属于别的命名空间，混进来会掩盖真正的缺失。
 * 返回 { end, keys }，keys 元素为 { name, quoted, start, end }。
 *
 * 已知边界：本扫描器认识注释、字符串、模板字面量，但**不认识正则字面量**。
 * 被它扫描的区域是纯数据字面量（当前不含正则），一旦将来出现正则，花括号配对会
 * 大概率失配并显式报错（FAIL，而不是静默放过）；真需要时给 tokenizer 补正则分支。
 */
function scanObject(src, openIdx) {
  if (src[openIdx] !== "{") {
    throw new Error(`scanObject 起点不是 '{'（实际为 ${JSON.stringify(src[openIdx])}）`);
  }
  const keys = [];
  let depth = 0;
  let i = openIdx + 1;
  // 上一个有意义的 token：只有 "{"/"," 之后才处在"key 位置"，避免把三元表达式的分支当成 key。
  let prevSignificant = "{";

  const isKeyPosition = depth === 0 && (prevSignificant === "{" || prevSignificant === ",");

  while (i < src.length) {
    const ch = src[i];

    if (ch === "/" && src[i + 1] === "/") {
      const lineEnd = src.indexOf("\n", i);
      i = lineEnd < 0 ? src.length : lineEnd;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      i = close < 0 ? src.length : close + 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const end = skipQuoted(src, i, ch);
      if (isKeyPosition && src[skipSpaceFrom(src, end)] === ":") {
        keys.push({ name: src.slice(i + 1, end - 1), quoted: true, start: i, end });
      }
      prevSignificant = ch;
      i = end;
      continue;
    }

    if (ch === "`") {
      i = skipTemplate(src, i);
      prevSignificant = "`";
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[\w$]/.test(src[j])) j += 1;
      const word = src.slice(i, j);
      if (isKeyPosition && src[skipSpaceFrom(src, j)] === ":") {
        keys.push({ name: word, quoted: false, start: i, end: j });
      }
      prevSignificant = word;
      i = j;
      continue;
    }

    if (ch === "{") {
      depth += 1;
      prevSignificant = "{";
      i += 1;
      continue;
    }

    if (ch === "}") {
      if (depth === 0) return { end: i, keys }; // 本对象收尾
      depth -= 1;
      prevSignificant = "}";
      i += 1;
      continue;
    }

    if (!/\s/.test(ch)) prevSignificant = ch;
    i += 1;
  }

  throw new Error("花括号不配对：扫描到文件末尾仍未闭合");
}

/** 取某个常量声明的字符串字面量（`const NAME = "..."`）。 */
function extractConstLiteral(src, name) {
  const pattern = new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*"([^"]*)"`);
  const hit = pattern.exec(src);
  return hit ? hit[1] : null;
}

/* ------------------------------------------------------------------ *
 * 5 项检查
 * ------------------------------------------------------------------ */

/**
 * 1) 入口 ESM 解析
 * 为什么：lib/*.js 就是用户实际加载的文件，语法错一个字符就是插件整个装不上；
 * 仓库没有 tsc/eslint，node --check 是唯一不执行代码就能发现语法错误的门槛。
 * 本机 Node 24 + package.json type:module，--check 按 ESM 解析。
 */
function checkEntrySyntax() {
  const targets = [
    ["lib/client.js", FILES.client],
    ["lib/index.js", FILES.index],
  ];
  const details = [];
  const failures = [];

  for (const [label, absPath] of targets) {
    const result = spawnSync(process.execPath, ["--check", absPath], { encoding: "utf8" });
    if (result.error) {
      failures.push(`${label} 无法执行 node --check：${result.error.message}`);
      details.push(`${label} × 未运行`);
      continue;
    }
    if (result.status === 0) {
      details.push(`${label} ✓ 语法通过`);
    } else {
      const stderr = (result.stderr || "").trim().split("\n").slice(0, 12).join(" / ");
      failures.push(`${label} 语法错误（exit ${result.status}）：${truncate(stderr, 600)}`);
      details.push(`${label} × 语法错误`);
    }
  }

  return failures.length
    ? { ok: false, reason: failures.join("; "), details }
    : { ok: true, details };
}

/**
 * 2) 必需 / 禁止 字符串
 * 为什么：产物是打包后的单文件，删掉字段不会让任何测试变红，只会让功能静默消失。
 * - creditPackages 是本轮积分面板依赖的关键字段，缺了就用不了；
 * - dsm-qoder-composer-panel-dedicated / dedicatedHeader / dedicatedOf 是本轮**删除**的
 *   "专属积分列"，重新出现说明旧代码被误合回来（回潮），必须拦住。
 */
function checkRequiredAndForbiddenStrings() {
  const required = [
    { file: "lib/client.js", abs: FILES.client, needle: "creditPackages", min: 1 },
  ];
  const forbidden = [];
  for (const [label, abs] of [
    ["lib/client.js", FILES.client],
    ["lib/index.js", FILES.index],
  ]) {
    for (const needle of [
      "dsm-qoder-composer-panel-dedicated",
      "dedicatedHeader",
      "dedicatedOf",
    ]) {
      forbidden.push({ file: label, abs, needle, max: 0 });
    }
  }

  const details = [];
  const failures = [];

  for (const item of required) {
    const read = readText(item.abs);
    if (!read.ok) {
      failures.push(read.error);
      details.push(`${item.needle} × 未检查（文件读取失败）`);
      continue;
    }
    const count = occurrences(read.text, item.needle);
    details.push(`${item.file} 必需 "${item.needle}" 命中 ${count} 次（要求 ≥ ${item.min}）`);
    if (count < item.min) failures.push(`${item.file} 缺少必需字符串 "${item.needle}"（命中 ${count} 次）`);
  }

  for (const item of forbidden) {
    const read = readText(item.abs);
    if (!read.ok) {
      failures.push(read.error);
      details.push(`${item.needle} × 未检查（文件读取失败）`);
      continue;
    }
    const count = occurrences(read.text, item.needle);
    details.push(`${item.file} 禁止 "${item.needle}" 命中 ${count} 次（要求 ${item.max}）`);
    if (count > item.max) failures.push(`${item.file} 出现禁止字符串 "${item.needle}" ${count} 次`);
  }

  return failures.length
    ? { ok: false, reason: failures.join("; "), details }
    : { ok: true, details };
}

/**
 * 3) 中英 locale key 对称
 * 为什么：locale 是 ctx.locale.register 的数据，少一个 key 不会崩，但界面会回退成
 * key 原文（或英文），而且只有切到对应语言的用户才看得到——最容易漏、最难被发现。
 * 做法：定位 `const qoderLocales = {`，花括号配对取整个对象，再取顶层 zh / en 两个
 * 子对象，各自收集**第一层** key 后比对两个集合。
 */
function checkLocaleSymmetry() {
  const read = readText(FILES.client);
  if (!read.ok) return { ok: false, reason: read.error };
  const src = read.text;

  const marker = "const qoderLocales =";
  const markerAt = src.indexOf(marker);
  if (markerAt < 0) {
    return { ok: false, reason: `lib/client.js 里找不到 ${marker}（locale 结构变了，请同步更新脚本）` };
  }

  const outerOpen = src.indexOf("{", markerAt + marker.length);
  if (outerOpen < 0) return { ok: false, reason: "找不到 qoderLocales 的对象起点 '{'" };

  const outer = scanObject(src, outerOpen);

  const pickLocaleObject = (localeName) => {
    const key = outer.keys.find((item) => item.name === localeName);
    if (!key) return null;
    const colon = skipSpaceFrom(src, key.end);
    if (src[colon] !== ":") return null;
    const open = skipSpaceFrom(src, colon + 1);
    if (src[open] !== "{") return null;
    return { open, ...scanObject(src, open) };
  };

  const zh = pickLocaleObject("zh");
  const en = pickLocaleObject("en");
  if (!zh) return { ok: false, reason: "qoderLocales 顶层找不到 zh: { ... } 子对象（结构变了，请同步更新脚本）" };
  if (!en) return { ok: false, reason: "qoderLocales 顶层找不到 en: { ... } 子对象（结构变了，请同步更新脚本）" };

  // 只收第一层 key；重复 key 记为 overview 里的提示（对象字面量里重复 key 会静默覆盖）。
  const zhNames = zh.keys.map((item) => item.name);
  const enNames = en.keys.map((item) => item.name);
  const zhSet = new Set(zhNames);
  const enSet = new Set(enNames);

  const onlyZh = [...zhSet].filter((name) => !enSet.has(name));
  const onlyEn = [...enSet].filter((name) => !zhSet.has(name));
  const dupZh = zhNames.filter((name, index) => zhNames.indexOf(name) !== index);
  const dupEn = enNames.filter((name, index) => enNames.indexOf(name) !== index);

  const list = (names) =>
    names.length <= 40 ? names.join(", ") : `${names.slice(0, 40).join(", ")} …（共 ${names.length} 个）`;

  const details = [
    `zh 第一层 key ${zhSet.size} 个（声明 ${zhNames.length} 处），en 第一层 key ${enSet.size} 个（声明 ${enNames.length} 处）`,
  ];
  if (onlyZh.length) details.push(`仅 zh 有：${list(onlyZh)}`);
  if (onlyEn.length) details.push(`仅 en 有：${list(onlyEn)}`);
  if (dupZh.length) details.push(`⚠ zh 内重复 key：${list([...new Set(dupZh)])}`);
  if (dupEn.length) details.push(`⚠ en 内重复 key：${list([...new Set(dupEn)])}`);

  const failures = [];
  if (onlyZh.length) failures.push(`仅 zh 有 ${onlyZh.length} 个 key：${list(onlyZh)}`);
  if (onlyEn.length) failures.push(`仅 en 有 ${onlyEn.length} 个 key：${list(onlyEn)}`);

  return failures.length
    ? { ok: false, reason: failures.join("; "), details }
    : { ok: true, details };
}

/**
 * 4) 版本一致：package.json version ←→ QODER_CONNECT_VERSION
 * 为什么：host-heartbeat 会把 QODER_CONNECT_VERSION 写进磁盘（心跳/状态文件）。
 * 它与 package.json 不一致时，从外部就无法判断用户身上跑的是上游版本还是本地分支，
 * 排查"某人装了哪个构建"会彻底失真。这也是本脚本上线时唯一故意 FAIL 的一项
 * （当前 1.27.1-local.4 vs 1.27.1），正是断言生效的证据。
 */
function checkVersionConsistency() {
  const pkgRead = readText(FILES.pkg);
  if (!pkgRead.ok) return { ok: false, reason: pkgRead.error };
  let pkgVersion;
  try {
    pkgVersion = JSON.parse(pkgRead.text).version;
  } catch (error) {
    return { ok: false, reason: `package.json 不是合法 JSON：${error.message}` };
  }
  if (typeof pkgVersion !== "string" || !pkgVersion) {
    return { ok: false, reason: "package.json 缺少字符串 version 字段" };
  }

  const hbRead = readHeartbeat();
  if (!hbRead.ok) return { ok: false, reason: hbRead.error };
  const hbVersion = extractConstLiteral(hbRead.text, "QODER_CONNECT_VERSION");
  if (hbVersion === null) {
    return { ok: false, reason: `${rel(FILES.heartbeat)} 找不到 const QODER_CONNECT_VERSION = "..."` };
  }

  const details = [
    `package.json version = "${pkgVersion}"`,
    `QODER_CONNECT_VERSION = "${hbVersion}"`,
  ];

  if (pkgVersion !== hbVersion) {
    return {
      ok: false,
      reason: `版本不一致：package.json "${pkgVersion}" ≠ QODER_CONNECT_VERSION "${hbVersion}"`,
      details,
    };
  }
  return { ok: true, details };
}

/**
 * 5) 路由常量一致：client 与 host-heartbeat 的 usage / account-credits 路径
 * 为什么：这两个路径是宿主与前端之间约定的 IPC 路由，两边各写一份字面量。
 * 打包后只要有一边被改动（改名、加前缀、改单复数），请求就会静默 404 / 无响应，
 * 表现为"积分面板一直转圈"，而不是报错——所以必须逐字比对。
 */
function checkRouteConstants() {
  const clientRead = readText(FILES.client);
  if (!clientRead.ok) return { ok: false, reason: clientRead.error };
  const hbRead = readHeartbeat();
  if (!hbRead.ok) return { ok: false, reason: hbRead.error };

  const names = ["QODER_USAGE_PATH", "QODER_ACCOUNT_CREDITS_PATH"];
  const details = [];
  const failures = [];

  for (const name of names) {
    const inClient = extractConstLiteral(clientRead.text, name);
    const inHeartbeat = extractConstLiteral(hbRead.text, name);

    if (inClient === null) {
      failures.push(`lib/client.js 找不到 const ${name} = "..."`);
      details.push(`${name} × client 未定义`);
      continue;
    }
    if (inHeartbeat === null) {
      failures.push(`${rel(FILES.heartbeat)} 找不到 const ${name} = "..."`);
      details.push(`${name} × host-heartbeat 未定义`);
      continue;
    }

    details.push(`${name}：client "${inClient}" ⇄ host-heartbeat "${inHeartbeat}"`);
    if (inClient !== inHeartbeat) {
      failures.push(`${name} 不一致：client "${inClient}" ≠ host-heartbeat "${inHeartbeat}"`);
    }
  }

  return failures.length
    ? { ok: false, reason: failures.join("; "), details }
    : { ok: true, details };
}

/* ------------------------------------------------------------------ *
 * 运行
 * ------------------------------------------------------------------ */

/**
 * 清单兼容性：0.3 线的门禁只看 `engines.dsh`，而 `peerDependencies` 是给人看的。
 *
 * 为什么需要这条：`engines.dsh` 缺失时宿主回落到 peerDependencies，而上游 1.27.1 的
 * 上界全是 `<0.3.0-0` —— `0.3.0-alpha.1` 不满足它，整条 0.3 线被判不兼容、插件被跳过，
 * 而磁盘上的代码看起来完全正常（1.27.1-local.7 的现场）。反过来，只改 peers 不改
 * engines 也没用：有 engines 时宿主只认 engines。
 *
 * 另外两条同源约束：
 * - `dsh.client.platform` 必须是字符串（0.3 的 client-modules 校验会抛）；
 * - `dsh.client.inject` 不得再列 0.3 已移除的 `dsh-client-ui-settings-plugins`，
 *   列一个装不上的包会让浏览器半在模块解析阶段失败。
 */
function checkManifestCompat() {
  const pkgRead = readText(FILES.pkg);
  if (!pkgRead.ok) return { ok: false, reason: pkgRead.error };
  let pkg;
  try {
    pkg = JSON.parse(pkgRead.text);
  } catch (error) {
    return { ok: false, reason: `package.json 不是合法 JSON：${error.message}` };
  }

  const problems = [];
  const details = [];

  const enginesDsh = pkg?.engines?.dsh;
  if (typeof enginesDsh !== "string" || enginesDsh.trim() === "") {
    problems.push("engines.dsh 缺失或不是非空字符串（有它时宿主只认它）");
  } else {
    details.push(`engines.dsh = "${enginesDsh}"`);
  }

  const platform = pkg?.dsh?.client?.platform;
  if (typeof platform !== "string" || platform.trim() === "") {
    problems.push("dsh.client.platform 不是非空字符串");
  } else {
    details.push(`dsh.client.platform = "${platform}"`);
  }

  const inject = pkg?.dsh?.client?.inject;
  if (inject === undefined) {
    details.push("dsh.client.inject 缺席（允许）");
  } else if (!Array.isArray(inject) || inject.some((item) => typeof item !== "string")) {
    problems.push("dsh.client.inject 必须是字符串数组");
  } else {
    details.push(`dsh.client.inject = [${inject.map((item) => JSON.stringify(item)).join(", ")}]`);
    if (inject.includes("@deepseek-ai/dsh-client-ui-settings-plugins")) {
      problems.push("dsh.client.inject 仍列着 0.3 已移除的 @deepseek-ai/dsh-client-ui-settings-plugins");
    }
  }

  const peers = pkg?.peerDependencies ?? {};
  const ceilings = Object.entries(peers)
    .filter(([, range]) => typeof range === "string" && range.includes("<0.3.0-0"))
    .map(([name]) => name);
  if (ceilings.length > 0) {
    problems.push(`peerDependencies 仍有 <0.3.0-0 上界（会把 0.3 挡在门外）：${ceilings.join(", ")}`);
  }
  details.push(`peerDependencies 含 <0.3.0-0 上界的条目：${ceilings.length}`);

  if (problems.length > 0) return { ok: false, reason: problems.join("; "), details };
  return { ok: true, details };
}

const CHECKS = [
  ["入口 ESM 解析（node --check）", checkEntrySyntax],
  ["必需/禁止字符串", checkRequiredAndForbiddenStrings],
  ["中英 locale key 对称", checkLocaleSymmetry],
  ["版本一致（package.json ⇄ QODER_CONNECT_VERSION）", checkVersionConsistency],
  ["路由常量一致（usage / account-credits）", checkRouteConstants],
  ["清单兼容性（engines.dsh / client 清单 / peer 上界）", checkManifestCompat],
];

console.log("dsh-connect-qoder 产物校验（lib/ 为唯一发布物）");
console.log(`仓库根: ${REPO_ROOT}`);
console.log(`Node  : ${process.version}`);
console.log(`心跳产物: ${rel(FILES.heartbeat)}`);
console.log("");

let passed = 0;
let failed = 0;

for (const [name, run] of CHECKS) {
  let result;
  try {
    result = run();
  } catch (error) {
    result = { ok: false, reason: `检查本身抛出异常：${error && error.message ? error.message : String(error)}` };
  }

  if (result.ok) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}: ${result.reason}`);
  }
  for (const line of result.details || []) console.log(`      · ${line}`);
  console.log("");
}

console.log(`${passed} passed, ${failed} failed`);

// 用 exitCode 而不是 process.exit()：后者可能截断管道里尚未冲刷的 stdout。
process.exitCode = failed === 0 ? 0 : 1;
