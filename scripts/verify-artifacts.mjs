#!/usr/bin/env node
/**
 * dsh-connect-qoder 产物级校验。
 *
 * 为什么需要这个脚本：本仓库**只发布构建产物**（lib/client.js、lib/index.js、
 * lib/host-heartbeat-<hash>.js、lib/transfer-<hash>.js、lib/bin.js、lib/index.d.ts、
 * lib/credit-rules.js），仓库里没有 src/、tests/、tsconfig.json；package.json 里的
 * build / typecheck 指向的东西并不存在（test 现由 node --test 的积分回归测试承接），
 * 等于没有完整的构建校验。于是"改产物漏字段""locale 只加了一种语言""版本号忘了同步"
 * 这类问题只能等用户装上之后才发现。本脚本用零依赖的方式把 10 条断言固化成一条命令：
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

/**
 * 同类「带构建哈希的产物」的通用解析（当前用于 lib/transfer-<hash>.js）。
 *
 * 与 {@link resolveHeartbeatArtifact} 同一条纪律：**恰好一份**才算解析成功，
 * 0 份（缺失 / 改名）与 >1 份（旧哈希残留）都报错而不是猜一份来校验。
 *
 * 为什么不直接复用它：host-heartbeat 那一份在模块加载期就落进了 FILES，
 * 它的 error 文案还被第 4、5 项断言当作失败原因原样打印；把那个函数改成通用的，
 * 等于顺手改掉既有断言的输出。这里另起一个，只服务新增的语法覆盖。
 */
function resolveHashedArtifact(pattern, sample) {
  let candidates = [];
  try {
    candidates = readdirSync(LIB_DIR).filter((name) => pattern.test(name));
  } catch {
    candidates = [];
  }
  if (candidates.length === 1) return { path: path.join(LIB_DIR, candidates[0]) };
  if (candidates.length === 0) {
    return {
      path: path.join(LIB_DIR, sample),
      error: `lib/ 下找不到 ${pattern} 匹配的产物（产物缺失或已被改名）`,
    };
  }
  return {
    path: path.join(LIB_DIR, sample),
    error: `lib/ 下有多份 ${pattern} 匹配的产物（${candidates.join(", ")}），无法确定校验目标（可能是旧构建残留）`,
  };
}

const TRANSFER = resolveHashedArtifact(/^transfer-.*\.js$/, "transfer-Bb_d81e3.js");

/** 被校验的产物与清单文件（全部相对仓库根定位）。 */
const FILES = {
  client: path.join(LIB_DIR, "client.js"),
  index: path.join(LIB_DIR, "index.js"),
  heartbeat: HEARTBEAT.path,
  creditRules: path.join(LIB_DIR, "credit-rules.js"),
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
 * 检查项 1–7（既有断言，判定逻辑未改）
 * ------------------------------------------------------------------ */

/**
 * 1) 入口 / 运行时产物 ESM 解析
 * 为什么：lib/*.js 就是用户实际加载的文件，语法错一个字符就是插件整个装不上；
 * 仓库没有 tsc/eslint，node --check 是唯一不执行代码就能发现语法错误的门槛。
 * 本机 Node 24 + package.json type:module，--check 按 ESM 解析。
 *
 * 覆盖范围（本轮补齐）：除 client.js / index.js 两个入口外，运行时还会加载
 * bin.js（CLI；首行是 `#!/usr/bin/env node`，node --check 会剥掉 shebang，实测 exit 0）、
 * 纯积分规则模块 credit-rules.js（index.js / bin.js 共用），以及两份带构建哈希的分块
 * host-heartbeat-<hash>.js / transfer-<hash>.js。
 * 它们此前完全落在任何语法门槛之外，改坏一个字符同样只在用户装上后才暴露。
 */
function checkEntrySyntax() {
  const targets = [
    ["lib/client.js", FILES.client],
    ["lib/index.js", FILES.index],
    ["lib/bin.js", path.join(LIB_DIR, "bin.js")],
    ["lib/credit-rules.js", FILES.creditRules],
  ];
  const details = [];
  const failures = [];

  // 带哈希的两份按 glob 解析；解析失败记成本项 FAIL，而不是静默少校验一个文件。
  if (HEARTBEAT.error) failures.push(HEARTBEAT.error);
  else targets.push([rel(HEARTBEAT.path), HEARTBEAT.path]);
  if (TRANSFER.error) failures.push(TRANSFER.error);
  else targets.push([rel(TRANSFER.path), TRANSFER.path]);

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
 * 提取一段文案里的 `{name}` 占位符集合（去重、排序后返回数组，便于直接比较）。
 * 只认 `{` + 字母数字下划线 + `}`；其它花括号写法不属于 locale 参数约定，不匹配。
 */
function placeholdersOf(text) {
  const names = new Set();
  // 模板字面量里的 `${...}` 是 JS 插值，不是 t() 的 `{name}` 占位符：先剔掉再匹配。
  const cleaned = String(text).replace(/\$\{[^{}]*\}/g, "");
  for (const match of cleaned.matchAll(/\{([A-Za-z0-9_]+)\}/g)) names.add(match[1]);
  return [...names].sort();
}

/** 比较 zh / en 两条文案的占位符集合；一致返回 null，否则返回两侧集合。 */
function placeholderMismatch(zhText, enText) {
  const zhNames = placeholdersOf(zhText);
  const enNames = placeholdersOf(enText);
  const same = zhNames.length === enNames.length && zhNames.every((name, index) => name === enNames[index]);
  return same ? null : { zh: zhNames, en: enNames };
}

/**
 * 从 `scanObject` 给出的 key 项读出它对应的字符串字面量原文。
 * 接受单/双引号字符串与模板字面量（locale 字典里 `row.title` 是模板字面量，含
 * `${QODER_PACKAGE_NAME}` 插值）；拼接等其它表达式返回 ok:false，由调用方记成
 * FAIL 而不是静默跳过，避免结构变化后占位符检查悄悄失效。
 */
function readLocaleStringValue(src, keyItem) {
  const colon = skipSpaceFrom(src, keyItem.end);
  if (src[colon] !== ":") return { ok: false, reason: "key 后缺少 ':'" };
  const start = skipSpaceFrom(src, colon + 1);
  const quote = src[start];
  if (quote !== '"' && quote !== "'" && quote !== "`") return { ok: false, reason: "值不是字符串或模板字面量" };
  const end = quote === "`" ? skipTemplate(src, start) : skipQuoted(src, start, quote);
  if (end > src.length || end <= start + 1 || src[end - 1] !== quote) {
    return { ok: false, reason: "字符串字面量未闭合" };
  }
  return { ok: true, value: src.slice(start + 1, end - 1) };
}

/**
 * 3) 中英 locale key 对称 + 占位符对称
 * 为什么：locale 是 ctx.locale.register 的数据，少一个 key 不会崩，但界面会回退成
 * key 原文（或英文），而且只有切到对应语言的用户才看得到——最容易漏、最难被发现。
 * 做法：定位 `const qoderLocales = {`，花括号配对取整个对象，再取顶层 zh / en 两个
 * 子对象，各自收集**第一层** key 后比对两个集合；并逐个读取两侧字符串字面量，
 * 比较 `{name}` 占位符集合是否一致（key 相同但占位符写错，`t()` 会静默少填/多留字段）。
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

  // 占位符对称：逐键读取两侧字符串字面量，比较 `{name}` 集合（排序去重后）。
  const readValueMap = (obj) => {
    const map = new Map();
    const unparsed = [];
    for (const item of obj.keys) {
      const literal = readLocaleStringValue(src, item);
      if (!literal.ok) {
        unparsed.push(`${item.name}（${literal.reason}）`);
        continue;
      }
      map.set(item.name, literal.value);
    }
    return { map, unparsed };
  };
  const zhValues = readValueMap(zh);
  const enValues = readValueMap(en);
  if (zhValues.unparsed.length) {
    failures.push(`zh locale 有 ${zhValues.unparsed.length} 个值无法解析：${list(zhValues.unparsed)}`);
  }
  if (enValues.unparsed.length) {
    failures.push(`en locale 有 ${enValues.unparsed.length} 个值无法解析：${list(enValues.unparsed)}`);
  }

  const formatPlaceholders = (names) => (names.length ? names.map((name) => `{${name}}`).join(", ") : "（无）");
  const mismatchList = [];
  let compared = 0;
  for (const [name, zhText] of zhValues.map) {
    if (!enValues.map.has(name)) continue;
    compared += 1;
    const diff = placeholderMismatch(zhText, enValues.map.get(name));
    if (diff) mismatchList.push(`${name}（zh: ${formatPlaceholders(diff.zh)} / en: ${formatPlaceholders(diff.en)}）`);
  }
  details.push(`占位符检查：已比较 ${compared} 个键，${mismatchList.length ? `${mismatchList.length} 个不一致` : "全部一致"}`);
  if (mismatchList.length) {
    failures.push(`locale 占位符不一致 ${mismatchList.length} 个：${list(mismatchList)}`);
    details.push(`占位符不一致：${list(mismatchList)}`);
  }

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

/* ------------------------------------------------------------------ *
 * 依赖与宿主线一致
 *
 * 为什么：0.3.0-alpha.1 宿主自带 @deepseek-ai/schemastery@3.20.0-alpha.4。插件若把
 * dependencies 钉在 3.18.4，`import "@deepseek-ai/schemastery"` 会优先解析到随包那份，
 * 于是宿主设置系统与插件各持一套 schemastery 实例（Schema 身份、volatile 语义都不共享）；
 * 反过来只改 dependencies 不改 peers，宿主按 peers 得出的结论又是另一套。两条必须同时成立：
 *
 *   a) dependencies 的值 = 宿主随身版本（本脚本断言 3.20.0-alpha.4）；
 *   b) peerDependencies 里 schemastery 的范围仍覆盖 3.18 这条线（下界含 `>=3.18`）。
 *
 * 关于 semver：刻意**不引入 semver 依赖**，只做一个"下限包含"的粗判——按 `||` 切子句，
 * 取每个子句里的 `>=` 下界，按 major.minor.patch 三元组比较（忽略 prerelease / build）。
 * 不做严格判定的理由：3.20.0-alpha.4 带 prerelease，按 node-semver 规则，任何缺少同号
 * prerelease 比较器的范围（包括本仓库 peers 写的 `>=3.18.2 <4.0.0`）都会把它判为不满足，
 * 那等于把"与宿主同版本"这件事本身判成 FAIL，与检查目的相反。上界 `<` 不参与判定。
 * ------------------------------------------------------------------ */

const SCHEMASTERY = "@deepseek-ai/schemastery";
const SCHEMASTERY_HOST_VERSION = "3.20.0-alpha.4";
const SCHEMASTERY_PEER_MIN_LINE = ">=3.18";

/** "3.20.0-alpha.4" → [3, 20, 0]；解析不了返回 null。 */
function versionTriplet(value) {
  const hit = /^(\d+)\.(\d+)\.(\d+)/.exec(String(value).trim());
  return hit ? [Number(hit[1]), Number(hit[2]), Number(hit[3])] : null;
}

function compareTriplet(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

/**
 * 最小范围包含判断：存在一个 `||` 子句，其**所有** `>=` 下界都不高于 version。
 * 返回 { ok, clauses, clauseBounds }，clauseBounds 供 details 打印实际读到的下限。
 */
function satisfiesLowerBounds(version, range) {
  const target = versionTriplet(version);
  if (!target) return { ok: false, clauses: [], clauseBounds: [] };
  const clauses = String(range)
    .split("||")
    .map((item) => item.trim())
    .filter(Boolean);
  const clauseBounds = clauses.map((clause) =>
    [...clause.matchAll(/>=\s*(\d+\.\d+\.\d+)/g)].map((hit) => hit[1]),
  );
  const satisfied = clauseBounds.filter(
    (bounds) =>
      bounds.length > 0 &&
      bounds.every((bound) => {
        const triple = versionTriplet(bound);
        return triple !== null && compareTriplet(target, triple) >= 0;
      }),
  );
  return { ok: satisfied.length > 0, clauses, clauseBounds };
}

/**
 * 7) 依赖与宿主线一致：dependencies 的 schemastery ⇄ peerDependencies 的允许范围。
 * dependencies 没声明 schemastery 时本项不判定（只记录 peers 实际值），
 * 因为"不随包携带"也是一种合理形态。
 */
function checkDependencyBaseline() {
  const pkgRead = readText(FILES.pkg);
  if (!pkgRead.ok) return { ok: false, reason: pkgRead.error };
  let pkg;
  try {
    pkg = JSON.parse(pkgRead.text);
  } catch (error) {
    return { ok: false, reason: `package.json 不是合法 JSON：${error.message}` };
  }

  const deps = pkg?.dependencies ?? {};
  const peers = pkg?.peerDependencies ?? {};
  const depValue = deps[SCHEMASTERY];
  const peerValue = peers[SCHEMASTERY];
  const details = [];
  const problems = [];

  details.push(`dependencies ${SCHEMASTERY} = ${JSON.stringify(depValue ?? null)}`);
  details.push(`peerDependencies ${SCHEMASTERY} = ${JSON.stringify(peerValue ?? null)}`);

  if (depValue === undefined) {
    details.push("dependencies 未声明 schemastery → 跳过本项判定（不随包携带）");
    return { ok: true, details };
  }

  if (typeof depValue !== "string" || depValue.trim() !== SCHEMASTERY_HOST_VERSION) {
    problems.push(
      `dependencies ${SCHEMASTERY} 应钉宿主随身版本 "${SCHEMASTERY_HOST_VERSION}"，实际 ${JSON.stringify(depValue)}`,
    );
  }

  if (typeof peerValue !== "string" || peerValue.trim() === "") {
    problems.push(`peerDependencies 缺少 ${SCHEMASTERY} 的范围声明`);
  } else {
    if (!peerValue.includes(SCHEMASTERY_PEER_MIN_LINE)) {
      problems.push(
        `peerDependencies ${SCHEMASTERY} 范围不含 ${SCHEMASTERY_PEER_MIN_LINE} 下界（实际 "${peerValue}"）`,
      );
    }
    if (typeof depValue === "string") {
      const containment = satisfiesLowerBounds(depValue, peerValue);
      const printed = containment.clauseBounds
        .map((bounds, index) => `${containment.clauses[index]} → [${bounds.map((b) => `>=${b}`).join(", ") || "无下限"}]`)
        .join(" | ");
      details.push(
        `下限包含判断：dependencies "${depValue}" vs peers 子句 { ${printed} } → ${containment.ok ? "满足" : "不满足"}`,
      );
      if (!containment.ok) {
        problems.push(
          `dependencies "${depValue}" 不满足 peerDependencies "${peerValue}" 的任何一个下限子句`,
        );
      }
    }
  }

  // 随包实体副本只作提示：换不换由维护者决定（本脚本不读也不改 lib/ 之外的产物）。
  const bundled = readText(path.join(REPO_ROOT, "node_modules", "@deepseek-ai", "schemastery", "package.json"));
  if (bundled.ok) {
    try {
      const bundledVersion = JSON.parse(bundled.text).version;
      details.push(
        bundledVersion === SCHEMASTERY_HOST_VERSION
          ? `随包实体副本 node_modules/@deepseek-ai/schemastery = "${bundledVersion}"（与宿主同版本）`
          : `随包实体副本 node_modules/@deepseek-ai/schemastery = "${bundledVersion}" ≠ "${SCHEMASTERY_HOST_VERSION}"（仅提示：替换策略由维护者决定，不影响本项判定）`,
      );
    } catch {
      details.push("随包实体副本 package.json 解析失败（仅提示，不影响本项判定）");
    }
  } else {
    details.push("随包实体副本不存在于 node_modules/@deepseek-ai/schemastery（无法提示版本，不影响本项判定）");
  }

  if (problems.length > 0) return { ok: false, reason: problems.join("; "), details };
  return { ok: true, details };
}

/* ------------------------------------------------------------------ *
 * 产物结构断言：CSS 常量 与 客户端模块工厂
 *
 * 背景（1.27.1-local.9 的真实事故）：`const QODER_CARD_CSS = `...`;` 里的一段注释
 * 写了未转义的反引号，模板提前结束，整个常量被解析成减法表达式（`.dsm` - `qoder`
 * - `pool` - `save` - `bar` …），而 `node --check` 依然通过 —— 语法合法、语义全错，
 * 客户端模块工厂执行时直接崩溃。下面这两项就是给这类「语法合法但语义错位」补的
 * 确定性断言：它们不看语义，只看**词法形状**，所以不依赖任何运行时。
 * ------------------------------------------------------------------ */

/** 1 基行号；只用于报错定位，调用次数是个位数，逐字节数换行即可。 */
function lineOf(src, index) {
  let line = 1;
  const limit = Math.min(index, src.length);
  for (let i = 0; i < limit; i += 1) if (src.charCodeAt(i) === 10) line += 1;
  return line;
}

/** 跳过空白与注释，返回下一个有效字符的下标。 */
function skipSpaceAndComments(src, start) {
  let i = start;
  for (;;) {
    while (i < src.length && /\s/.test(src[i])) i += 1;
    if (src[i] === "/" && src[i + 1] === "/") {
      const lineEnd = src.indexOf("\n", i);
      i = lineEnd < 0 ? src.length : lineEnd;
      continue;
    }
    if (src[i] === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      i = close < 0 ? src.length : close + 2;
      continue;
    }
    return i;
  }
}

/**
 * `/` 是否可能是一个正则字面量的开头。
 *
 * 与 scanObject 注释里那条「已知边界」同一个态度：正则与除法在词法上只能靠前一个
 * token 区分，这里做的是**够用**的启发式。判错的代价有限 —— 把正则当除法，最坏是
 * 扫描器走进正则体内部，但 {@link skipRegexLiteral} 还要求「同一行内闭合」，闭不上
 * 就退回按除法处理（i += 1），不会把整份文件吞掉。
 */
function regexCanStartAfter(prev) {
  if (prev === "") return true;
  if (/[\w$]/.test(prev)) {
    return [
      "return", "typeof", "instanceof", "in", "of", "new", "delete", "void",
      "throw", "case", "do", "else", "yield", "await",
    ].includes(prev);
  }
  if (prev === ")" || prev === "]" || prev === "}") return false;
  return true;
}

/** 跳过一个正则字面量（含 flags）；闭不上返回 -1，表示这里其实是除号。 */
function skipRegexLiteral(src, start) {
  let i = start + 1;
  let inClass = false;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\n") return -1;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      i += 1;
      while (i < src.length && /[a-z]/i.test(src[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return -1;
}

/**
 * 从一个反引号开始，找到**同一层**的收尾反引号。
 *
 * 与既有 `skipTemplate` 的区别：那个只回答「后面从哪继续」，这个还要回答「有没有
 * 闭合」与「${} 插值几处」，因为断言需要把"模板根本没闭合"和"模板提前闭合、后面
 * 接了运算符"区分成两句可读的失败原因。
 *
 * 转义规则按 JS 词法：`\` 吞掉下一个字符，所以 `\`` 不会收尾；`${` 交给
 * `skipTemplateExpression` 跳过（它已认识嵌套字符串 / 嵌套模板 / 注释）。
 */
function scanTemplateLiteral(src, start) {
  let i = start + 1;
  let interpolations = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") return { end: i + 1, interpolations, unterminated: false };
    if (ch === "$" && src[i + 1] === "{") {
      interpolations += 1;
      i = skipTemplateExpression(src, i + 2);
      continue;
    }
    i += 1;
  }
  return { end: -1, interpolations, unterminated: true };
}

/**
 * 收集所有「`const <名字><后缀> = …`」声明的位置。
 *
 * 用一次前向词法扫描而不是正则：正则会在注释、字符串、模板体里误命中 ——
 * 本脚本自己的注释里就写着 `const X_CSS = ...` 这种字样。
 */
function findConstDeclarations(src, suffix) {
  const found = [];
  let i = 0;
  let prev = "";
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
      prev = ch;
      continue;
    }
    if (ch === "`") {
      i = skipTemplate(src, i);
      prev = "`";
      continue;
    }
    if (ch === "/" && regexCanStartAfter(prev)) {
      const end = skipRegexLiteral(src, i);
      if (end > 0) {
        i = end;
        prev = "regex";
        continue;
      }
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[\w$]/.test(src[j])) j += 1;
      const word = src.slice(i, j);
      if (word === "const" || word === "let" || word === "var") {
        const nameAt = skipSpaceAndComments(src, j);
        if (/[A-Za-z_$]/.test(src[nameAt] ?? "")) {
          let k = nameAt + 1;
          while (k < src.length && /[\w$]/.test(src[k])) k += 1;
          const name = src.slice(nameAt, k);
          if (name.endsWith(suffix)) {
            found.push({ keyword: word, name, afterName: k, line: lineOf(src, i) });
          }
        }
      }
      prev = word;
      i = j;
      continue;
    }

    if (!/\s/.test(ch)) prev = ch;
    i += 1;
  }
  return found;
}

/**
 * 判定一个 `*_CSS` 常量的初始化表达式**是不是单个模板字面量、且紧跟 `;`**。
 *
 * 这是「模板体内不得出现未转义反引号」的可判定形式：按 JS 词法，体内任何未转义的
 * 反引号**就是**收尾反引号（词法上无法区分"有意"与"笔误"），所以真正的判据只能
 * 落在收尾之后 —— 收尾后面必须是 `;`。一旦有人像 local.9 那样在注释里写了裸反引号，
 * 模板就在那里收尾，后面接的是 CSS 文本或 `+` 运算符，于是这里必然报错。
 *
 * 同时排除另外两种同源形态：初始化不是模板（被改成字符串 / 拼接 / 变量），以及
 * 模板根本没闭合（报"未闭合"而不是含糊的"配平失败"）。
 */
function verifyCssConstantInitializer(src, declaration) {
  const equalsAt = skipSpaceAndComments(src, declaration.afterName);
  if (src[equalsAt] !== "=") {
    return {
      ok: false,
      reason: `${declaration.name} 后面不是 "="（实际 ${JSON.stringify(src[equalsAt] ?? "EOF")}）`,
    };
  }

  const valueAt = skipSpaceAndComments(src, equalsAt + 1);
  if (src[valueAt] !== "`") {
    return {
      ok: false,
      reason: `${declaration.name} 的初始化表达式不是模板字面量（首字符 ${JSON.stringify(src[valueAt] ?? "EOF")}）—— 模板很可能已被提前结束，后面接的是运算符`,
    };
  }

  const template = scanTemplateLiteral(src, valueAt);
  if (template.unterminated) {
    return { ok: false, reason: `${declaration.name} 的模板字面量没有收尾反引号（未闭合）` };
  }

  const afterAt = skipSpaceAndComments(src, template.end);
  if (src[afterAt] !== ";") {
    return {
      ok: false,
      reason: `${declaration.name} 的模板在第 ${lineOf(src, template.end - 1)} 行收尾，但后面紧跟 ${JSON.stringify(src.slice(afterAt, afterAt + 24))} 而不是 ";" —— 体内出现了未转义的反引号，模板被提前结束`,
    };
  }

  return {
    ok: true,
    bodyStart: valueAt + 1,
    bodyEnd: template.end - 1,
    interpolations: template.interpolations,
    line: declaration.line,
  };
}

/** 对一段源码做 CSS 常量判定；真实检查与自检共用这一份，避免自检与实测分叉。 */
function evaluateCssConstants(src, requiredNames) {
  const declarations = findConstDeclarations(src, "_CSS");
  const seen = new Map();
  for (const declaration of declarations) {
    if (!seen.has(declaration.name)) seen.set(declaration.name, declaration);
  }

  const details = [];
  const failures = [];
  details.push(
    `找到 ${seen.size} 个以 _CSS 结尾的常量：${seen.size === 0 ? "（无）" : [...seen.keys()].join(", ")}`,
  );

  for (const name of requiredNames) {
    if (!seen.has(name)) {
      failures.push(`找不到 const ${name} = <模板字面量>;（CSS 常量被改名或删除，请同步更新本脚本）`);
    }
  }

  for (const [name, declaration] of seen) {
    const verdict = verifyCssConstantInitializer(src, declaration);
    if (verdict.ok) {
      details.push(
        `${name}（第 ${declaration.line} 行）✓ 单个模板字面量，正文 ${verdict.bodyEnd - verdict.bodyStart} 字符，插值 ${verdict.interpolations} 处，紧跟 ";"`,
      );
    } else {
      failures.push(`第 ${declaration.line} 行 ${verdict.reason}`);
      details.push(`${name}（第 ${declaration.line} 行）× 结构异常`);
    }
  }

  return failures.length
    ? { ok: false, reason: failures.join("; "), details }
    : { ok: true, details };
}

/**
 * 从 start（必须是左括号）开始配平，返回第一个让栈变空的位置。
 * 跳过字符串 / 模板 / 注释 / 正则，所以模板体里的括号不会被当成代码。
 */
function balanceBrackets(src, start) {
  const stack = [];
  const closingOf = { "(": ")", "[": "]", "{": "}" };
  let i = start;
  let prev = "";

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
      prev = ch;
      continue;
    }
    if (ch === "`") {
      const template = scanTemplateLiteral(src, i);
      if (template.unterminated) {
        return { ok: false, reason: `第 ${lineOf(src, i)} 行起的模板字面量没有收尾反引号` };
      }
      i = template.end;
      prev = "`";
      continue;
    }
    if (ch === "/" && regexCanStartAfter(prev)) {
      const end = skipRegexLiteral(src, i);
      if (end > 0) {
        i = end;
        prev = "regex";
        continue;
      }
    }

    if (ch === "(" || ch === "[" || ch === "{") {
      stack.push({ ch, at: i });
      prev = ch;
      i += 1;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      const top = stack.pop();
      if (top === undefined) {
        return { ok: false, reason: `第 ${lineOf(src, i)} 行出现多余的 "${ch}"` };
      }
      if (closingOf[top.ch] !== ch) {
        return {
          ok: false,
          reason: `第 ${lineOf(src, i)} 行的 "${ch}" 与第 ${lineOf(src, top.at)} 行的 "${top.ch}" 不配对`,
        };
      }
      prev = ch;
      i += 1;
      if (stack.length === 0) return { ok: true, end: i };
      continue;
    }

    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[\w$]/.test(src[j])) j += 1;
      prev = src.slice(i, j);
      i = j;
      continue;
    }

    if (!/\s/.test(ch)) prev = ch;
    i += 1;
  }

  return {
    ok: false,
    reason: stack.length
      ? `到文件末尾仍有 ${stack.length} 个未闭合括号（最外层是第 ${lineOf(src, stack[0].at)} 行的 "${stack[0].ch}"）`
      : "扫描到文件末尾仍未找到配平点",
  };
}

const FACTORY_PREFIX = "window.__ModuleLoader__.load(";

/**
 * 对一段源码做「工厂前缀 + 配平 + 收尾」判定；真实检查与自检共用这一份。
 *
 * 为什么这条能挡住"模板被提前结束、后面的代码被吞进字符串"：模板一旦提前收尾，
 * 后面的 `});` 就变成真正的代码（多出收尾）或变成字符串内容（少一层收尾），两种
 * 情形都会让「最后一个有效 token 恰好是配平的 `);`」不成立。
 */
function evaluateModuleFactory(src) {
  const firstAt = src.search(/\S/);
  if (firstAt < 0) return { ok: false, reason: "源码为空" };

  if (src.startsWith(FACTORY_PREFIX, firstAt) !== true) {
    return {
      ok: false,
      reason: `第 ${lineOf(src, firstAt)} 行不是以 ${JSON.stringify(FACTORY_PREFIX)} 开头（实际开头 ${JSON.stringify(src.slice(firstAt, firstAt + 48))}）`,
    };
  }

  const openAt = firstAt + FACTORY_PREFIX.length - 1;
  const balance = balanceBrackets(src, openAt);
  const details = [`工厂前缀在第 ${lineOf(src, firstAt)} 行，"(" 在偏移 ${openAt}`];

  if (!balance.ok) {
    details.push(`配平失败：${balance.reason}`);
    return { ok: false, reason: `模块工厂括号不配平：${balance.reason}`, details };
  }
  details.push(`配对收尾 ")" 在第 ${lineOf(src, balance.end - 1)} 行（偏移 ${balance.end - 1}）`);

  let tailAt = skipSpaceAndComments(src, balance.end);
  if (src[tailAt] !== ";") {
    return {
      ok: false,
      reason: `工厂调用收尾 ")" 之后第 ${lineOf(src, tailAt)} 行是 ${JSON.stringify(src.slice(tailAt, tailAt + 32))} 而不是 ";"（模板可能吞掉了后面的代码）`,
      details,
    };
  }
  tailAt = skipSpaceAndComments(src, tailAt + 1);
  if (tailAt !== src.length) {
    return {
      ok: false,
      reason: `工厂调用 ");" 之后第 ${lineOf(src, tailAt)} 行还有 ${src.length - tailAt} 个字符的有效代码 ${JSON.stringify(src.slice(tailAt, tailAt + 48))} —— 最后一个有效 token 不是配平的 "});"`,
      details,
    };
  }

  details.push('配对 ");" 之后只剩空白与注释，最后一个有效 token 就是配平的 ");"');
  return { ok: true, details };
}

/** 必须存在的 CSS 常量（本轮事故涉及的两个）。 */
const CSS_CONSTANTS_REQUIRED = ["QODER_CARD_CSS", "QODER_COMPOSER_CSS"];

/**
 * 8) CSS 常量结构
 * 为什么：见本节开头那段事故说明。`node --check` 对"模板提前结束"完全无感 ——
 * 减法表达式也是合法语法 —— 只有检查**词法形状**才拦得住。
 */
function checkCssConstantStructure() {
  const read = readText(FILES.client);
  if (!read.ok) return { ok: false, reason: read.error };
  return evaluateCssConstants(read.text, CSS_CONSTANTS_REQUIRED);
}

/**
 * 9) 客户端模块工厂配平
 * 为什么：client.js 是 `window.__ModuleLoader__.load({ … })` 的单个调用。模板被
 * 提前结束时，最先失配的就是这个外层括号 —— 它比"某个常量解析错了"更接近真实后果
 * （整个浏览器半加载不出来）。
 */
function checkModuleFactoryBalance() {
  const read = readText(FILES.client);
  if (!read.ok) return { ok: false, reason: read.error };
  return evaluateModuleFactory(read.text);
}

/**
 * 10) 校验器自检
 * 为什么：本脚本没有测试。如果上述判定函数被"顺手简化"成永远返回 ok，后续
 * 所有版本都会得到假 PASS，而且没人会察觉。这里把已知好样本与已知坏样本作为
 * **字符串常量**喂给同一份判定函数（CSS 常量结构 / 模块工厂配平 / 占位符比较），
 * 断言判定仍然分得清 —— 不读也不改 lib/。
 */
function checkVerifierSelfTest() {
  const cssCases = [
    ["普通模板", true, "const X_CSS = `\n.a{color:red}\n`;"],
    ["含 ${} 插值", true, "const X_CSS = `a${x}b`;"],
    ["插值内嵌套模板", true, "const X_CSS = `a${`b${c}`}d`;"],
    ["体内含转义反引号", true, "const X_CSS = `a\\`b`;"],
    ["模板后接 + 运算（被提前结束）", false, "const X_CSS = `a` + `b`;"],
    ["注释里的裸反引号（local.9 事故形态）", false, "const X_CSS = `\n/* `.x` */\n`;"],
    ["未闭合模板", false, "const X_CSS = `abc"],
    ["初始化不是模板字面量", false, "const X_CSS = 'abc';"],
  ];

  const factoryCases = [
    ["完整工厂", true, 'window.__ModuleLoader__.load({\n  id: "x",\n  factory: (require) => {\n    return 1;\n  }\n});\n'],
    ["多一层收尾（后面的代码没被吞）", false, 'window.__ModuleLoader__.load({\n  id: `x`\n});\n});\n'],
    ["少一层收尾（后面的代码被吞了）", false, 'window.__ModuleLoader__.load({\n  id: "x",\n  factory: () => { return 1; }\n'],
    ["前缀不对", false, 'window.OtherLoader.load({ id: "x" });\n'],
  ];

  const placeholderCases = [
    ["占位符一致", true, "合计 {amount}", "Total {amount}"],
    ["占位符不一致", false, "合计 {amount}", "Total {count}"],
    ["缺占位符", false, "剩余 {amount} / 共 {total}", "{amount} left"],
    ["重复占位符按集合比较", true, "{x} {x}", "{x}"],
  ];

  const details = [];
  const failures = [];

  for (const [label, expected, sample] of cssCases) {
    const verdict = evaluateCssConstants(sample, ["X_CSS"]);
    if (verdict.ok === expected) {
      details.push(`CSS 样本「${label}」→ ${expected ? "通过" : "拒绝"}（符合预期）`);
      continue;
    }
    failures.push(
      `CSS 样本「${label}」判定失效：预期${expected ? "通过" : "拒绝"}、实际${verdict.ok ? "通过" : "拒绝"}${
        verdict.ok ? "" : `（判定给出的原因：${verdict.reason}）`
      }`,
    );
    details.push(`CSS 样本「${label}」× 判定与预期不符`);
  }

  for (const [label, expected, sample] of factoryCases) {
    const verdict = evaluateModuleFactory(sample);
    if (verdict.ok === expected) {
      details.push(`工厂样本「${label}」→ ${expected ? "通过" : "拒绝"}（符合预期）`);
      continue;
    }
    failures.push(
      `工厂样本「${label}」判定失效：预期${expected ? "通过" : "拒绝"}、实际${verdict.ok ? "通过" : "拒绝"}${
        verdict.ok ? "" : `（判定给出的原因：${verdict.reason}）`
      }`,
    );
    details.push(`工厂样本「${label}」× 判定与预期不符`);
  }

  for (const [label, expected, zhSample, enSample] of placeholderCases) {
    const matched = placeholderMismatch(zhSample, enSample) === null;
    if (matched === expected) {
      details.push(`占位符样本「${label}」→ ${expected ? "一致" : "检测到不一致"}（符合预期）`);
      continue;
    }
    failures.push(
      `占位符样本「${label}」判定失效：预期${expected ? "一致" : "不一致"}、实际${matched ? "一致" : "不一致"}`,
    );
    details.push(`占位符样本「${label}」× 判定与预期不符`);
  }

  return failures.length
    ? { ok: false, reason: failures.join("; "), details }
    : { ok: true, details };
}

const CHECKS = [
  ["入口 ESM 解析（node --check）", checkEntrySyntax],
  ["必需/禁止字符串", checkRequiredAndForbiddenStrings],
  ["中英 locale key/占位符对称", checkLocaleSymmetry],
  ["版本一致（package.json ⇄ QODER_CONNECT_VERSION）", checkVersionConsistency],
  ["路由常量一致（usage / account-credits）", checkRouteConstants],
  ["清单兼容性（engines.dsh / client 清单 / peer 上界）", checkManifestCompat],
  ["依赖与宿主线一致（schemastery deps ⇄ peers）", checkDependencyBaseline],
  ["CSS 常量结构（单个模板字面量 + 紧跟分号）", checkCssConstantStructure],
  ["客户端模块工厂配平（__ModuleLoader__.load）", checkModuleFactoryBalance],
  ["校验器自检（已知好/坏样本）", checkVerifierSelfTest],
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
