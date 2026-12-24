# DSH 0.4.0-alpha.1 升级跟进调研 —— dsh-connect-qoder

> 调研日期：2026-12-24
> 目标宿主：DSH Desktop **`0.4.0-alpha.1`**（实机运行时版本由 Inspect `Runtime.getVersion` 与安装清单双重确认）
> 上一实测基线：**`0.3.0-rc.4`**
> 插件：`@moyuboy2026/dsh-connect-qoder` **1.31.1 → 1.32.0**
> 结论：**不改运行时代码**；解除版本声明拒绝，开发/测试栈与夹具对齐 0.4 实机

---

## 零、结论摘要

1.31.1 能通过 0.3 线的全部测试，却被 **0.4.0-alpha.1 的安装兼容门禁**整包跳过：
`engines.dsh` 的最后一个上界是 `<0.4.0-0`，`incompatible-version` 的 `requirements` 直接回显这条旧范围。
这是声明面的拒绝，不是运行期崩溃——**先把 0.4 线按 semver 规则正确开闸**，再看真实 API 有没有破坏。

`0.4.0-alpha.1` 是新的 `0.4.0` 版本元组，且是 `alpha` 预发布。只把上界抬到 `<0.5.0-0` 不够：
node-semver 要求范围中至少有一个**同一元组、自带预发布标签**的比较符才放行预发布，
因此必须新增 `>=0.4.0-alpha.1 <0.5.0-0`。本轮把这条分支补进 `engines.dsh` 与全部 `dsh-*` peer，
并把 `cordis` / `schemastery` 的旧 peer 范围与运行时依赖一起对齐到 0.4 实机版本。

在 0.4 依赖栈上，**两套 TypeScript 检查一次通过，没有需要改的运行时代码**。真正的实测变化是：

| 层 | 结论 | 所需动作 |
|---|---|---|
| 宿主兼容门禁 | 🔴 1.31.1 的 `<0.4.0-0` 拒绝 0.4.0-alpha.1（`incompatible-version`） | 新增 `>=0.4.0-alpha.1 <0.5.0-0` 分支（已做） |
| `v0.3.0-rc.4` 升级指南（原基线 → 目标，13 项） | 🟢 没有一项落在插件的调用面上 | 无代码改动；逐条理由见 §二 |
| `v0.4.0-alpha.1` 目录（同版本预发布，11 项） | 🟡 目标预发布实际已包含其中多项（`agentCarrier` 移除、`newFilePreview` 失效、pi-ai 1.11.0）；不能当作“目标之后”忽略 | 按目标实际代码逐项核对；均不涉及插件（已做） |
| `v0.3.0-rc.3` 目录（补充，5 项） | 🟡 目标实际代码还包含 workflow/Ralph 移除等较早指南的变更 | 5 项均不涉及插件（已做） |
| 配套依赖栈 | 🟡 仍停在 cordis `4.2.1` / schemastery `3.20.1` / pi-ai `1.9.0` | 对齐实机 `4.2.2-alpha.3` / `3.20.2-alpha.3` / `1.11.0`（已做） |
| pi-ai 失败分类器夹具 | 🟡 实机新增 `schema_enforcement_failed` → `SERVER` 分支，asar 哈希/版本/日期都变了 | 用提取脚本从实机重提取（已做） |
| modern pi-ai 夹具 | 🟡 仍钉在上一宿主同款 `1.9.0` | 升到 `1.11.0` 并跑 5 条回归（已做） |
| `tests/dsh-line.spec.ts` | 🟡 仍断言旧基线 `0.3.0-rc.4` 与 `<0.4.0-0` | 更新分支/基线/反例断言（已做） |
| 实机加载与 UI 槽位 | 🟢 在 0.4.0-alpha.1 上重装后热加载成功；宿主心跳版本 `1.32.0`；Qoder 设置页与输入框槽位全部 `active: true` | 无需改动 |
| 回归 | 🟢 typecheck、build、privacy、全量测试全绿：**1732 passed / 14 skipped** | 无需改动 |

---

## 一、实测环境

`Runtime.getVersion` 与装机 `@deepseek-ai/dsh` 的 `package.json` 都报告 **`0.4.0-alpha.1`**。
宿主实际捆绑的关键版本（逐个读取自装机 `node_modules` 的包清单）：

| 包 | 0.3.0-rc.4 基线 | **0.4.0-alpha.1（本机）** |
|---|---|---|
| `@deepseek-ai/dsh` 与直接使用的 `dsh-*` | 0.3.0-rc.4 | **0.4.0-alpha.1** |
| `@deepseek-ai/cordis` | 4.2.1 | **4.2.2-alpha.3** |
| `@deepseek-ai/schemastery` | 3.20.1 | **3.20.2-alpha.3** |
| `@earendil-works/pi-ai` | 1.9.0 | **1.11.0** |
| `react` / `react-dom` | 19.3.1 | **19.3.1（不变）** |

`package.json` 的 devDependencies 与 `pnpm-workspace.yaml` 的 overrides 已逐项钉到上表 0.4 版本；
`@deepseek-ai/schemastery` 的运行时 dependency 也从 `3.20.1` 改为 `3.20.2-alpha.3`，避免插件与宿主
共用配置服务时拿着两份不同版本的 schema 实例。

---

## 二、`v0.3.0-rc.4` 升级指南（原基线到目标，逐条）

按 `dsh-doc/references/upgrading.md` 的选法：起点是插件上一轮实测基线 `0.3.0-rc.4`，
目标是 `0.4.0-alpha.1`，因此读取 `docs/upgrade-guide/v0.3.0-rc.4/` 下的 13 项。

| 指南 | 变动 | 插件是否触及 / 理由 |
|---|---|---|
| `agent-factory-start` | Agent 工厂改为 `start(ownerCtx, request)` | 不触及：插件不注册 AgentFactory，不创建/恢复 Agent |
| `agent-request-finish-event` | `agent/request-error` → `agent/request-finish`，`RequestErrorAction` 重命名 | 不触及：插件不监听 `agent/*` 事件 |
| `compaction-basic-retain-keys` | compaction 检查点保留形式变更 | 不触及：插件不配置 compaction |
| `compaction-summary-output-room` | 摘要请求需留出 `minSummaryTokens` | 不触及：同上 |
| `credentials-required-at-startup` | credentials 条目无法激活时启动中止 | 不触及：这是 profile 组合的启动规则；插件只读 PAT/vault，不提供 credentials 条目 |
| `cua-normalized-coordinates` | CUA `relative` 改名 `normalized` | 不触及：插件不使用 CUA |
| `cua-system-input-requests` | CUA 默认允许系统输入请求 | 不触及：同上 |
| `forge-worktree-split` | worktree 选项移出 forge 面板并新增 UI 包 | 不触及：插件不注册 forge 面板或 worktree UI |
| `session-directory-readers` | 移除 `api-session-controller/client/directories`，目录改从 `ISession` 读 | 不触及：插件不导入该入口，也不读 Session 工作目录 |
| `session-persistence-deletion-members` | 第三方持久化后端需实现删除成员 | 不触及：插件不实现 `SessionPersistence` |
| `ssh-connect-timeout` | 执行主机 SSH 默认 10 秒超时 | 不触及：插件不使用执行主机/SSH |
| `subagent-results` | 移除 `outputSchema` / `structured` | 不触及：插件不调用子代理 |
| `tool-registry-selector` | 自定义 preset 改用原生/PTC 根工具注册表 | 不触及：插件不挂工具注册表 |

结论：13 项都不需要改本插件的运行时代码。

### 2.1 实际类型与运行时面

在 0.4 的 `@deepseek-ai/*` 与 pi-ai 1.11.0 类型上，`pnpm run typecheck` 的 host 与 client 两套
`tsc` 一次通过；`PiAiAdapter`、`ResolvedPiAiProviderProfile` 的构造、`RetryPolicyConfig`、
`ctx.llm.registerAdapter` / `registerConfigurableProviders` / `registerModelDiscovery`、
`ctx.settings` 存储与 `ctx.webServer.register` 的签名都与现有实现相容，无需补字段或改调用。

`tests/fixtures/pi-ai-modern` 是独立的 pi-ai 1.x 安装，用于用**真实的** `createModels` + API
跑发出请求体的回归。本轮把它的 `1.9.0` 升到宿主同款 `1.11.0` 并重新 `npm install` 更新锁文件：
5 条现代直通 / 幂等 / legacy 反证测试通过，说明 1.11.0 没有让插件的提示词与工具丢失。

### 2.2 失败分类器夹具

从装机 `app.asar` 逐字重提取 `tests/fixtures/host-piai-classifier.json` 后，与旧夹具的唯一
语义差异是 `classifyPiAiError` 末尾多出一条：

```js
if (status === void 0 && /schema_enforcement_failed/i.test(message)) return "SERVER";
```

其余四段（`LEADING_HTTP_STATUS`、`isQuotaExceededError`、`transportCode`、既有分支）逐字未变。
这条新分支属于宿主对 pi-ai 传输错误的归类，不会改变本插件 shim 对外的净化文本；夹具更新后
`tests/shim.spec.ts` 的 67 条（含真正执行宿主分类器的断言）全部通过。

---

## 三、`v0.4.0-alpha.1`（同版本）与 `v0.3.0-rc.3` 目录的补充核验

`dsh-doc` 提醒：目标若是预发布构建，`upgrade-guide/v<T>/` 里的变更可能已经被目标包含，
应逐项对照目标代码。本轮实测确实如此——**不能把 `v0.4.0-alpha.1` 目录机械地当成
“目标之后才生效”**：

- 装机 `dsh-agent@0.4.0-alpha.1` 的源码已经没有 `agentCarrier`，改用 `scopeTarget(...)`；
  npm 上 `0.3.0-rc.5` 仍有它。`agent-carrier` 指南所述变化已经在目标里生效。
- 装机 `dsh-client-ui-sidebar-documentpreview` 的类型注释明确标注 `newFilePreview` 是
  legacy 字段、代码总是用只读 CodeMirror viewer；`new-file-preview-removal` 也已经生效。
- 装机 `dsh-llm-pi-ai@0.4.0-alpha.1` 的依赖是 pi-ai `^1.11.0`（实机 `1.11.0`），
  `pi-ai-1-11-model-catalog` 描述的正是这次升级。
- 目标还实际移除了 workflow / Ralph：`dsh-base` 不再引用它们，对应较早的
  `v0.3.0-rc.3/workflow-ralph-removal` 指南；该目录的 5 项因此也补查。

下面把这些当作**已进入目标的实际变更面**逐项核对，而不是跳过。0.4.0-alpha.1 目录的
11 项都不涉及本插件：

- `agent-carrier`：未导入 `agentCarrier`，也不手动分发 Agent 作用域事件。
- `auxiliary-models`：不配置标题/时间线辅助模型，也不实现翻译提供方。
- `cordis-associate-colon`：没有自定义关联子服务；`inject` 只含 `llm` / `settings`，客户端只含 `slots` / `locale`。
- `cordis-event-options`：唯一的事件监听是 `ctx.on('loader/volatile-update', cb)`，没有布尔第三参。
- `job-registry-detach`：不实现 `JobRegistry`，不使用 jobs 事件。
- `new-file-preview-removal`：不配置文档预览字段。
- `pi-ai-1-11-model-catalog`：列出的移除/降容量都是宿主内置提供商的目录；Qoder 的模型目录来自上游网关，不读这份内置目录，也不会用这些 ID 建 `modelOverrides`。
- `subagent-parent-options`：未导入 `parentAgentOptionsForDelegation`。
- `workspace-client-environments`、`workspace-environment`、`workspace-identity-by-id`：不读写 Workspace 存储域、不注册目录选择器、不创建定时任务/webhook、不做工作区重命名。

`v0.3.0-rc.3` 目录的 5 项同样都不涉及：

- `exec-host-allowed-hosts`、`exec-host-policy-rename`、`exec-host-workspaces`：插件不使用执行主机（exec-host）服务、策略、远程 SSH 或相关设置。
- `session-history-events`：插件不读取 Session 历史，也不涉及 `session/page` / `session/events`。
- `workflow-ralph-removal`：插件不调用 workflow / Ralph 工具或引擎。

---

## 四、宿主 UI 面的实机核对

`0.4.0-alpha.1` 上把候选 tarball 装入 profile 后（同一会话内无需重启即热加载）：

- 实时 Inspect `Config.listConfigs` 过滤本包，得到 `include:dsh-connect-qoder`（`status: schema`），
  证明 bundle 不再被兼容门禁跳过；
- `client Slots.listSubTree('settings.section')` 的 occupants 含
  `dsh-connect-qoder-client` → `id: dsh-connect-qoder`，`active: true`；
- `conversation.input.right` 的 `dsh-connect-qoder-composer-credits` 与
  `conversation.composer.dock` 的 `dsh-connect-qoder-stats-credits` 也均为 `active: true`；
- 读取 0.4 的 `dsh-client-ui-settings-general` 源码确认：
  `shell-store.ts` 仍有 `openSection(id)`（同时置 `activeId` 与 `open`），
  `index.ts` 仍通过 `sidebar.settings` 的 `store` 座位发布同一个实例，
  `SettingsRoot.tsx` 仍有 `data-shortcut-modal="settings"` 与带 `aria-keyshortcuts` 的
  `aria-haspopup="dialog"` 设置触发器 —— `settings-jump.ts` 的主路径与旧回退都还在；
- 插件写入的 `.qoder-host-heartbeat.json` 中 `pluginVersion=1.32.0`、`pid` 与宿主进程一致；
  安装后的快照时间戳也随后台刷新推进，说明宿主侧入口真的在运行。

未做截图级/像素级 UI 复核（桌面控制授权在本轮超时），也未发送真实模型请求（避免消耗账户积分）；
上述结论来自实时 Inspect、宿主源码与插件心跳文件。

---

## 五、回归与发布

- `pnpm run typecheck`：host 与 client 两套 `tsc` 通过；
- `pnpm run build`：产物与入口检查通过；
- `pnpm vitest run tests/dsh-line.spec.ts tests/shim.spec.ts tests/fixtures/pi-ai-modern/modern-outgoing-body.spec.ts`：
  `24 + 67 + 5` 条通过（`adapter-outgoing-body.spec.ts` 的 4 条 legacy-only 用例按设计跳过）；
- `pnpm run check`：**1732 passed / 14 skipped**（77 个测试文件通过，1 个跳过）；
- 发布：版本 `1.32.0`，tag `v1.32.0` 推送到 `moyuboy/dsh-connect-qoder` 后由 Release workflow
  通过 npm Trusted Publisher（OIDC）自动发布，不新增任何 token。

## 六、给后续升级者的提醒

1. **看到 `incompatible-version` 先查元组**：`0.4.0-alpha.1` 不能用只抬上界的范围；
   必须补 `>=0.4.0-alpha.1 <0.5.0-0` 这一支，且 `tests/dsh-line.spec.ts` 同时覆盖
   npm 标准语义与宿主 `includePrerelease` 两种读法。
2. **宿主配套依赖不要只看 `latest` 标签**：0.4.0-alpha.1 用的 cordis / schemastery 是
   `next` 通道的预发布版本，pi-ai 才是 GA；应直接读装机包清单，而不是 `npm view ... latest`。
3. **夹具是活证据**：宿主升级后 `host-piai-classifier.json` 与 `pi-ai-modern` 都需重提取/升级，
   否则测试仍在证明上一代宿主的行为。两项都在本轮更新并跑过。
