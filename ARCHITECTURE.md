# 这个仓库的形态：产物 fork

本仓库是 `@dmh2002/dsh-connect-qoder@1.27.1` 的**本地维护分支**（`@local/dsh-connect-qoder`），
用于修两个上游不打算修的问题（网关内容准入脱敏、积分浮层交互），并跟随 DSH 宿主升级。

## 为什么没有 src/

上游只发布构建产物（`lib/*.js`），不发布 `src/`、`tests/`、`tsconfig.json`。
本 fork 沿用同一形态：**`lib/` 下的文件就是源文件**，改动直接落在产物上。

代价与纪律：

- `npm run build / test / typecheck` 在这里**没有意义**（它们指向不存在的源码树），别拿它们判断改动是否安全；
- 判断安全的是 `npm run check` → `scripts/verify-artifacts.mjs`（ESM 解析、必需/禁止字符串、
  中英 locale key 对称、版本一致、路由常量一致）；
- 改产物要按**文本锚点**改，不要重排无关行 —— 将来与上游 diff 时，行数越少越好合并。

## 文件到模块的映射

`lib/` 里的文件名是打包器生成的，不能按名字猜用途。实际对应关系：

| 文件 | 对应上游模块 | 职责 |
|---|---|---|
| `lib/client.js` | `src/client/*`（`index.tsx`、`ComposerCredits.tsx`、`ComposerCreditsGate.tsx`、locale 字典、CSS 模板串） | 浏览器半：设置页分区、模型徽标、输入框积分读数与浮层、locale |
| `lib/index.js` | `src/index.ts` + `src/web-status.ts` + `src/shim.ts` + `src/upstream.ts` 的宿主侧胶水 | 宿主入口：`apply()`、provider、`/plugins/dsh-connect-qoder/*` 路由、shim、账号池接线 |
| `lib/host-heartbeat-BrpIt64I.js` | `src/cosy.ts`、`src/upstream.ts`、`src/messages.ts`、`src/version.ts`、`src/account-pool-store.ts`、heartbeat 等 | 上游协议实现（cosy 编码/签名、SSE 帧解析、usage 解析、错误分类、版本常量） |
| `lib/transfer-Bb_d81e3.js` | `src/transfer.ts` | 账号导出/导入 |
| `lib/bin.js` | `src/bin.ts` | `dsh-connect-qoder` CLI（doctor / status / logout） |
| `lib/index.d.ts` | 各模块类型 | 宿主侧类型；客户端 DTO（如 `QoderWebAccountCredit`）也在这里声明 |

`lib/index.js` 第一行 import 的是 `./host-heartbeat-BrpIt64I.js` —— 哈希是打包器给的，
**如果将来用上游新包重建，这个文件名会变**，所有 import 与 `scripts/verify-artifacts.mjs`
里的路径都要跟着改。

## 三条硬约束

1. **版本号单一来源**：`package.json.version` 与 `lib/host-heartbeat-BrpIt64I.js` 的
   `QODER_CONNECT_VERSION` 必须逐字相同（`verify-artifacts.mjs` 会拦）。心跳文件把这串写进
   `.qoder-host-heartbeat.json`，它是"跑的是上游还是本地分支"的唯一机器可读答案。
2. **客户端 DTO 有类型**：`/plugins/dsh-connect-qoder/account-credits` 返回
   `{ accounts, readAtMs }`，每行形状见 `lib/index.d.ts` 的 `QoderWebAccountCredit`。
   改宿主字段时同步改这里，客户端只读声明过的字段。
3. **locale 中英对称**：`lib/client.js` 里 `const qoderLocales = { zh: {...}, en: {...} }`
   两个子对象的 key 集合必须相同，由校验脚本比对。

## 跟随上游升级

1. 从 npm 取目标版本（`@dmh2002/dsh-connect-qoder@x.y.z`）解包；
2. 与本仓库逐文件 diff：`client.js` / `index.js` / `host-heartbeat-*.js` 会各自有本地的
   块（见 CHANGELOG 里 `1.27.1-local.*` 每条的"改法"）；
3. 把上游新代码整块搬进来，再重新贴本地的三处补丁：网关脱敏（host-heartbeat：
   `scrubOutgoingText` / `scrubOutgoingMessages` 与 `buildQoderMessages` 的调用点）、
   两列浮层 + 悬停明细（client.js：`creditDetailOf` 与表格 JSX、CSS）、
   宿主 DTO（index.js：`creditPackages` 与 `{ accounts }` 信封）；
4. 跑 `npm run check`，再按 CHANGELOG 的顺序手测浮层；
5. 版本号写成 `<上游版本>-local.N`。

## 生效条件（最容易踩）

宿主在**启动时**把插件代码读进内存，所以改完 `lib/` 不会自动生效：刷新页面通常够了；
若宿主已经因为"包目录被替换"拒绝热替换（`plugin_manager` 回 `restart-required` /
`package-moved`），必须完全退出 DSH 再打开。排障第一步永远是看进程启动时间，而不是先怀疑代码。

## 0.3 依赖基线

DSH `0.3.0-alpha.1` 自带的三个包（路径前缀
`…\resources\app.asar\dsh\node_modules`，asar 内可用 `read` 直接读）：

| 包 | 宿主自带 | 我方 `peerDependencies` |
|---|---|---|
| `@deepseek-ai/schemastery` | `3.20.0-alpha.4` | `>=3.18.1-rc.1 <4.0.0 \|\| >=3.18.2 <4.0.0` |
| `@deepseek-ai/cordis` | `4.2.0-alpha.4` | `>=4.2.0-alpha.4 <5.0.0` |
| `@earendil-works/pi-ai` | `1.9.0` | `>=1.9.0 <2.0.0` |

我方随包副本（git 跟踪，跟着 npm 包一起发出去，不是从宿主抄来的）：

| 路径 | 版本 | 说明 |
|---|---|---|
| `node_modules/@deepseek-ai/schemastery` | `3.20.0-alpha.4` | 6 个文件，2026-12-12 从宿主 `app.asar` 逐字节复制（含 `lib/index.mjs`、`lib/index.cjs`、`lib/types/index.d.ts`） |
| `node_modules/@deepseek-ai/cosmokit` | `1.8.6` | schemastery 的运行时依赖（`createVolatile` / `isVolatile` / `clone` 都在）。3.20 的 `package.json` 声明 `~1.10.0-alpha.4`，但 `lib/index.mjs` 与 3.18.4 逐字节相同、只用 1.8.6 已导出的符号，暂按可用处理 |

`dependencies` 里 schemastery 钉 `3.20.0-alpha.4`（跟宿主走），对应的断言是
`scripts/verify-artifacts.mjs` 的第 7 项：**dependencies = 宿主随身版本**，且
**peers 的下界仍覆盖 3.18 这条线**，`details` 里会打印两个实际值 + 随包副本版本。

兼容性结论（2026-12 逐字节核对）：宿主 `3.20.0-alpha.4` 的 `lib/index.mjs`、`lib/index.cjs`、
`src/index.ts` 与随包 `3.18.4` 的同名文件**字节完全相同**（`lib/index.mjs` 两边都是
22988 字节、sha1 均为 `acbddf01e376…`），`package.json` 只差 `version` 与 cosmokit 范围
（`~1.8.5` → `~1.10.0-alpha.4`）。`lib/index.js` 实际用到的
`z.object / z.string / z.number / z.boolean / z.array / z.any / z.union / z.const / z.dict`
与 `.required() / .default() / .description() / .min() / .step() / .volatile()` 都在。
**做法**：既然代码相等，2026-12-12 直接把副本换成宿主那份（版本号也随宿主），
`dependencies` 同步钉 `3.20.0-alpha.4`，副本与声明不再分叉。

### 升级宿主时这三处要一起看

1. `package.json` → `dependencies.@deepseek-ai/schemastery`：精确钉成宿主随身版本；
2. `package.json` → `peerDependencies.@deepseek-ai/schemastery`：下界必须覆盖随包副本那条线，
   否则宿主按 peers 的判定会和 dependencies 打架（0.2 线就是被 `engines.dsh` 与 peers 上界
   分头拦住过一次）；
3. 随包实体副本 `node_modules/@deepseek-ai/schemastery` **和**它依赖的
   `node_modules/@deepseek-ai/cosmokit`：副本自己的 `package.json` 声明了 cosmokit 的范围
   （`3.20.0-alpha.4` 声明 `~1.10.0-alpha.4`，本仓库副本仍是 `1.8.6`）。换副本时这两个应一起换；
   只换 schemastery 之所以能用，是因为它的运行时文件与 `3.18.4` 逐字节相同。

> 已知边界：`peerDependencies.@deepseek-ai/schemastery` 仍是
> `>=3.18.1-rc.1 <4.0.0 || >=3.18.2 <4.0.0`。按 node-semver 的 prerelease 规则，这个范围
> **判定 `3.20.0-alpha.4` 不满足**（没有同号 prerelease 比较器）；但它只是文档——0.3 的门禁由
> `engines.dsh` 单独决定。`devDependencies` 已改为 `>=3.20.0-alpha.4 <4.0.0`。
> 校验脚本第 7 项因此只做"下限包含"的粗判，不做严格 semver 判定：严格判会把"与宿主同版本"判成 FAIL。
