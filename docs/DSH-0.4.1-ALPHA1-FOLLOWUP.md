# DSH 0.4.1-alpha.1 升级跟进 —— dsh-connect-qoder

> 适配版本：插件 **1.35.0**；实测宿主 **DSH 0.4.1-alpha.1**（2026-12-30，由 Inspect
> `Runtime.getVersion` 与安装包清单确认）。

## 一、版本与声明

安装包 `@deepseek-ai/dsh-desktop-runtime` 为 `0.4.1-alpha.1`，`@deepseek-ai/dsh-*`
为 `0.4.1-alpha.1`；随包运行时为 Cordis `4.3.1-alpha.1`、Schemastery
`3.21.1-alpha.1`、pi-ai `1.12.0`、Node `24.22.3`。

`engines.dsh` 与全部 12 个 `dsh-*` peer 追加 `>=0.4.1-alpha.1 <0.5.0-0`，保留既有
`>=0.4.0-rc.1 <0.5.0-0` 分支，并继续以 `<0.5.0-0` 挡住下一宿主线。`0.4.1` 是新的
`major.minor.patch` 元组：node-semver 标准语义下，旧 `0.4.0-rc.1` 分支不会为
`0.4.1-alpha.1` 放行，npm/pnpm 解析 peer 会报不匹配；宿主兼容门禁因
`includePrerelease: true` 虽能加载旧声明，仍不能替代 npm 标准范围。

共享运行时同样补齐预发布元组：

- `@deepseek-ai/cordis` peer 追加 `>=4.3.1-alpha.1 <5.0.0`；
- `@deepseek-ai/schemastery` peer 追加 `>=3.21.1-alpha.1 <4.0.0`，运行时依赖与
  直接开发依赖同步钉在 `3.21.1-alpha.1`；
- `@earendil-works/pi-ai` 既有 `>=1.0.0 <2.0.0` 已覆盖 `1.12.0`，无需扩展范围。

`package.json` 的 12 个 `dsh-*` devDependencies、`pnpm-workspace.yaml` 的 overrides
与重新解析的锁文件对齐目标栈（Cordis `4.3.1-alpha.1`、Schemastery
`3.21.1-alpha.1`、pi-ai `1.12.0`），实际安装的 `node_modules` 已核对。

## 二、指南与调用面

实机安装包包含 `v0.4.0-rc.2`（1 项）与 `v0.4.1-alpha.1`（17 项）共 18 项指南。
逐项对照摘要与实际包差异后，均不要求修改本插件运行时代码：

- **Cordis 生命周期**：`cordis-fiber-error`、`cordis-fiber-liveness`、
  `cordis-fiber-signal`、`cordis-bail-result` 涉及 `FiberError`、fiber 标识与
  signal 时机、bail 的 false 返回值。插件不读取 fiber 字段或 signal，不监听
  bail/serial 事件，也不依赖已移除错误码；只用 `ctx.effect` / `ctx.inject` /
  `ctx.get` 做注册与清理。
- **宿主内部适配**：`dsh-settings`、`dsh-client-ui-settings`、
  `dsh-client-ui-renderer`、`dsh-client-locale` 的改动集中在内部 fiber 生命周期
  判断；插件使用的表单、设置槽位与 locale 接口不变。`dsh-client-ui-primitives`
  只有新增控件，插件没有导入其变更组件。
- **LLM 适配器**：`dsh-llm` 声明与实现未变；`dsh-llm-pi-ai` 只调整内部 fiber 检查
  与登录 URL，`PiAiAdapter`、`ResolvedPiAiProviderProfile` 等插件接口不变。
- **pi-ai 1.12.0**：目录移除与容量变化只作用于内置提供商；本插件以 Qoder 自有目录
  注册自定义 provider，使用的 `createProvider`、`openAICompletionsApi` 等 API 无
  破坏性变化。现代出站体夹具从 `1.11.0` 对齐到宿主实装的 `1.12.0` 并通过。
- **文件与权限**：`new-text-file-permissions` 与 `file-creation-mode` 面向
  `ctx.fs.writeText` / `writeBytes`；插件不调用该服务，仍使用未变更的
  `dsh-atomic-write` 与显式 `0o600` / `0o700` 模式。
- **其余指南**：`inbox-admitting-projection`、`browser-binary-results`、
  `workspace-installation-directory`、`agent-preset-select`、
  `auto-review-response-review`、`cua-preset-tools`、`deepseek-credential-sources`、
  `session-modes`、`sidebar-text-preview`、`local-shell-providers`、
  `schedule-cleanup` 均不在插件调用面上。
- **路由与构建**：`dsh-host-webserver` 的 `ctx.webServer.register` 契约未变；Node
  要求仍满足（`24.22.3`），`tsdown` 构建与入口产物校验通过；插件注册的
  `settings.section` 与 `conversation.input.right` 在实机 0.4.1-alpha.1 上均为
  `active: true`。

结论：**无需修改运行时代码**；本轮改动为兼容声明、依赖/测试栈、夹具溯源与文档。

## 三、验证

- 依赖锁文件经 `pnpm install --frozen-lockfile` 复核通过，实际 `node_modules` 与
  `tests/dsh-line.spec.ts` 的版本断言一致。
- 双端 `tsc --noEmit` 通过；全量 `pnpm run check` 通过，其中隐私检查 **27 passed**，
  全量 vitest **1901 passed / 14 skipped / 0 failed**（含 1.12.0 夹具的 4 条现代
  分支用例，以及市场就绪与 README 双语护栏）。
- `tests/fixtures/host-piai-classifier.json` 由实机 asar 重提；四段分类器源码与旧
  夹具一致，仅来源版本、asar SHA-256 与日期变更，`--check` 通过。
- 插件展示名与双语 locale title 统一为纯英文 `DSH Connect Qoder`；市场投稿条目为
  `awesome-dsh-plugin-submission/moyuboy__dsh-connect-qoder.yml`，上游 PR
  `awesome-dsh-plugin/awesome-dsh-plugin#28124` 的条目校验与自动检查通过。
