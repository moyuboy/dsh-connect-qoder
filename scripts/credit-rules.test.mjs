/**
 * 积分口径回归测试（node:test + node:assert/strict）。
 *
 * 直接 import 纯 ESM 的 lib/credit-rules.js —— 不依赖宿主 peer、不联网、不读文件，
 * 本机 node 即可运行：
 *
 *   node --test scripts/credit-rules.test.mjs
 *
 * 只断言稳定契约字段（total / packages / baseExpiresAtMs / planExpiresAtMs /
 * dedicatedPackages / counted），不依赖实现私有变量、行号或格式化文案。
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  creditsOf,
  creditsTotal,
  usableCreditExpiryMs,
  baseCreditExpiresAtMs,
  dedicatedCountedInTotal,
} from "../lib/credit-rules.js";

const DAY = 24 * 60 * 60 * 1000;
const VALID = Date.UTC(2027, 0, 13);
const VALID_LATER = Date.UTC(2027, 1, 1);
const SENTINEL = 253402214400000; // 9999-12-31，实测上游「没有到期」哨兵值
const MAX_EXPIRY = Date.UTC(9000, 0, 1);

const BOT = {
  id: "bot-1",
  title: { zh: "Qoder Bot 专属积分", en: "Qoder Bot Exclusive Credits" },
  remaining: 997,
  total: 1000,
  expiresAtMs: VALID_LATER,
};
const QWEN = {
  id: "qwen-1",
  title: { zh: "Qwen 专属积分", en: "Qwen Exclusive Credits" },
  remaining: 1000,
  total: 1000,
  expiresAtMs: VALID_LATER,
};

/** 只含基础+加量+专属的「截图同形」合法 usage。 */
function screenshotUsage(overrides = {}) {
  return {
    userQuota: { total: 2000, used: 0, remaining: 2000, percentage: 0 },
    addOnQuota: { total: 2600, used: 1267, remaining: 1333, percentage: 0.49 },
    expiresAt: VALID,
    refreshAt: VALID,
    dedicatedResourcePackages: [BOT, QWEN],
    ...overrides,
  };
}

test("合计口径：基础 + 加量 + 计入合计的 Qwen 专属积分（4333），Qoder Bot 不计入", () => {
  const c = creditsOf(screenshotUsage());

  assert.equal(c.total, 2000 + 1333 + 1000);
  assert.equal(c.total, 4333);
  assert.notEqual(c.total, 5330); // Bot 的 997 不在合计里

  assert.deepEqual(
    c.packages.map((p) => [p.packageName, p.remain, p.size]),
    [
      ["base", 2000, 2000],
      ["addon", 1333, 2600],
    ],
  );
  assert.equal(c.expiringSoon, 0);

  const bot = c.dedicatedPackages.find((p) => p.id === "bot-1");
  const qwen = c.dedicatedPackages.find((p) => p.id === "qwen-1");
  assert.equal(bot.counted, false);
  assert.equal(qwen.counted, true);
  assert.equal(bot.remain, 997);
  assert.equal(qwen.remain, 1000);
  assert.equal(c.dedicatedPackages.length, 2);
});

test("合计对专属积分的计入按剩余额而非总额：Qwen 剩余为 0 时不再抬高合计", () => {
  const c = creditsOf({
    userQuota: { total: 2000, used: 0 },
    dedicatedResourcePackages: [
      { id: "q", title: { zh: "Qwen 专属积分" }, remaining: 0, total: 1000 },
    ],
  });
  assert.equal(c.total, 2000);
  assert.equal(c.dedicatedPackages[0].counted, true);
  assert.equal(c.dedicatedPackages[0].remain, 0);
});

test("标题判据：中/英/大小写任一命中 qwen 即计入；缺席、非对象、Qoder Bot 不计入", () => {
  assert.equal(dedicatedCountedInTotal({ title: { zh: "Qwen 专属积分" } }), true);
  assert.equal(dedicatedCountedInTotal({ title: { en: "Qwen Exclusive Credits" } }), true);
  assert.equal(dedicatedCountedInTotal({ title: { en: "QWEN EXCLUSIVE CREDITS" } }), true);
  assert.equal(dedicatedCountedInTotal({ title: { zh: "普通文案", en: "qWeN Credits" } }), true);
  assert.equal(dedicatedCountedInTotal({ title: { zh: "Qwen", en: undefined } }), true);

  assert.equal(dedicatedCountedInTotal({}), false);
  assert.equal(dedicatedCountedInTotal({ title: {} }), false);
  assert.equal(dedicatedCountedInTotal({ title: { zh: "", en: "" } }), false);
  assert.equal(dedicatedCountedInTotal({ title: { zh: "Qoder Bot 专属积分" } }), false);
  assert.equal(dedicatedCountedInTotal({ title: { zh: "千问专属积分" } }), false);

  // 非对象 / 非字符串标题 / 顶层非对象
  assert.equal(dedicatedCountedInTotal(null), false);
  assert.equal(dedicatedCountedInTotal(undefined), false);
  assert.equal(dedicatedCountedInTotal("Qwen"), false);
  assert.equal(dedicatedCountedInTotal({ title: "Qwen" }), false);
  assert.equal(dedicatedCountedInTotal({ title: { zh: 123, en: null } }), false);
  assert.equal(dedicatedCountedInTotal({ title: { zh: 123, en: "Qwen" } }), true);

  // 只有 id/name 含 qwen、没有标题时按不计入
  assert.equal(dedicatedCountedInTotal({ id: "qwen-1", name: "qwen" }), false);
});

test("团队资源包：counted:false 且不计入合计；available 缺席/true 显示、false 隐藏", () => {
  const withOrg = (available) =>
    creditsOf({
      userQuota: { total: 2000, used: 0 },
      orgResourcePackage: {
        cap: 900,
        used: 100,
        ...(available === undefined ? {} : { available }),
      },
    });

  for (const available of [undefined, true]) {
    const c = withOrg(available);
    const org = c.packages.find((p) => p.packageName === "org");
    assert.ok(org, `available=${String(available)} 时团队包应展示`);
    assert.equal(org.counted, false);
    assert.equal(org.remain, 800);
    assert.equal(org.size, 900);
    assert.equal(c.total, 2000, "团队包不计入合计");
  }

  const hidden = withOrg(false);
  assert.equal(hidden.packages.some((p) => p.packageName === "org"), false);
  assert.equal(hidden.total, 2000);

  // cap 为 0 / 非有限数时没有可展示的包
  assert.equal(creditsOf({ orgResourcePackage: { cap: 0, used: 0 } }).packages.length, 0);
  assert.equal(creditsOf({ orgResourcePackage: { cap: NaN, used: 0 } }).packages.length, 0);
  assert.equal(creditsOf({ orgResourcePackage: { cap: Infinity, used: 0 } }).packages.length, 0);
});

test("无基础积分不产生 baseExpiresAtMs，即使 expiresAt 有效", () => {
  const addonOnly = creditsOf({
    addOnQuota: { total: 100, used: 0 },
    expiresAt: VALID,
  });
  assert.equal(Object.hasOwn(addonOnly, "baseExpiresAtMs"), false);
  assert.equal(addonOnly.baseExpiresAtMs, undefined);
  assert.equal(addonOnly.planExpiresAtMs, VALID);

  const zeroBase = creditsOf({
    userQuota: { total: 0, used: 0 },
    expiresAt: VALID,
  });
  assert.equal(Object.hasOwn(zeroBase, "baseExpiresAtMs"), false);
  assert.equal(zeroBase.packages.some((p) => p.packageName === "base"), false);
  assert.equal(zeroBase.planExpiresAtMs, VALID);

  const dedicatedOnly = creditsOf({
    dedicatedResourcePackages: [QWEN],
    expiresAt: VALID,
  });
  assert.equal(Object.hasOwn(dedicatedOnly, "baseExpiresAtMs"), false);
  assert.equal(dedicatedOnly.dedicatedPackages.length, 1);

  const withBase = creditsOf({
    userQuota: { total: 100, used: 0 },
    expiresAt: VALID,
  });
  assert.equal(withBase.baseExpiresAtMs, VALID);
  assert.equal(withBase.planExpiresAtMs, VALID);
});

test("基础积分到期：expiresAt 优先，不可用时回退 refreshAt；都不可用则省略", () => {
  const withBase = (expiresAt, refreshAt) =>
    creditsOf({
      userQuota: { total: 100, used: 0 },
      ...(expiresAt === undefined ? {} : { expiresAt }),
      ...(refreshAt === undefined ? {} : { refreshAt }),
    });

  const primary = withBase(VALID, VALID_LATER);
  assert.equal(primary.baseExpiresAtMs, VALID);

  const fallback = withBase(SENTINEL, VALID_LATER);
  assert.equal(fallback.baseExpiresAtMs, VALID_LATER);
  assert.equal(Object.hasOwn(fallback, "planExpiresAtMs"), false);

  for (const bad of [0, -1, NaN, Infinity, "1700000000000", MAX_EXPIRY, SENTINEL]) {
    const c = withBase(bad, VALID_LATER);
    assert.equal(c.baseExpiresAtMs, VALID_LATER, `expiresAt=${String(bad)} 时应回退 refreshAt`);
    assert.equal(Object.hasOwn(c, "planExpiresAtMs"), false, `expiresAt=${String(bad)} 不能成为 planExpiresAtMs`);
  }

  const none = withBase(SENTINEL, SENTINEL);
  assert.equal(Object.hasOwn(none, "baseExpiresAtMs"), false);
  assert.equal(Object.hasOwn(none, "planExpiresAtMs"), false);

  // 直接调用 helper 的防御
  assert.equal(baseCreditExpiresAtMs(null), undefined);
  assert.equal(baseCreditExpiresAtMs(undefined), undefined);
  assert.equal(baseCreditExpiresAtMs("x"), undefined);
  assert.equal(baseCreditExpiresAtMs({ expiresAt: VALID }), VALID);
  assert.equal(baseCreditExpiresAtMs({ refreshAt: VALID }), VALID);
});

test("到期过滤覆盖 base / plan / 专属 expiresAtMs：哨兵、9000 年上界、非正数、非有限值、字符串", () => {
  const invalid = [
    SENTINEL,
    MAX_EXPIRY,
    Date.UTC(9000, 0, 1) + DAY,
    0,
    -1,
    NaN,
    Infinity,
    -Infinity,
    "1700000000000",
    null,
  ];

  for (const bad of invalid) {
    assert.equal(usableCreditExpiryMs(bad), undefined, `usableCreditExpiryMs(${String(bad)}) 应为 undefined`);

    const c = creditsOf({
      userQuota: { total: 100, used: 0 },
      expiresAt: bad,
      refreshAt: bad,
      dedicatedResourcePackages: [
        { id: "q", title: { zh: "Qwen 专属积分" }, remaining: 10, total: 10, expiresAtMs: bad },
      ],
    });
    assert.equal(Object.hasOwn(c, "planExpiresAtMs"), false, `expiresAt=${String(bad)} 不应产生 planExpiresAtMs`);
    assert.equal(Object.hasOwn(c, "baseExpiresAtMs"), false, `expiresAt/refreshAt=${String(bad)} 不应产生 baseExpiresAtMs`);
    assert.equal(Object.hasOwn(c.dedicatedPackages[0], "expiresAtMs"), false, `专属 expiresAtMs=${String(bad)} 应省略`);
  }

  // 有效上界内的值被保留
  const validEdge = MAX_EXPIRY - 1;
  assert.equal(usableCreditExpiryMs(validEdge), validEdge);
  assert.equal(usableCreditExpiryMs(1), 1);
  assert.equal(usableCreditExpiryMs(VALID), VALID);

  const kept = creditsOf({
    userQuota: { total: 100, used: 0 },
    expiresAt: VALID,
    dedicatedResourcePackages: [
      { id: "q", title: { zh: "Qwen 专属积分" }, remaining: 10, total: 10, expiresAtMs: VALID_LATER },
    ],
  });
  assert.equal(kept.baseExpiresAtMs, VALID);
  assert.equal(kept.planExpiresAtMs, VALID);
  assert.equal(kept.dedicatedPackages[0].expiresAtMs, VALID_LATER);
});

test("dedicatedResourcePackages 防御：非数组 / 空数组 / 非对象元素 / 原始类型 / 缺 title / 畸形字段", () => {
  for (const bad of [null, undefined, {}, "not-array", 42, true]) {
    const c = creditsOf({ dedicatedResourcePackages: bad });
    assert.equal(Object.hasOwn(c, "dedicatedPackages"), false);
    assert.equal(c.total, 0);
    assert.deepEqual(c.packages, []);
  }

  const empty = creditsOf({ dedicatedResourcePackages: [] });
  assert.equal(Object.hasOwn(empty, "dedicatedPackages"), false);

  // 非对象元素（null / 字符串 / 数字 / 数组）跳过，只保留普通对象
  const mixed = creditsOf({
    dedicatedResourcePackages: [
      null,
      "Qwen",
      5,
      ["array"],
      { id: "a", title: { zh: "Qoder Bot 专属积分" }, remaining: 7, total: 10 },
      { id: "b", title: "not-an-object", remaining: 3, total: 10 },
      { id: "c", title: { zh: "Qwen 专属积分" }, remaining: "10", total: NaN, expiresAtMs: Infinity },
    ],
  });
  assert.equal(mixed.dedicatedPackages.length, 3);
  assert.deepEqual(
    mixed.dedicatedPackages.map((p) => [p.id, p.counted]),
    [
      ["a", false],
      ["b", false],
      ["c", true],
    ],
  );
  assert.equal(mixed.total, 0, "只有 Bot / 标题畸形 / remaining 非有限三条，都不计入合计");

  const b = mixed.dedicatedPackages.find((p) => p.id === "b");
  assert.equal(Object.hasOwn(b, "title"), false, "非对象的 title 不应透传");
  assert.equal(b.remain, 3);
  assert.equal(b.counted, false);

  const c = mixed.dedicatedPackages.find((p) => p.id === "c");
  assert.equal(Object.hasOwn(c, "remain"), false, "非有限 remaining 按缺席处理");
  assert.equal(Object.hasOwn(c, "size"), false, "非有限 total 按缺席处理");
  assert.equal(Object.hasOwn(c, "expiresAtMs"), false, "非有限 expiresAt 按缺席处理");

  // 负 remaining 归零，缺字段保留缺席
  const clamped = creditsOf({
    dedicatedResourcePackages: [{ id: "d", title: { en: "Qwen" }, remaining: -5, total: 10 }],
  });
  assert.equal(clamped.dedicatedPackages[0].remain, 0);
  assert.equal(clamped.total, 0);

  // 缺 title 的普通对象：仍逐条保留，但不计入合计
  const untitled = creditsOf({
    dedicatedResourcePackages: [{ id: "u", remaining: 100, total: 100 }],
  });
  assert.equal(untitled.dedicatedPackages.length, 1);
  assert.equal(untitled.dedicatedPackages[0].counted, false);
  assert.equal(untitled.total, 0);

  // 整块 usage 非法时不抛错
  for (const badUsage of [null, undefined, 42, "x", []]) {
    const r = creditsOf(badUsage);
    assert.equal(r.total, 0);
    assert.deepEqual(r.packages, []);
    assert.equal(r.expiringSoon, 0);
  }
});

test("空数据语义：creditsOf({}) 为 total 0 空 packages，creditsTotal({}) 为 undefined", () => {
  const empty = creditsOf({});
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.packages, []);
  assert.equal(empty.expiringSoon, 0);
  assert.equal(Object.hasOwn(empty, "baseExpiresAtMs"), false);
  assert.equal(Object.hasOwn(empty, "planExpiresAtMs"), false);
  assert.equal(Object.hasOwn(empty, "dedicatedPackages"), false);

  assert.equal(creditsTotal({}), undefined);
  assert.equal(creditsTotal(null), undefined);
  assert.equal(creditsTotal(undefined), undefined);
  assert.equal(creditsTotal("x"), undefined);
  assert.equal(creditsTotal(42), undefined);
});

test("合法数据下 creditsOf.total 与 creditsTotal 一致", () => {
  const cases = [
    ["完整截图同形（含 Bot 与 Qwen）", screenshotUsage(), 4333],
    ["仅基础", { userQuota: { total: 500, used: 120 } }, 380],
    ["仅加量", { addOnQuota: { total: 2600, used: 1267 } }, 1333],
    ["仅 Qwen 专属", { dedicatedResourcePackages: [QWEN] }, 1000],
    ["仅 Bot 专属", { dedicatedResourcePackages: [BOT] }, 0],
    ["基础为 0", { userQuota: { total: 0, used: 0 } }, 0],
    ["基础用尽", { userQuota: { total: 100, used: 100 } }, 0],
    ["含团队包（不计入）", { userQuota: { total: 2000, used: 0 }, orgResourcePackage: { cap: 900, used: 100, available: true } }, 2000],
  ];

  for (const [label, usage, expected] of cases) {
    const c = creditsOf(usage);
    const t = creditsTotal(usage);
    assert.equal(c.total, expected, `${label}: creditsOf.total`);
    if (t === undefined) {
      // 唯一允许的 undefined 是「没有任何可识别 quota」的 Bot-only 情况
      assert.equal(label, "仅 Bot 专属", `${label}: creditsTotal 不应为 undefined`);
      assert.equal(c.total, 0);
    } else {
      assert.equal(t, c.total, `${label}: creditsTotal 应与 creditsOf.total 一致`);
    }
  }
});

test("数值只接受有限数：非有限/非数字按缺席处理，不污染合计与 packages", () => {
  const badTotals = creditsOf({
    userQuota: { total: NaN, used: 0 },
    addOnQuota: { total: Infinity, used: 0 },
  });
  assert.equal(badTotals.total, 0);
  assert.deepEqual(badTotals.packages, []);

  const badUsed = creditsOf({
    userQuota: { total: 100, used: Infinity },
    addOnQuota: { total: 200, used: NaN },
  });
  assert.equal(badUsed.total, 300, "非有限的 used 按缺席（0）处理");
  assert.ok(Number.isFinite(badUsed.total));

  const overflow = creditsOf({
    userQuota: { total: Number.MAX_VALUE, used: 0 },
    addOnQuota: { total: Number.MAX_VALUE, used: 0 },
  });
  assert.ok(Number.isFinite(overflow.total), "合计不会变成 Infinity");
  for (const p of overflow.packages) {
    assert.ok(Number.isFinite(p.remain) && Number.isFinite(p.size));
  }

  // creditsTotal 对同类畸形值同样不产出非有限数
  assert.equal(creditsTotal({ userQuota: { total: NaN } }), undefined);
  assert.equal(creditsTotal({ addOnQuota: { total: Infinity } }), undefined);
  assert.equal(creditsTotal({ userQuota: { total: 100, used: Infinity } }), 100);
  assert.equal(
    creditsTotal({
      dedicatedResourcePackages: [{ title: { zh: "Qwen" }, remaining: NaN }],
    }),
    undefined,
  );
});

test("专项：Qwen 计入合计后，基础/专属到期字段互不顶替", () => {
  const usage = screenshotUsage({
    expiresAt: VALID,
    refreshAt: VALID_LATER,
    dedicatedResourcePackages: [
      { ...QWEN, expiresAtMs: VALID_LATER },
      { ...BOT, expiresAtMs: VALID_LATER },
    ],
  });
  const c = creditsOf(usage);

  assert.equal(c.baseExpiresAtMs, VALID, "base 用 expiresAt，不取专属的 VALID_LATER");
  assert.equal(c.planExpiresAtMs, VALID, "plan 用 expiresAt");
  const qwen = c.dedicatedPackages.find((p) => p.id === "qwen-1");
  const bot = c.dedicatedPackages.find((p) => p.id === "bot-1");
  assert.equal(qwen.expiresAtMs, VALID_LATER);
  assert.equal(bot.expiresAtMs, VALID_LATER);

  // 即使 expiresAt 无效，专属的到期也不会被用来填充 baseExpiresAtMs
  const noBaseExpiry = creditsOf({
    userQuota: { total: 100, used: 0 },
    expiresAt: SENTINEL,
    dedicatedResourcePackages: [{ ...QWEN, expiresAtMs: VALID }],
  });
  assert.equal(Object.hasOwn(noBaseExpiry, "baseExpiresAtMs"), false);
  assert.equal(Object.hasOwn(noBaseExpiry, "planExpiresAtMs"), false);
});

test("到期比较不依赖当前时间（稳定的纯函数输出）", () => {
  const before = Date.now();
  const c = creditsOf({
    userQuota: { total: 100, used: 0 },
    expiresAt: VALID,
    // 一个已过去的有效时间戳：是否过期由调用方判断，本模块原样保留
    refreshAt: before - DAY,
  });
  assert.equal(c.baseExpiresAtMs, VALID);
  assert.equal(creditsOf({ expiresAt: before - DAY }).planExpiresAtMs, before - DAY);
});
