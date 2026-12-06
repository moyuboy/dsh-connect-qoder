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
