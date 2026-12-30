# 市场收录条目（Awesome DSH Plugin Submission）

本目录存放 `moyuboy/dsh-connect-qoder` 提交到 [Awesome DSH Plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 的条目草稿与操作说明。正式投稿由该仓库的 `data/plugins/moyuboy__dsh-connect-qoder.yml` 一个文件组成；生成的 README 由其维护者在合并后更新，不手工编辑。

## 当前提交

- PR：[awesome-dsh-plugin/awesome-dsh-plugin#28124](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/28124)
- 标题：`Add moyuboy/dsh-connect-qoder (model)`
- 改动范围：仅新增 `data/plugins/moyuboy__dsh-connect-qoder.yml`（+7 行），不改其他条目、不手改生成 README
- 状态：已提交，等待维护者评审；按贡献指南在评审期间不重复催评、不重开 PR

## 当前条目

- 条目文件：[`moyuboy__dsh-connect-qoder.yml`](moyuboy__dsh-connect-qoder.yml)
- `url`：`https://github.com/moyuboy/dsh-connect-qoder`
- `name`：`moyuboy/dsh-connect-qoder`
- `category`：`model`
- `icon`：仓库根目录的 `icons/dsh-connect-qoder-128.png`（GitHub 托管 PNG，128×128）
- `description`：英文一句话描述为必填、中文对照一并提供；不含数字、最高级或营销词，避免随版本变化失真
- npm 包：`@moyuboy2026/dsh-connect-qoder`（由 registry 的 `repository` 字段自动关联，条目中不写 `npm:`）
- 截图：由本仓库根目录 [`screenshots.json`](../screenshots.json) 声明；当前登记待重拍的占位图

## 对用户展示的功能亮点

- **双区域接入与账号池**：国内版与国际版分别配置、分别管理；按实测可用性、积分与手排顺序选号，首字节前自动换号。
- **签到与余额提醒**：手动一键签到、可选自动每日签到、签到积分到期与低余额提醒，读取失败如实说明。
- **积分消耗与按对话统计**：按真实余额差记录总账，并依据每次调用的 token 与模型有效倍率，把扣减分摊到各场 DSH 对话；区分待结算、未计量与未归属扣减，支持今日 / 近 7 天 / 近 30 天 / 自定义日期。
- **模型与设置管理**：设置页内管理模型勾选、上下文档位、思考强度、图片输入、模型测试、活动优惠标记与诊断信息；模型目录在双区域间隔离。
- **本地数据保护**：PAT 只在本机配置与上游交换接口使用；积分账本不保存账号名、凭据或对话正文；本地状态使用原子写入与严格校验。

## 收录条件核对

- [x] `package.json` 声明可安装的 `dsh.bundle`：`dsh.bundle.patch: ./cordis.patch.yml`
- [x] `cordis.patch.yml` 登记 `id: dsh-connect-qoder` 与包名 `@moyuboy2026/dsh-connect-qoder`
- [x] 已发布到 npm，且包 `repository` 指回 `moyuboy/dsh-connect-qoder`
- [x] 仓库有真实功能与持续维护记录；截至 2026-12-30 创建于 2026-12-14，超过 1 天门槛
- [x] 插件展示名与 locale title 统一为无中文的 `DSH Connect Qoder`
- [x] GitHub 仓库已添加 `dsh-plugin` topic（同时补充 `dsh-plugin-market`、`deepseek-harness`、`qoder`、`model`）

## 与已收录条目的区别

注册表已有 `dingminhua/dsh-connect-qoder`、`eghrhegpe/dsh-connect-qoder`、`jiajie-dev/dsh-connect-qoder` 等条目。本项目是 `dingminhua/dsh-connect-qoder` 的衍生维护版，独立发布为 `@moyuboy2026/dsh-connect-qoder`，增加了双区域多账号池、自动换号、自动签到、按对话积分统计与更严格的数据持久化，并维护了当前 DSH 版本兼容性。上述差异应在 PR 描述中如实说明；描述不声称未经核验的能力。

## 投稿步骤

1. 确认本目录 `moyuboy__dsh-connect-qoder.yml` 与上游待提交内容一致。
2. 在个人 fork 创建分支，只添加 `data/plugins/moyuboy__dsh-connect-qoder.yml`（不修改其他条目，不手工修改生成 README）。
3. 可先在本地用上游脚本校验：`npm ci && node scripts/generate-readme.mjs`（或 `--check`）；CI 还会校验仓库年龄、`dsh.bundle`、条目字段与图标/下载链接。
4. 向 `awesome-dsh-plugin/awesome-dsh-plugin` 的 `main` 提交一个只新增该条目的 PR，一个 PR 不超过 3 条；保留上游 review 要求。
