# DSH 0.4.0-rc.1 升级跟进 —— dsh-connect-qoder

> 适配版本：插件 **1.34.0**；实测宿主 **DSH 0.4.0-rc.1**（2026-12-27，由 Inspect
> `Runtime.getVersion` 与安装包清单确认）。

## 一、版本与声明

安装包 `@deepseek-ai/dsh-desktop-runtime` 为 `0.4.0-rc.1`，`@deepseek-ai/dsh-*`
为 `0.4.0-rc.1`；随包运行时为 cordis `4.3.0`、schemastery `3.21.0`、pi-ai
`1.11.0`、Node `24.22.3`。

`engines.dsh` 与全部 `dsh-*` peer 共用同一条范围。0.4 分支的下界改为已实测的
`>=0.4.0-rc.1 <0.5.0-0`：它接受同元组的后续 rc 与 GA，拒绝低于 rc.1 的 alpha，
上界继续拦住 0.5.0 预发布。0.3.x 及更早的声明沿用既有兼容线，不是本轮测试基线。

`package.json` 的直接 `dsh-*` 开发依赖、`pnpm-workspace.yaml` 的 overrides 与锁文件
全部对齐 rc.1；运行时依赖 `@deepseek-ai/schemastery` 同步升到 `3.21.0`。本次
实际安装后的 `node_modules` 已核对为目标版本，避免只在清单里升级、测试仍跑旧包。

## 二、指南与调用面

实机升级指南目录只有 **`v0.4.0-alpha.3`** 与 **`v0.4.0-alpha.2`** 之后的新变更，
没有单独的 rc.1 指南。逐项按摘要与源码调用面核查：

- `v0.4.0-alpha.3`（1 项）：LLM 类型映射条目迁到 `@deepseek-ai/dsh-llm/types`。
  插件只有对 `@deepseek-ai/dsh-llm` 的导入，没有 `declare module`，不声明消息来源、
  内容块、结束原因或模态映射 → 不适用。
- `v0.4.0-alpha.2`（15 项）：Agent 创建改走 `ctx.agents`、timer 服务改名
  `std:timer`、LLM 类型映射之外的 Forge / workspace / 输入触发 / 客户端命令 /
  滚动标记 / PTC / 子代理等变更。插件没有 `agentLoop.create`、`inject: ['timer']`、
  `ctx.timer`、Forge、workspace 文件、输入触发或相关客户端命令调用；计时使用全局
  `setTimeout` / `window.setInterval`，不受服务键迁移影响 → 不适用。
- 0.4.0 线早先已适配的 `agentCarrier`、pi-ai 1.11.0 等变更仍由现有兼容测试覆盖。

结论：**无需修改运行时代码**，本轮改动是兼容声明、开发/测试依赖、夹具溯源与文档。

## 三、验证

- 实际 `node_modules` 中 12 个直接 `dsh-*` 包为 `0.4.0-rc.1`，cordis `4.3.0`、
  schemastery `3.21.0`、pi-ai `1.11.0`；锁文件与 overrides 一致，可用 frozen 安装复核。
- 双端 `tsc --noEmit` 通过；全量 vitest **1760 passed / 18 skipped / 0 failed**，
  覆盖 DSH 范围守卫、隐私、README 双语一致、宿主接线与客户端面板。
- 从实机 asar 重提 `tests/fixtures/host-piai-classifier.json`，分类器四段源码与旧
  夹具一致，仅 `dshVersion` / `asarSha256` / `extractedAt` 更新。
- 运行中 rc.1 上通过 Inspect 确认 Qoder 客户端槽位仍为 `active: true`；发布的新
  tarball 在构建、逐文件校验后装入桌面 profile，安装版本与宿主心跳另行记录。
