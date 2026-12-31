<h1 align="center">dsh-connect-qoder</h1>

<p align="center"><b>把 Qoder（通义灵码国内版 / 国际版）的模型接入 DeepSeek Harness，并提供账号池、每日签到、积分读数与模型管理。</b></p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="#安装">安装</a> ·
  <a href="#工作原理">工作原理</a> ·
  <a href="#配置">配置</a> ·
  <a href="#账号池">账号池</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="https://github.com/moyuboy/dsh-connect-qoder/issues">问题反馈</a>
</p>

<p align="center">
  <a href="https://github.com/moyuboy/dsh-connect-qoder/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/moyuboy/dsh-connect-qoder/ci.yml?branch=main&style=flat-square&label=tests" alt="test status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/moyuboy/dsh-connect-qoder?style=flat-square" alt="MIT license"></a>
</p>

一个独立的 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) bundle 插件。它把 Qoder 账号的模型接到 DSH 的模型选择器，同时提供模型管理与只读的用量概览。**国内版与国际版是两个并行的供应商（`qoder` / `qoder-global`），可同时使用**；插件的设置页以 tab 区分两者，方便统一管理。

> **来源与改动（本仓库是衍生版）**
>
> 上游：[dingminhua/dsh-connect-qoder](https://github.com/dingminhua/dsh-connect-qoder)（MIT，`Copyright (c) 2026 LaoDing`），作者已停止更新。本仓库自 2026-12 起由 [moyuboy](https://github.com/moyuboy) 作为**私有衍生版**维护，改动集中在两件事：
>
> 1. **适配 DeepSeek Harness 0.4.1-alpha.1**：0.4 线追加 `>=0.4.1-alpha.1 <0.5.0-0`（保留既有 `>=0.4.0-rc.1 <0.5.0-0` 分支），开发/测试栈对齐已实测的宿主（cordis `4.3.1-alpha.1`、schemastery `3.21.1-alpha.1`、pi-ai `1.12.0`），并保留 0.3.x 及更早的兼容声明。0.3 线包含移除已不存在的 `@deepseek-ai/dsh-client-ui-settings-plugins`、补齐图片预算字段（`requestImageBudgetCount` 必填、`requestImageMaxBytes` → `maxImageBytes`）、react peer 放宽到 18/19。
> 2. **npm 发布与可更新安装**：以 `@moyuboy2026/dsh-connect-qoder` 发布到 npm registry，DSH 插件管理器刷新即可发现新版本并更新；开发时仍可用 `pack:local` + `install_bundle file:` + `verify:installed` 校验本地构建。
>
> npm 包名是 `@moyuboy2026/dsh-connect-qoder`，与上游的 `@dmh2002/dsh-connect-qoder` 是不同包，不会互相覆盖。插件在 DSH 内的配置标识仍是**不带作用域**的 entry id `dsh-connect-qoder`，所以切换包名后已有配置、账号库与账户池数据继续生效。许可证与上游版权声明保持不变，见 [LICENSE](LICENSE) 末尾的修改声明。上游同步方式见文末「上游同步」。

> Qoder 官方不提供 OpenAI 兼容端点（其官方 SDK 只是 agent 启动器），因此本插件直连 Qoder 的 cosy 网关，实现了协议的最小客户端，无需在 Qoder 桌面端登录——只需一个 PAT（Personal Access Token）。

> **截图状态**：旧截图对应 1.19.2 界面，与当前版本不一致，已移除以免误导；`docs/assets` 现仅有待重拍占位图。重拍须按 [docs/PRIVACY.md](docs/PRIVACY.md) 使用假数据。

## 功能特性

- **双供应商并行接入（国内版 + 国际版）** —— 国内版注册为 `qoder` provider（`gateway.qoder.com.cn`），国际版注册为 `qoder-global` provider（`api1.qoder.sh`）。**配置了 PAT 的区域其模型会出现在 DSH 模型选择器里**：两个区域都有 PAT 时两组同时可选，不同会话可以各选一边，互不干扰。**没有 PAT 的区域不列出任何模型**（一个请求也发不出去，列出来只会点到就失败）；配置 PAT 后「刷新模型」即可让模型自动出现——provider 本身始终注册着，配置入口在「设置 → Qoder」。模型名内嵌上游积分倍率（如 `Qwen3.8-Flash · x0.00`），与 Qoder 自身模型菜单一致。

- **设置页自成一处** —— 配置界面是 DSH 设置面板左侧导航里的独立一页（**设置 → Qoder**），与「账号与余额 / 通用设置 / 模型 / 插件」并列，不再藏在插件市场的插件详情页里。页面自上而下是：标题 → 一句话总述 → 正文。
- **双 tab 切换** —— 页面顶部为「国内版 / 国际版」两个 tab，各含独立的 PAT、模型管理与用量概览；每个 tab 的目录、勾选与状态完全隔离。
- **正文按「账号 / 模型 / 能力 / 诊断」分栏** —— 每个区域 tab 之下再把正文分成四栏。账号栏是账号池与关于凭据的每一条说明；模型栏是勾选、上下文档位、思考强度与逐模型测试（草稿，点「保存」才落地）——两者的提交语义本来就不同，分开之后保存按钮就挨着它保存的东西；能力栏是显示与刷新偏好（输入框积分开关与位置、全局刷新间隔、显示活动、侧边栏入口，均点一下即生效）。**切栏不重新拉取、不丢未保存的草稿**（非活动栏仍挂载）。诊断栏是一张只读的事实表：区域、**上游域名**（与真正发请求的主机名同一处事实）、服务账号、凭据来源、积分读取时刻、目录模型数、已启用数、账号池开关，以及上游最近一次错误的**原文**——它方便问题反馈，但包含服务账号名、错误原文与积分读数，分享前请检查并打码；里面没有任何会改设置的控件。
- **可单独关闭任一版本供应商** —— 每个 tab 右侧有一个勾选框（默认都勾选）。**取消勾选即把该供应商从 DSH 模型选择器里彻底撤掉**（不是只藏起 tab）：它的路由与「设置 → 模型」页的目录条目一并摘除。PAT、用量与勾选**全部保留**，重新勾选即完整恢复。注意：若某会话此前选中的正是被关闭供应商的模型，该会话再调用会报 `NO_ADAPTER`。
- **模型管理** —— 从上游刷新完整模型目录，逐项勾选启用或禁用；模型行显示倍率（`(0.50x)`）、上下文/输出上限、思考强度档位与免费标记，行右有「图片」「可关闭思考」开关、上下文档位选择器与「测试」按钮。勾选状态写入本地配置，立即同步到模型选择器。**目录里有几个模型就排几行，列表自己不设高度上限、不出内滚动条**——这条列表的用途是「看见并勾选模型」，只露七八行、把其余的藏进第二条滚动条（面板本身已经在滚）会让「有这个模型吗」变成一个需要先发现、再去拖的动作；要看全就滚页面。**上游的 `auto` 不列出来**：它是该区的默认**路由**，网关在请求时才决定把它解析成哪个模型，所以价格与上下文都由别人临时决定，插件无法如实描述——它不是模型，不该占一行让你勾选。同样不列的还有 `Fast` / `Ultimate` / `Efficient`（只有一个抽象形容词，看不出背后是哪家的哪个模型）；但 `Sonus`（`smodel`，x8）与 `Cantus`（`cmodel`，x4）**照常列出**——它们是产品名、上游给 `is_new`，且是全目录最贵的两条（issue #37）。另有一条判据方向相反：上游只在国际版下发的那两条（`Sonus` / `Cantus`）**不会**被摆到国内版面前，因为国内版上游根本不提供它们，选了只会得到一次失败。

- **活动优惠徽标** —— 上游在模型目录里自带活动规则（`promotion`：文案、时段、时区），模型行就在名字旁画一枚小胶囊，如「错峰 4 折」。**文案原样来自上游**（中文界面取 `badge.zh`，英文界面取 `badge.en`），插件不翻译也不改写；悬停给出上游的说明、时段与时区，以及活动文档链接原文。什么时候画由**渲染时刻**决定：有上游声明的墙钟时段（支持跨零点、按上游时区算）就按时段现算，没有时段才退回上游的 `active`——所以夜里读到的目录不会把徽标冻结到第二天早上，早上启动的进程也不会因此整晚不显示；没有活动字段的模型什么都不画。同一枚徽标也出现在宿主的**模型选择器**里——选择器才是做选择的地方，与卡片共用同一套判定与文案。选择器那条路走的是**目录数据**：适配器在 `listModels()` 里给每个模型挂上 `LlmModelInfo.badge`（宿主 0.2.2 起支持，形状 `{ text, tone }`），由宿主自己画在模型名旁。这条路与「谁赢了标签槽」无关，所以同族插件各家的胶囊能同时存在；文案上限是 **16 个 grapheme**（按用户看到的字数，不是 `length`），超了**整枚不画**——不截断，因为截一半的上游文案会被读成一个完整结论。没有促销时字段是 `undefined`（不是 `null`：后者会让整个 provider 从目录里消失）。**别家 provider 的行**同样会复现该模型自带的 `badge`：`trigger` 位（当前选中）胶囊在前，菜单行在后，与宿主 fallback 的顺序一致。取证与判定规则见 [docs/PROMO_BADGE.md](docs/PROMO_BADGE.md) 与同族的 `docs/MODEL-LABEL-SPEC.md`。

- **自动刷新间隔可选（能力栏）** —— 设置页与输入框积分读数都会定时向上游重读用量。这个节奏是一个**全局**配置（`pollMinutes`，能力栏里的下拉框）：**1 / 5 / 10 / 30 / 60 分钟**五档，默认 **5 分钟**，两个区域、两个表面共用同一条节奏（它们问的是同一个路由，几乎同时到达的读会被合流成一次上游请求）。改完立即生效，不用保存，也不必重开页面。想要更及时的读数选 1 分钟，想少打上游选 30 / 60。
- **模型可用性测试** —— 每个模型行有一个「测试」按钮，直达上游确认该模型此刻能否使用：限流（429）报「被限流」、凭据无效报「凭据无效」、内容审核拒绝报「内容被审核拒绝」、额度耗尽报「额度已耗尽」，其余上游瞬时故障如实分类。探测在后台发起，**凭据不会传到页面**；结果不写入设置，也不改变你已保存的勾选。**它发的是真实请求**（会消耗少量上游额度），因此只能按单个模型手工点，没有「测试已勾选」这类批量按钮。
- **每日签到** —— Qoder 有官方每日签到活动（个人用户每天可领 100 Credits，30 天有效）。账号池提供「一键签到所有账号」：逐账号领取、已领过的按幂等处理（不重复领取、不算失败），签到后积分自动刷新。国内版与国际版都已接通（国际版需要本机 Qoder 客户端的设备风控组件，取不到时如实报错而不是假装「今天没有活动」）。
- **每天自动签到（可选，默认关）** —— 模式条上有一个「每天自动签到」开关（`regions.<region>.pool.autoCheckin`）。勾上之后，插件在后台**替你点那一次按钮**：一天一次，只作用于勾进池的账号。判据与手动按钮逐字相同 —— **先读活动状态，已领过的只标「已领」而不发领取请求**，所以重启、重试、重复的定时器都不可能领两次。它按上游自己给的窗口时刻（活动行的 `endAt`）翻页，所以翻页点就是官方那个 10:00（UTC+8），不是本地零点；失败按 30 秒 → 1 → 2 → 5 → 15 分钟逐级退避，之后每 30 分钟慢试一次直到这一窗结束。开关旁边那一行写着今天的进度（「今日：已签 N / M」「待重试 K 个」「上次尝试失败：…」），所以后台动作从来不是不可见的。**默认关闭**：领取是一次真实的奖励领取，这个决定留给用户。
- **活动（只读，可关）** —— 卡片在区域作用域内、额度读数之下是一组**活动瓦片**，逐条列出上游当前下发的活动：每日 100 Credits 签到行（带额度与「可领取 / 已领取」状态）与「1024 创造力集结」「首月订阅 Credits 翻倍」这类 banner（`VIEW_DETAILS`）。瓦片按栏宽自动排两列（`auto-fill` + 260px 下限），描述限两行、全文在悬停里，状态与「查看详情」贴底对齐；上游下发的活动条数不多时它们并排而不是各占一行，`612px` 的正文栏里三条活动约占 180px。**每个区域可以单独关掉**（设置页的「显示活动」，默认开，`regions.<region>.showCampaigns`；关掉后这一页直接从 tab 栏开始，不发那条 `/campaigns` 请求）。**标题与描述原样来自上游**（按界面语言取 `zh` / `en`，缺哪边用另一边），「查看详情」是真正的链接（上游的 `detailUrl`，缺失时退回活动落地页）；**只读**，不签到、不改账号。上游没下发就显示「当前没有活动」，读不到则显示原因（不是装作没有）。此前本插件只读签到用的那一小片活动数据，banner 行被整行跳过（用户实拍 2026-10-25），现已整份读取。
- **积分（只读）** —— 账号池逐账号从 Qoder 的 `sash/api/v2/me/usage` 读取用量（凭 `jt-` jobToken 查询，只读且不消耗积分），每行显示一个**合计**：`userQuota`（基础）+ `addOnQuota`（加量）+ **计入合计的专属积分**。团队资源包（`orgResourcePackage`）与只在 Qoder Bot 界面抵扣的专属积分**只展示、不计入合计**；读不到时（凭据被拒 / 上游未响应）如实说明原因并给出路，不留一片空白。
  - **合计与明细口径**：专属积分按标题判据计入——标题中/英任一含 `qwen`（如 Qwen 专属积分）的计入合计，其余（如 Qoder Bot 专属积分）只展示并在明细里标「不计入合计」；标题缺失时按不计入处理。悬停（与账号格 `aria-label` 同一份文本）逐条列出：合计、基础积分、加量积分、团队积分（标「不计入合计」）、基础积分到期、以及每一条专属积分（标题优先用上游双语原文，缺失用通用词；剩余或总额缺失画「—」；到期显示「有效期至 …」或「有效期未知」；计入项无后缀，其余标「不计入合计」）。排序分值（`scoreOf`）仍取这个合计。
  - **到期语义**（issue #31）：`qoderUsage.expiresAt` / `refreshAt` 是账号级**套餐周期边界**，不是任何一个积分包（credit package）单独承诺的有效期（对应 `planExpiresAtMs` / `baseExpiresAtMs`）；上游 `userQuota` 自己没有有效期字段。基础积分随套餐周期刷新：只有真的存在基础积分时才给出 `baseExpiresAtMs`（取 `expiresAt`，缺失时回落到 `refreshAt`），文案写明「基础积分随套餐周期于 {at} 刷新」；3 天内为临期提示、已过周期有单独的过期说明。上游未返回、非法值或哨兵值（`>= 9000 年`，如 9999-12-31 占位）一律显示「未知」，绝不用加量 / 团队 / 专属积分的时刻顶替。专属积分各自带自己的 `expiresAtMs`（同样按未知降级）。这些到期展示**不参与**签到批次的到期高亮（`expiringSoon` / `nearestExpiryMs`），也不进池排序。
  - **签到批次的积分到期**：上游只在签到活动里给过 `validity.days`（30 天），所以插件在领到的那一刻记下 `claimAtMs` 与数额并落盘（`$DSH_HOME/.qoder-pool.<region>.json` 的 `credits`），按 FIFO 记账、**按悲观上界显示**（取最早一批还没过期的）。上游不告诉我们「已花掉的是哪一批」，报晚了等于没有提醒，所以宁可早报几天。`claimAtMs` 缺席（旧记录 / 只见过「已领取」）时**不显示**，宁缺勿错；文案写明「最早一批签到积分约 {at} 到期」，不冒充上游的确定时刻。只有这一路进入临期高亮与排序。
- **积分消耗估算（按区域，1.31.0）** —— 账号栏底部新增「积分消耗」面板：只根据**成功读到的余额差**估算，不是账单。设置页 `/usage` 刷新、输入框逐号读数或既有池后台刷新成功时，把账号 id、数值与时间记入 `$DSH_HOME/.qoder-pool.<region>.json` 的 `creditLedger`（与 `creditSnapshot` 同文件、同锁、原子写）；**不新增定时器，不调用任何模型测试**。支持今日 / 近 7 天 / 近 30 天 / 自定义日期、按账号与整体汇总、当前余额与最近成功读数、读取失败状态与「重读余额（只读）」；余额下降记已确认消耗（估算），上升记增加，到期窗口内的下降不当作消耗，超过阈值的采样间隔记空白。每区域可配低余额阈值与 3 天临期提醒；只存不透明账号 id、数字、时间戳与枚举，**不存账号名、凭据或上游原文**。`expiringSoon` 只覆盖签到批次；历史天/周的按账号估算仍基于余额差。
- **按对话统计积分消耗（1.33.0，记账修复见 1.33.1）** —— 同一「积分消耗」面板内新增「按对话统计」区块：按 DSH 会话归集每场对话的模型调用次数、输入/输出/缓存 token 与**估算积分消耗**，支持今日 / 近 7 天 / 近 30 天 / 自定义日期，每场对话可展开查看最近 50 条调用明细（截断时明确标注）；非 DSH 会话的直连请求归入「非对话直连请求」。**口径是真实余额差分摊而非公式杜撰**：Qoder 没有单次扣费流水，官方也说明参考倍率只作相对比较，所以面板把相邻两次成功余额读数间的真实扣减（剔除到期作废），按窗口内完成请求的 token 量 × 模型有效倍率作为**相对权重**分摊到各对话与各轮；未对应请求的扣减单列「未归属扣减」，尚未等到下一次余额刷新的最新调用只显示次数/token 并标「待结算」。每个成功读数都会关闭上一窗口：零扣减窗口的免费/探针调用保留次数和 token、记 0 分；到期、长缺口或倍率未知的窗口标「未计量」，不冒充免费，也绝不留待未来扣减来分摊。周期合计始终来自完整日聚合，自定义日期组合主机返回的完整日汇总，不用截断明细重算。失败/中断请求不扣费不计入，0 倍率免费模型权重为 0；会话标题仅从宿主 `sessionTitle` 只读查询，不发送模型请求、不落对话文本。
- **回复页脚积分（1.36.0）** —— 每条 Qoder 回复的页脚显示 `Qoder · 本轮估算 X 积分`（挂在 `conversation.chat.assistant-actions`，order 36，与 WorkBuddy 的页脚互不覆盖）。同一轮工具调用链的多次模型请求合并显示；多个聊天/会话同时使用时，每个请求的引用独立写入消息 `usage.qoderCreditRef`，页脚只按自己消息所在轮次的引用查询，互不串号；共用账号的并发请求按同一余额窗口内的权重分摊，Host 对同一待结算账号的并发补读合流为一次。金额仍是真实余额差分摊、不是上游逐请求账单，所以写「估算」，并明确区分「待结算」「未计量」「部分待结算/未计量」；查询路由为 `/plugins/dsh-connect-qoder/round-credits`（只读，不调用模型）。页脚按需补读时，刚完成请求后的零差额有 5 秒宽限期，避免上游尚未落账时误记成 0；历史消息超过最近 50 条调用明细、引用不可查时不渲染，不伪造金额。
- **安全 loopback shim** —— 每区域一个随机端口 + 进程内随机 secret，真实 Qoder PAT **不交给 pi-ai**：pi-ai 只与本地 shim 对话，shim 用 cosy 会话（jobToken）做上游请求。
- **多账号池（PAT）** —— 每区域一个本地 vault `$DSH_HOME/.qoder-accounts.<region>.json`（0600），把设置 PAT、环境变量与 vault 账号三源去重合并；卡片可新增（粘贴 `pt-…`，经 `JobToken` 交换校验并取显示名，也可自填备注名）；重新添加同一 PAT 时可用新备注名覆盖旧名（当前无独立改名控件），也可显式选择某一账号服务（`regions.<region>.accountId`，留空自动按 settings → env → vault 选取）。**移出池**与**删除**是两件事：移出池 = 在池表格里取消勾选并保存（凭据留着，随时勾回）；删除 = 池表格行内的「删除」按钮，二次确认后抹掉 vault 里的 PAT 并自动退出池与区域选择（不可恢复；设置/环境变量里的 PAT 不归本插件管，不提供删除按钮）。
- **按实测排序与自动换号** —— 「一键测试所有账号」对池内每个成员发真实请求（目标模型默认自动挑本区域倍率为 0 的免费模型），结果落 `$DSH_HOME/.qoder-pool.<region>.json`；开启账号池后，聊天流在首字节前按 `rankPool`（可用性 → 有临期积分 → 用户手排顺序 → 临期先到期 → 临期金额大 → 积分高 → id）选出服务账号，失败时依次换下一个可用账号重试，失败回写 `live-request` 探测。关掉开关则插件不替你选、也不替你换，失败如实报错。**上游报额度耗尽必显示**：对话路径上一旦上游的业务码命中配额族（110 当日用量 / 113 配额 / 118 Credits 耗尽等），该区域卡片就出现一条「上游报额度耗尽」通知（最近一次时刻 + 业务码，悬停是脱敏后的上游原文）——与账号池开关无关，因为逐账号的 `out-of-credit` 明细只活在池视图里，池关着时这条通知是那次失败**唯一**可见的出口（0.7.x 的「今日额度疑似已用尽」胶囊拆掉后留下的缺口）。限流（HTTP 429 短窗）**不会**被标成耗尽——那是冷却，不是没额度。
- **账号转移（导入 / 导出）** —— 按区域把 **vault 中选中的账号**导出为传输文件（客户端提交选中的账号 id，宿主只返回匹配记录，零匹配返回空列表而不是退回整库；列表只列可导出的 vault 账号），预览后按索引导入；跨区域域名（`qoder.com.cn` / `qoder.sh`）正向匹配，不匹配的记录计入 `skipped`。**导出文件包含明文 PAT（`access_token` 字段）——它等同于账号钥匙；不要分享、上传或提交，使用后请删除。**
- **思考强度与上下文预算** —— 上游按模型声明 `thinking_config.efforts`，卡片只列出**真实存在**的档位（Qwen 系 `low/medium/xhigh`、DeepSeek/GLM 系 `low/high/max`），选定即保存、每个请求自动带上（与 Qoder 客户端同一发送字段，双写顶层与 `parameters`）；上下文档位同样只来自上游 `context_config` 声明的档位，未声明时不渲染控件、不编造选项。**上游声明的默认档就是默认档**：DSH 的模型选择器里直接落在那一档上（如 Qwen3.8-Max 的 `medium`），而不是显示成「Default」——那正是卡片那一行写着「medium（上游默认）」时，选择器本该跟随的答案。你在卡片里为某个模型选过档位，那一次选择就是该模型的默认档。
- **诚实的模型能力** —— 上游的 `is_vl` 是**平台**的图片输入声明而非模型原生能力，且它对几乎每个模型都是 `true`，所以本插件**不拿它当能力答案**，只认一张按精确 model id 键控的核对表：核对过的才预勾选，没核实的（含全新模型）一律不勾，并在开关 tooltip 里说明「为什么没勾」。表的依据是**厂商文档 + 真机实测**：2026-10-29 用「发一张画着数字 `7` 的图、问是哪个数字」逐个测了**两个区域目录并集里的全部 14 个模型**，**全部读图成功**，因此当前目录里没有纯文本模型（此前按命名推断的「code 系模型应是纯文本」被实测推翻）。「关闭思考」按上游声明提供：`thinking_config.disabled` 存在，或模型被识别为推理模型（`is_reasoning` 或声明了 efforts），且不在已知拒绝集里，就给 `off` 档。没有实测拒绝样本时，宁可多提供一个可撤回的选项；真的被上游拒绝时会在那次请求如实报错，并可按模型 id 加入拒绝集。
- **缓存命中如实上报，且真的命中** —— 上游的 `usage` 带 `prompt_tokens_details.cached_tokens`，插件把它一路透传到宿主，所以 GUI 轮次统计里的「缓存命中」是真实比例（修复前这里恒显 0%：字段在归一路径上被丢掉了，那个 0% 是不可信的读数，不是缓存没生效的证据）。**命中数是 `prompt_tokens` 的子集，不是额外增量**——所以它不会被加进总数（那会把命中的前缀算两遍）。上游没报这个字段时就不写，不会用 0 顶替「不知道」。**同一会话的 `session_id` 保持稳定**（issue #42）：Qoder 的 prompt cache 按它分桶，此前每轮换一个随机值让缓存 100% 失效；现在每轮复用 DSH 会话的稳定 id（从宿主传来的 session-affinity 头读取，老宿主自动退回旧行为），长对话的对话内容也能跨轮命中缓存，而不是只有系统提示那一段命中。
- **composer 积分读数（位置可选）** —— 会话输入区按区域显示 `QD CN` / `QD AI` 与**当前计费账号**的余额（如 `QD CN · 888`；池接管时是接管者的余额，悬停写明归属），点开是逐账号的余额表：**两列（账号 / 积分）**，每行只放一个合计（基础 + 加量 + 计入合计的专属积分）；旧版独立的「专属积分」列与数字下方的积分组成行已移除，逐笔信息完整保留在悬停（与账号格 `aria-label` 同一份文本）：合计、基础 / 加量 / 团队积分（团队标「不计入合计」）、基础积分到期（随套餐周期刷新 / 3 天内临期 / 已过期 / 未知）、专属积分逐条（上游双语标题、剩余与总额缺失画「—」、各自有效期或未知；计入项无后缀、其余标「不计入合计」）。页头的「设置」按钮直接跳到「设置 → Qoder」（先走设置外壳自己的状态句柄，一次调用就把面板开在本插件这一页；没有那个入口的老宿主才退回「点侧边栏设置 → 点导航行」，最后再退回插件市场本插件页）；受每区域「在对话框显示积分」开关控制（默认开，opt-out）。**读数可放在两个位置之一**（设置页里的二选一下拉，每区域独立，默认不变）：**输入框工具栏**（`conversation.input.right`，紧挨模型选择器左侧、与权限切换器隔开）或**输入框下方**（`conversation.composer.dock`，即 shell 渲染轮次 / tok/s / token / 缓存命中那一行的常驻栏，读数是追加在自带统计之后）。之所以可选：输入框工具栏是**共享的 list 插槽**，另一个把东西停在那里的插件可能把读数挤到看不见——此时切到「输入框下方」即可（对齐 workbuddy issue #62）。页头按钮分为**重读余额**（只读 `/usage` 与 `/account-credits`，不发送测试请求、不消耗积分）与**重测账号**（对池中已勾选的每个账号发一次真实测试请求，常驻显示目标模型、账号数及成本；自动选中的免费模型且 probe 为默认大小时直接执行并说明不扣费，付费/未知价模型或放大的 probe 会先确认）。

- **命令行诊断与现场验证** —— `dsh-connect-qoder doctor|status|logout [--json] [--region cn|global]`：`doctor` 报 PAT 来源、cosy 指纹派生、pi-ai 代际、宿主心跳存活与 vault 账号计数；`status` 报凭据来源、上游可达性、与界面同口径的剩余积分（基础 + 加量 + 计入合计的专属积分），并逐条列出基础积分到期（`base credits expire:`）与专属积分（`dedicated:`）；`logout` 清除指定区域的 vault 账号与账号池测量副本（与宿主写入共用文件锁；`--region` 缺值或非法时在任何删除前非零退出）。另有 `pnpm run probe:cosy`（不依赖宿主直连 cosy 链路验证）与 `pnpm run probe:vault`（只读 dump vault / 账号池测量，PAT 只显示掩码）。

## 工作原理

```text
DSH PiAiAdapter（每个 provider 一套）
  -> 安全 loopback shim（每区域一个随机端口 + 进程内随机 secret）
  -> QoderUpstreamClient（cosy 协议最小客户端）
  -> 国内版 https://gateway.qoder.com.cn/algo/api/v2/...
  -> 国际版 https://api1.qoder.sh/algo/api/v2/...
  -> Qoder SSE（OpenAI 形状增量）
  -> DSH 本地执行工具并回传结果
```

国内版与国际版各持一套完整的运行时栈——上游客户端、模型 catalog、回环 shim、adapter——按区域配置（网关 / openapi / 目录路径）隔离，所以**两个区域的模型可以同时可选、被不同会话使用**。

凭据是 PAT（设置页 `regions.<region>.pat` 或环境变量，见[配置](#配置)），设置项优先。每次会话按需惰性交换 **jobToken**：PAT 只在这个交换请求里使用一次，之后的对外请求全部携带 cosy bearer（自定义 Base64 载荷 + MD5 签名）与「机器指纹」会话头。**PAT 只发往 Qoder 官方端点（网关与开放平台的 jobToken 交换端点；这是它唯一离开插件进程的地方），从不进入 pi-ai；本插件不读不写 Qoder 桌面端的本地登录文件。**

模型的 cosy 编码与签名细节（自定义字母表、`n/3` 重排、`cosy&<SECRET>&<date>` 签名、RSA/AES 会话封装）见 `src/cosy.ts` 的头部注释；错误分类（内容审核 / 限流 / 额度耗尽 / 瞬时故障）与 DSH 重试语义的对应见 `src/upstream.ts`。

## 安装

> **本仓库的发布包是 npm 上的 `@moyuboy2026/dsh-connect-qoder`。** 本包与上游旧包 `@dmh2002/dsh-connect-qoder`（latest 1.27.1）不同：上游旧包不含本仓库的修复，且其 peer 范围不覆盖 DSH 0.3.0 或 0.4.0，不要安装上游旧包。当前运行基线：DSH **`0.4.1-alpha.1`**（2026-12-30 实测）；`0.3.x` 及更早线保留兼容声明（见「受支持的宿主范围」）。Node.js `>=24.22.3`（DSH 桌面端自带运行时满足）。

### 从 npm 安装（推荐）

在 DSH 的「插件」页添加插件，安装 spec 填 `@moyuboy2026/dsh-connect-qoder`（或固定版本 `@moyuboy2026/dsh-connect-qoder@1.36.0`）。也可以让插件管理器执行 `install_bundle`，target 填同一个 spec；底层走 profile 的 pnpm，从 npm registry 安装。npm 包页：<https://www.npmjs.com/package/@moyuboy2026/dsh-connect-qoder>。

### 更新

发布新版本时向 npm 发布 `@moyuboy2026/dsh-connect-qoder` 的新 semver 版本（见 [RELEASING.md](RELEASING.md)）。DSH 刷新插件页看到新版本后可点更新，由插件管理器把 profile 依赖替换成新版本；DSH 不会后台静默升级。自动更新只对 npm registry 来源生效——本地 tarball / `link:` 来源不会被 DSH 识别为可更新。`.github/workflows/release.yml` 在 `v*` tag 推送时完成校验、打包、GitHub Release 上传与 npm 发布。

> **`dsh` 命令报 `Cannot find module .../DSH NEXT.app/...`？** 那是宿主换代留下的旧 shim：宿主 app 目录名已从 `DSH NEXT.app` 变为 `DeepSeek Harness.app`，而 `~/.local/bin/dsh` 仍指向被移除的旧路径。把 shim 改指新宿主自带的 CLI 入口即可：
>
> ```bash
> exec "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" "$@"
> ```
>
> 新入口内部以 `ELECTRON_RUN_AS_NODE` 运行 `app.asar` 里的 `dsh/lib/bin.js`，profile 仍由 `--profile` 决定。

> 包名带 `@moyuboy2026/` 作用域。插件在 DSH 内的**配置标识不带作用域**——设置命名空间、`/plugins/dsh-connect-qoder/…` 路由与命令行程序名都仍是 `dsh-connect-qoder`，所以此前装过上游包或本地 tarball 的用户升级到本包后配置照旧生效，不用重填 PAT。设置页的寻址也不再依赖包名：它是 `settings.section`，键是**不带作用域**的 entry id。但**浏览器 bundle 的模块 id、模型选择器标签与「设置」按钮退回插件市场时用的包名**仍按带作用域的包名建，这几处由构建期从 `package.json` 注入，改包名不会漏下它们。

### 从源码构建 / 本地 tarball（开发）

```bash
git clone https://github.com/moyuboy/dsh-connect-qoder.git
cd dsh-connect-qoder
pnpm install
pnpm run check        # typecheck + test + build 全绿后再打包
pnpm run pack:local   # 生成 tarball；改码后重新打包，再用 file: spec 覆盖安装
```

在 DSH 的插件管理器里对 `pnpm run pack:local` 打印的 tarball 使用 `install_bundle`，`target` 填 `file:<...>.tgz`；这是开发时验证构建产物用的路径，不会进入 DSH 的自动更新。**不要用 `dsh plugin add <仓库目录>` / `link:` 安装**：目录会被装成 `link:`，而本插件的 peer 依赖（`@deepseek-ai/dsh-llm` 等）必须由 profile 解析；link 后 Node 会从仓库自己的 `node_modules` 取到另一份宿主包，激活可能直接失败。改码后请重新 `pnpm run pack:local`，再安装新的 tarball。

### 验证安装

- 在仓库目录跑 `pnpm run verify:installed`（先 `pnpm run build`），确认 profile 中的包名/版本与本仓库一致、`lib/` 逐文件 SHA-256 一致；来源可以是 npm registry 或开发用 `file:` tarball。
- 打开「设置」（侧边栏那颗齿轮，或 `Cmd/Ctrl + ,`）→ 左侧导航最下方的 **Qoder** → 应看到配置页（国内版 / 国际版两个 tab）。
- 在该 profile 目录里 `pnpm exec dsh-connect-qoder doctor` 应输出两个区域的 PAT 状态与指纹派生。
- 配置 PAT 后，「从 Qoder 刷新」应拉出该区域的真实模型清单；模型选择器出现 `Qoder` / `Qoder Global` 两个分组。

## 配置

### PAT（Personal Access Token）

在 Qoder 账户设置里创建 PAT（`pt-…` 开头）。两种提供方式，**设置页优先于环境变量**：

| 区域 | 发证入口 | 设置项 | 环境变量 |
| --- | --- | --- | --- |
| 国内版（qoder.com.cn） | 控制台 → 设置 → API 令牌 | 卡片「国内版」tab → 添加 PAT | `QODERCN_PERSONAL_ACCESS_TOKEN` |
| 国际版（qoder.sh） | 控制台 → Settings → Personal Access Tokens | 卡片「国际版」tab → 添加 PAT | `QODER_PERSONAL_ACCESS_TOKEN` |

- PAT 保存到本地插件配置（`regions.<region>.pat`）；它只作为请求体发往 Qoder 官方端点（网关与开放平台的 jobToken 交换端点），换取会话令牌。之后的上游请求只用 jobToken，PAT 不再出现。
- 未配置 PAT 的区域不列出任何模型；`doctor` 命令会指出哪个区域缺少 CLI 可见来源（环境变量/vault）的 PAT（设置页里的 PAT 对 CLI 不可见）。
- **逐步操作说明见 [`docs/PAT.md`](docs/PAT.md)**（含创建流程、验证机制、优先级与常见问题）。

### 区域启停

卡片每个 tab 右侧的勾选框控制该区域是否参与模型选择（opt-out：**显式取消勾选才停用**）。停用只摘除路由与目录条目，配置全部保留。

### 侧边栏面板（可选，默认关闭）

卡片「能力」栏里有一行「在侧边栏显示 Qoder」：勾上之后，DSH 侧边栏会多一个 Qoder 图标行，点开就是**这张卡片的整页版**（同样的账号池、模型目录、诊断栏，只是占满中央那一列），页头带一个「返回会话」。

- **默认关闭，且是一次显式的 opt-in**。这一行占的是 `sidebar.panellist` —— **所有插件共用的全局侧边栏座位**，点开还会接管中央面板，所以打开它是对你整个侧边栏的决定，不是对这张卡片的偏好。「插件」页本来就能看到同一张卡片，所以没主动勾过的人**升级后界面不会有任何变化**。
- **点一下即生效，不用保存**。关掉时如果整页正开着，中央那一列会自动回到对话（宿主会丢掉 `main` key 已不存在的那次选中）。
- 存为顶层配置项 `sidebarPanel`（**没有区域轴**：侧边栏只有一行、一个整页，与国内版/国际版无关）。所以某一区域签出、甚至两个区域都关掉时它仍可打开——面板本身就是你去添加第一个 PAT 的地方之一。
- 判据是 `=== true`：缺席、`false`、以及被手工改成字符串 `"true"` 的垃圾值，一律读作关闭。

### 多账号池与凭据来源

除设置 PAT 与环境变量外，每区域还有一个本地 vault（`$DSH_HOME/.qoder-accounts.<region>.json`，权限 0600）保存多个 PAT 账号。三源按 **settings → env → vault** 的优先级去重合并（同一个 PAT 只在最高优先级的来源里列出一次）。

- 卡片可新增（粘贴 `pt-…`，经 `JobToken` 交换校验并取回显示名，也可自填备注名）；重新添加同一 PAT 时可用新备注名覆盖旧名，当前没有独立改名控件。也可显式选择某一账号服务（`regions.<region>.accountId`，留空自动）。删除 vault 账号在池表格的行内「删除」按钮（需二次确认）；取消勾选并保存只是把它移出轮换，PAT 仍留在本地。
- 选中的凭据用于 jobToken 交换与后续 cosy 请求，从不进入 pi-ai 的请求或会话记录。设置页不显示 PAT；只有用户显式导出账号时，导出文件才包含明文 PAT。
- `logout [--region cn|global]` 会清除指定区域的 vault 账号与账号池测量副本（`$DSH_HOME/.qoder-accounts.<region>.json` 与 `.qoder-pool.<region>.json`）。
- 勾选成员、一键签到、一键测试与自动换号的规则见[账号池](#账号池)。

## 账号池

一台机器上往往有多个 Qoder 账号（多个 PAT）。**账号池**把这些账号收成一次点击：勾进池子，然后「一键签到所有账号」或「一键测试所有账号」；再打开**启用账号池**，插件就会在请求失败时自动换号接着跑。

**每个区域（国内版 / 国际版）各有独立的一池**：成员、目标模型、积分与签到状态互不影响——两边的账号本来就属于不同的供应商。**两个区域都有每日签到**：国际版的签到活动只下发给带设备风控头的请求，插件按区域读取本机 Qoder 客户端自带的设备身份组件；取不到时如实报错，不会把「拿不到设备身份」伪装成「今天没有活动」。

### 自动换号（开启账号池即生效）

- **谁来服务由排序决定**：开启后**每一次请求**都发给池内排序最靠前的可用账号，所以「当前使用」显示的是排序的结果，不一定是你手动选的那个。
- **失败时继续往下试**：某个请求在上游失败时，插件**依次**用池内其他可用账号重试，直到有一个接手、或全部不可用为止才把错误报出来。
- **哪些失败会换号**：429 限流、额度耗尽、401/403 凭据被拒、5xx 网关与网络故障——这些都是**某个账号**的状态，换一个很可能就过了。
- **哪些不会**：请求本身不合法（HTTP 400）——同一个请求体换谁都是同样的 400，重试只是让你多等几轮；**流已开始之后**也不会重放（字节已经发出去了）。
- **已知不可用的账号会被跳过**：处于限流冷却期内、或凭据已被上游拒绝的成员不参与选择。**从没测过的账号按「默认可用」参与**——刚添加的账号不该因为「还没测」就被排除。
- **手动选择从不被改写**：池子通过运行时覆盖决定「谁服务」，**不写回你保存的选择**；关掉开关，你选定的账号立刻完全生效。
- **失败会被记下来**：一次失败会写成该账号的测量（含上游报文中给出的恢复时间），下一个请求直接从可用账号开始，不必每次先撞一遍同一个限流账号。
- **换号会告诉你**：换号是插件替你做的决定，所以它会说出来——回答开头带一条引用块提示，例如 `> [dsh-connect-qoder] 「acct-demo」被限流，已改用池中另一个账号回答。`。提示说的是**失败的那个账号**（你选中的那个），不点名接管者；连换多次只写一条，说的是紧邻换号的那次失败。没换号就一个字都不写。

### 这个开关到底控制什么

**它只控制「插件要不要自己决定」，不控制「你能不能操作」。**

| | 账号池 **开启** | 账号池 **关闭** |
| --- | --- | --- |
| 谁服务 | 由排序**自动**选出（可用优先 → 积分快过期 → 积分到期最近 → 积分高 → id） | **你**在设置区的「使用哪个账号」里选定 |
| 请求失败 | **自动**换下一个可用账号重试 | 不换号，如实报错 |
| 一键签到 / 一键测试 | 可用 | **仍然可用** |
| 目标测试模型 | 可改 | **仍然可改** |

最后两行是刻意的：签到与测试是**手动动作**，作用于你勾选的成员，与「插件是否自动路由」是两件事。

**唯一的硬约束**：池里一个成员都没勾选时，批量动作一律拒绝。空的池**绝不**退化成「那就对全部账号执行」——那是唯一会花掉你没授权过的积分的解读。

### 重试预算可以调（`regions.<region>.retry`）

宿主有一个「原地重试」环：一次请求失败但值得再试时，它等一小段时间再发一次。等待阶梯由插件声明、宿主执行，默认跟随宿主（不填就是宿主的默认值，升级不会改变你现在的行为）。

Qoder 上游偶尔会回 `RESOURCE_LIMIT`（业务码 `10605`）并**自己申报**「请等 N 秒再来」。插件现在会把这个值写进给宿主的失败文案（形如 `[upstream retry-after 5s]`），你能直接看出上游只要求等多久，而不是只看到「上游报了个 4xx」。

想改预算就配这三个数字（都在区域级，两个区域各配各的）：

```yaml
regions:
  cn:
    retry:
      maxRetries: 4        # 最多重试几次（0 = 跟随宿主默认）
      initialDelayMs: 5000 # 首次退避毫秒（0 = 跟随宿主默认）
      maxDelayMs: 30000    # 退避上限毫秒（0 = 跟随宿主默认）
      queueWaitMs: 60000   # 排队时插件自己等的上限（0 = 关掉，默认 60000）
```

上面的 `5000 → 30000` 兼顾了上游两种常见形态：瞬时限流（申报 5 秒）与 `queueType:p2` 排队（约 30 秒）。**前三个 0 表示跟随宿主默认**，所以留空与不写这个配置等价；第四个 `queueWaitMs` 的 0 则是**关掉**（见下节）。

> 此前这一项只能是宿主的默认值，想调就得改 `node_modules` 里的构建产物 —— 而那会在升级时静默还原。

#### 排队时插件自己等（`queueWaitMs`，issue #29）

**重试预算管不到「上游明确要求等 30 秒」的情形。** 宿主的阶梯是递增的（5s → 10s → 20s → 30s，带抖动），前两次**一定**短于上游申报的 30 秒；实测一轮 28 次重试、纯等待 296 秒，其中 11 次是在上游说「等 30 秒」之后 5 秒内就重发的。

插件无法让宿主精确等待：`pi-ai` 那条路由没有 `providerRetryAfterMs` 通道（issue #24 已复核，`retry-after` 在该模块与底层 vendor 里都不解析）。所以在转发层自己等掉，是唯一能让「等 30 秒」真的等于 30 秒、又不必消耗宿主重试预算的办法：

- 上游回 `isQueued: true` 并申报了等待秒数，且该值 **≤ `queueWaitMs`** ⇒ 插件等满这个时长再重发一次，这次失败**不交给宿主**；
- 申报值超过上限、或重发后仍排队 ⇒ 原样交回宿主，此时它至少还有剩余预算；
- 每个请求**只等一次**，等待可中断（你点停止就立刻停）；
- 配 `queueWaitMs: 0` 关掉，行为回到「全靠宿主的阶梯」。

#### 两种「排队」要分清（issue #29）

同一个 `isQueued: true` 有两种形态，插件的措辞与账号池的处理不同：

| 上游字段 | 含义 | 插件怎么处理 |
| --- | --- | --- |
| `isQueued:true` + `serviceAvailable:true` | 服务是好的，你排在队里（`queueCount` 通常 > 0） | 记为 **排队中**，按上游申报的时长冷却，换号有意义 |
| `isQueued:true` + `serviceAvailable:false` | 上游**整体**在拒服务（实测 `queueCount: 0`，队列里一个人都没有） | 记为 **上游整体不可用**，换号提示明说「不是该账号的问题」 |

区别很重要：前者「等一会儿/换个账号」有效；后者换号、**换 PAT 都没用** —— 现场 14 个模型同时不可用。此前两种情况都被压成「排队中」，用户会以为自己的凭据坏了而去重配。

### 排序规则（开启账号池后决定谁服务）

1. **可用优先** —— 被测量判定为不可用（限流未到恢复时间、凭据被拒等）的排到最后；
2. **有临期积分的优先** —— 3 天内到期的先花，过期即作废（临期判定优先于下面第 3 条的用户手排顺序，见 `rankPool` 的注释）；
3. **用户手排的顺序优先**（`orderAccountIds`）—— 用上下移动按钮排出的顺序要真的生效，否则排了也没用；
4. **积分到期最近 → 临期金额大 → 积分高** —— 只在有**新鲜读数**时参与（卡片轮询、批量测试或保存时读到的那份，10 分钟内有效）：请求路径**不会**为了排序去打上游，否则一页对话就变成 N 个额外请求；
5. 最后按账号 id 收尾，保证顺序是**全序**、可复现。

⚠️ **套餐到期不参与排序**（issue #31）：那个日期说的是「账号还能用多久」，与「手上的分会不会作废」是两件事。把它当临期紧急度会让一个刚过试用期的号永远排在最前面 —— 而它的分一分都不会过期。

### 两个批量动作

- **一键签到所有账号** —— 逐个账号领取当日的官方签到活动。**先查状态再领取**，已领过的直接标「已签到」而**不发写入请求**（幂等，不重复领取）；任何单个账号失败只标记该行，**不中断整批**。签到会改变余额，因此批次结束后作废该区域的积分缓存，卡片不会继续显示领取前的数字。
- **一键测试所有账号** —— 对每个成员发一次真实请求，得出「这个账号此刻能不能用这个模型」。目标模型默认由「自动」挑本区域**倍率为 0 的免费模型**（多个候选取上下文窗口最大的），你也可以显式指定——但**在免费模型出现之前测试保持关闭**，避免在你不知情的情况下花掉积分。测试走的是与模型行同一套探测，因此**有真实成本**。
  
  **「测试用模型」不受「已启用模型」影响**（issue #33）：勾选管的是 DSH 的模型选择器里列哪些模型，不是「允许测哪些」。卡片上写着哪个模型、测试就测哪个——哪怕它没有被勾进「已启用模型」，哪怕「自动」档唯一的免费模型没勾。这两份目录曾经分开过（卡片读完整目录、测试路由读裁剪过的运行时目录），结果就是按钮点了没反应：卡片写着「测试用模型 qfmodel」，点下去却是空结果。现在全插件只有一份目录。
  
  真的**解不出**目标时（目录里一个免费模型都没有，或你手选的那个已下架），接口回 `409` + 原因（`no-free-model` / `target-model-stale`），卡片会直说「没有可测的目标模型」，而不是回一句像是账号坏了的「Host 未返回该账号的结果」。

两种批量动作都**不锁住界面**：按钮自己变成「签到中… / 测试中…」，每处理完一个账号，那一行立刻落位、活动日志也**逐条**写下（时间戳是各自完成的那一刻，不是整批结束的那一秒）；其余界面照常可用。只有**保存配置**与**删除账号**会挡一道——前者在写盘、后者不可逆。

设置页的排布：顶部是**两格独立的供应商卡片**（国内版 / 国际版），每格自带边框与底色、右端有自己的开关，选中的那格描品牌色边——**一格就是一个单位**，点名字切 tab、点开关启用该供应商。再往下是「在对话框显示积分」与「显示位置」两行（整行可点，主标题下一行是说明），第三行是**可选的「在侧边栏显示 Qoder」**，然后是账号池、模型管理。这三行都是**立即生效，不需要点保存**：前两行管积分读数显不显示、显示在哪里，第三行管侧边栏那一行（以及它打开的整页）在不在。

默认**关闭**「每天自动签到」：不勾选时只在点按钮时执行；签到会真实领取奖励，是否让插件每天代领由这个开关决定。

> 1.24.0 起这条改成了**可选**（issue #36）：模式条上的「每天自动签到」勾上之后，插件在后台替你点那一次按钮。理由是代价不对称 —— 漏一窗就是白丢一份（个人用户 100 Credits、30 天有效），连签还会断；而签到本身**不消耗任何积分**，且上游是幂等的（先读状态，`CLAIMED` 就不再发领取请求）。所以诚实的说法不是「插件该不该做这件事」，而是「用户可以决定一次，让它自己做」—— 开关就是那个决定，默认仍然是关。

### 上游没说「什么时候恢复」时，插件在做什么（issue #32）

有两件事长得很像，其实完全不同：

| | 意思 | 谁决定的 |
| --- | --- | --- |
| `retryAtMs` 有值 | 「上游说这个时刻之后可以再用」 | 上游的字段、报文里的重置句，或按签到快照的当日窗口**推算**（`retrySource` 区分这几种） |
| `retrySource: 'unknown-cooldown'` | 「上游没说、快照也没有；我们在**按 30 分钟**自己重试」 | 插件 |

这两个状态以前在数据里分不开：`retryAtMs` 缺席时，卡片沉默，看起来与「上游没说、系统也不打算再试」一模一样 —— 而实际上池子每 30 分钟就会拿**一次真实聊天请求**再去撞一次。现在兜底分支会写下 `retrySource: 'unknown-cooldown'`，卡片那一格说「上游未给出何时恢复 · 每 30 分钟自动重试一次」。**它只写来源，不写 `retryAtMs`** —— 那个字段继续只放上游/推算给出的时刻，把本地节奏写进去会让下一处读者以为上游承诺过某个时间点。

**30 分钟这个数刻意不动**：官方只说了「当日用量用尽后次日可继续」，没给具体时刻，编 6 小时与编 30 分钟性质相同。真正降低代价的是下面这条。

#### 签到窗口时刻会落盘，重启后不再必然走兜底

`110`（当日用量限制）的恢复时刻来自签到活动行的 `endAt`。这份快照以前只在进程内 —— 而兜底冷却恰恰只在「窗口时刻不知道」时生效，于是**每次重启都让兜底必然生效**，一个要等次日窗口的号就被每 30 分钟试探一次。

现在签到成功的窗口时刻会写进 `$DSH_HOME/.qoder-pool.<region>.json` 的 `windows` 键，重启后照常读回（进程内快照优先，磁盘其次；**已经过去的时刻不采用** —— 拿旧日期当「下次恢复时刻」会把号判到很久以后才解禁）。这条改动让兜底从「经常生效」变成「几乎不生效」，比调那个 30 分钟有用得多。

#### 自动签到为什么按「窗口」而不是按「日历日」记账（issue #36）

这一条是移植参考实现时最容易照抄错的地方。

Qoder 的每日窗口是一个**固定的绝对时刻**：当天 10:00 → 次日 09:59（UTC+8）。而「每天签到一次」要回答的是「这一窗是不是已经签过了」，所以记账单位必须是**窗口**，不是用户的本地日历日：

- 本地日历日对**非 UTC+8** 的用户根本对不上：本地零点落在窗口中间，于是「今天」的边界把一个窗口劈成两半；
- 即使在 UTC+8，本地零点也在窗口中间。照抄日历日会让 00:05 被判定成「新的一天」去领一次（幂等，报「已领」并记成完成），而 10:00 真正开窗时状态仍写着「这一天已完成」——**新窗口的那一份要等到第二天 00:05 才会被领**，晚 14 小时，而卡片上的倒计时会一直写着「现在可以签到」却没人去签。

所以窗口身份 =「(当前时刻 − 2 小时) 的 UTC 日期」（10:00 UTC+8 那一刻翻页）；并且优先用**上游说过的那一个时刻**（活动行的 `endAt`）当身份 —— 它还在未来就说明窗口没翻页。两种来源的键前缀不同（`upstream:` / `boundary:`），从一条切到另一条必然重置状态：那次重置只多一轮幂等重跑，换来的是「窗口一旦翻页就一定会重新看一眼」。

进度只活在**当前窗口**里：一个做完的窗口在下一拍之前可能还留在内存中，把它当成今天汇报，卡片就会在新窗刚开的头几分钟写着「今日：N 个全部已签」而下面每行都是「未签到」。`summaryForWindow` 就是挡这件事的。

自动签到的进度**单独落盘**（`$DSH_HOME/.qoder-auto-checkin.<region>.json`，`0600`），不进 settings：卡片对用户偏好用的是「草稿 → 保存」模式，把运行状态塞进 `regions.<region>.pool` 会让用户手点一次保存、用几分钟前的草稿把它覆盖回去。文件里只有账号 id、计数与一句失败原因 —— 没有令牌，也没有账号显示名。

## 命令行诊断

在**已装本插件的 profile 目录里**跑（推荐，无需全局安装）：

```bash
cd ~/.dsh/profiles/desktop
pnpm exec dsh-connect-qoder doctor --region cn   # CLI 可见 PAT 来源 + cosy 指纹 + pi-ai 代际 + 心跳 + vault 计数（离线）
pnpm exec dsh-connect-qoder status --region cn   # 每区域 CLI 可见凭据 + 上游模型目录可达性 + 剩余积分
pnpm exec dsh-connect-qoder logout --region cn   # 清除指定区域的 vault 账号与账号池测量副本
pnpm exec dsh-connect-qoder doctor --json        # 机器可读输出（含 patSource / deviceRisk / issues / ok）
```

`doctor` / `status` 只读取 **CLI 可见来源**（环境变量 + vault）；**设置页里的 PAT 对 CLI 不可见**。`status` 会真实交换一次 jobToken 并拉取模型目录（随后只读查询一次用量），因此需要对应区域的 CLI 可见 PAT；`doctor` 完全离线。`--region cn|global` 对 `doctor` 与 `status` 都生效。

**退出码**：`0` = 健康；`1` = 无 CLI 可见 PAT / 积分读取失败 / doctor 健康检查失败；`2` = 参数错误。`--json` 输出新增 `credentialScope`、`ok`；`doctor` 的 `issues` / `patSource` / `deviceRisk`（`required` / `component`）与 `status` 的 `creditsError` 供脚本判断。`status` 的积分读取失败会写入 `creditsError`，不会静默消失。

**真实上游 live 测试**（可选、手动）：设 `QODER_LIVE_TESTS=1` 时，用 `QODER_LIVE_DSH_HOME` 指向真实 DSH home，或直接提供 `QODER_LIVE_PAT_CN` / `QODER_LIVE_PAT_GLOBAL`；只开开关而不给凭据会**失败**，不会空跑通过。默认 `pnpm test` 不需要这些变量。

> **两条实测过的注意事项**：
> 1. **别用 `node node_modules/dsh-connect-qoder/lib/bin.js` 这种裸路径**——0.3.0 起包名带作用域，软链在 `node_modules/@moyuboy2026/dsh-connect-qoder`，写旧路径只会得到 `MODULE_NOT_FOUND`（缺的是**入口文件**，不是 peer）。
> 2. CLI 依赖宿主提供的 peer 包（`@deepseek-ai/dsh-atomic-write` / `dsh-home-paths`）。本机实测：pnpm 会随包把它们装进 profile 的依赖树，`pnpm exec` 与本地 tarball 都能跑通。但这**取决于 pnpm 版本与 `auto-install-peers` 配置**——如果在你机器上报 `Cannot find package '@deepseek-ai/dsh-atomic-write'`，那是这一层没装上；设置页与 provider **不受影响**（它们在宿主进程内，宿主自己解析这些名字）。同族 workbuddy 的 issue #47 是同一个形状，其修复方案（宿主优先、按需回落自带实现）适用于本项目，尚未移植。

## 平台支持

| 平台 | 状态 |
| --- | --- |
| macOS | ✅ 本机开发验证；当前 CI 矩阵未覆盖 macOS |
| Windows | ✅ CI 测试通过（上游请求走标准 fetch，无平台专属路径） |
| Linux | ✅ CI 测试通过 |

> 当前 CI 矩阵为 `ubuntu-latest` / `windows-latest`；macOS 没有 runner，相关平台路径（如 `ps` 启动时间探测）需本机验证。

## 受支持的宿主范围

| 宿主 | peer 范围 |
| --- | --- |
| DSH（`@deepseek-ai/*`） | `>=0.1.7-rc.1 <0.2.0-0 \|\| >=0.2.0-rc.1 <0.3.0-0 \|\| >=0.2.1-rc.1 <0.3.0-0 \|\| >=0.2.2-rc.1 <0.3.0-0 \|\| >=0.3.0-rc.1 <0.4.0-0 \|\| >=0.4.0-rc.1 <0.5.0-0 \|\| >=0.4.1-alpha.1 <0.5.0-0` |
| `@earendil-works/pi-ai` | `>=0.85.0 <0.88.0 \|\| >=1.0.0 <2.0.0` |
| Node.js | `>=24.22.3` |

> 范围由 `tests/dsh-line.spec.ts` 强制。DSH 至今只发预发布，而 node-semver 只有在范围里*某个*比较符的 `major.minor.patch` 元组完全一致、且自身带预发布标签时才会放行预发布版本：`0.3.0` 线必须显式写 `>=0.3.0-rc.1 <0.4.0-0`，`0.4.0` 线需要 `>=0.4.0-rc.1 <0.5.0-0`，`0.4.1` 线另需 `>=0.4.1-alpha.1 <0.5.0-0`；更早的 0.4.0-alpha.1 低于新分支下界，不再宣称支持。上界也必须带 `-0`（`<0.5.0` 等于不挡任何预发布）。
>
> **当前主线、CI 与实测基线：DSH 0.4.1-alpha.1（2026-12-30）。** `0.3.x` 及更早的区间只保留为 **legacy 兼容**，不再作为新功能、修复与回归的主测试面。npm / pnpm 安装按标准语义，宿主兼容门禁使用 `includePrerelease: true`；两者对预发布版本的放行规则不同，`tests/dsh-line.spec.ts` 同时钉住。
>
> **pi-ai 单独列一行**是因为它换了主版本：0.2.1-rc.1 宿主把 pi-ai 从 0.85 换到 1.x，而两代的上下文契约不同（1.x 在 Models 层归一化）。声明与检测必须一致，否则就是 1.1.0 修掉的那个静默丢工具缺陷 —— 详见 [`docs/DSH-0.2.1-RC1-FOLLOWUP.md`](docs/DSH-0.2.1-RC1-FOLLOWUP.md)。

### 当前宿主基线：0.4.1-alpha.1（2026-12-30 实测）

宿主已更新到 **`0.4.1-alpha.1`**。实机 `@deepseek-ai/dsh-*` 都是 `0.4.1-alpha.1`，配套 Cordis `4.3.1-alpha.1`、Schemastery `3.21.1-alpha.1`、pi-ai `1.12.0`。开发/测试依赖与 overrides 已对齐并重建锁文件；为 npm/pnpm 标准语义新增 `dsh-*`、Cordis、Schemastery 的预发布分支，同时保留旧 0.4 分支。**运行时代码无需迁移。** 逐项核查见 [`docs/DSH-0.4.1-ALPHA1-FOLLOWUP.md`](docs/DSH-0.4.1-ALPHA1-FOLLOWUP.md)。

| 检查项 | 结论 |
| --- | --- |
| 宿主版本与依赖栈 | Desktop `0.4.1-alpha.1`；devDependencies / overrides 中全部 `dsh-*` 钉 `0.4.1-alpha.1`，Cordis `4.3.1-alpha.1`、Schemastery `3.21.1-alpha.1`、pi-ai `1.12.0`；Node `24.22.3` |
| 升级指南 | 核对 `v0.4.0-rc.2`（1 项）与 `v0.4.1-alpha.1`（17 项）：Cordis fiber 生命周期、settings/client 内部适配、文件创建模式与权限、inbox 投影、pi-ai 目录、workspace/预设/调度等均不在插件调用面；无运行时代码迁移项 |
| 类型与构建 | 在实际安装 `0.4.1-alpha.1` 依赖栈上，双端 `tsc --noEmit`、构建与入口产物校验通过 |
| 夹具 | 从实机 `0.4.1-alpha.1` asar 重提 `host-piai-classifier.json`（分类器代码未变，仅来源版本、哈希、日期更新）；pi-ai modern 夹具对齐 `1.12.0` |
| 回归 | 全量 `pnpm run check` 通过（类型检查、构建、隐私检查、全量测试）；市场就绪、README 双语与 DSH 线路守卫通过 |

### 历史宿主基线：0.4.0-alpha.1（2026-12-24 实测）

宿主从 `0.3.0-rc.4` 升到 **`0.4.0-alpha.1`**。1.31.1 的声明上界 `<0.4.0-0` 会让宿主兼容门禁以 `incompatible-version` **整包拒绝**；本轮新增 0.4 分支、更新配套开发/测试栈并重新提取两份夹具，**未改运行时代码**。逐条核查与排除理由见 [`docs/DSH-0.4.0-ALPHA1-FOLLOWUP.md`](docs/DSH-0.4.0-ALPHA1-FOLLOWUP.md)。

| 检查项 | 结论 |
| --- | --- |
| 宿主版本与依赖栈 | Desktop `0.4.0-alpha.1`；全部 `dsh-*` 直接依赖钉 `0.4.0-alpha.1`，cordis `4.2.2-alpha.3`、schemastery `3.20.2-alpha.3`、pi-ai `1.11.0`（react/react-dom `19.3.1` 不变） |
| 宿主门禁与声明 | 旧范围拒绝 0.4；新增 `>=0.4.0-rc.1 <0.5.0-0` 后 npm 标准语义与宿主 `includePrerelease` 均放行 `0.4.0-alpha.1` / `0.4.0-rc.1` / `0.4.0`，仍挡住 `0.5.0-*` |
| `v0.3.0-rc.4` 升级指南（从原基线到目标） | 13 项逐条核对：Agent 工厂/事件、compaction、credentials 启动要求、CUA、forge/worktree、Session 目录读取、持久化后端、SSH、子代理、工具注册表均不在插件的调用面上；**无需改代码** |
| `v0.4.0-alpha.1` 目录（同版本预发布核验，11 项） | 已按目标实际代码核对：0.4.0-alpha.1 **已包含**其中多项（`agentCarrier` 移除、`newFilePreview` 失效、pi-ai 1.11.0 升级），不能当作“目标之后”；`agentCarrier`、`parentAgentOptionsForDelegation`、workspace/schedule、关联服务键与 `ctx.on` 布尔第三参均未使用；插件唯一事件监听是两参数的 `loader/volatile-update`；pi-ai 内置目录变更不涉及 Qoder 自有目录 |
| `v0.3.0-rc.3` 目录（补充核验，5 项） | 目标实际代码还包含 workflow/Ralph 移除等较早指南的变更；5 项均为执行主机、Session 历史与 workflow 面，插件均不涉及 |
| 类型与 API 面 | host/client 两套 `tsc` 在 0.4 包上通过；`PiAiAdapter`、`ResolvedPiAiProviderProfile`、`llm` 注册、settings 与 webServer 调用均未改签名 |
| 实机加载与 UI 槽位 | 0.4.0-alpha.1 上重新加载后实时 Inspect 确认：`include:dsh-connect-qoder` 已挂载；`settings.section` 的 `dsh-connect-qoder` 与 `conversation.input.right` / `conversation.composer.dock` 的 Qoder 条目均 `active: true`；宿主设置外壳仍有 `sidebar.settings` 的 `openSection` 与 `data-shortcut-modal="settings"` |
| pi-ai 1.11.0 | modern 夹具升到 `1.11.0`（直通/幂等/legacy 反证 5 例全绿）；宿主 `classifyPiAiError` 0.4 只新增 `schema_enforcement_failed` → `SERVER`，夹具已从实机 asar 重提取，`shim` 67 例全绿 |
| 回归 | `pnpm run check` 全绿：**1732 passed / 14 skipped**；CI 双平台（ubuntu / windows）与 Release 自动发布见对应 workflow |

### 历史宿主基线：0.2.2-rc.1（2026-11-05 实测）

宿主升到 `0.2.2-rc.1`（`app.asar` 内 `@deepseek-ai/dsh-*` 均为 `0.2.2-rc.1`，内置 pi-ai **`1.3.0`**、cordis `4.1.0`、schemastery `3.19.0`）。这一轮**需要适配**，与 0.2.1 线的「零改动」不同：

| 检查项 | 结论 |
| --- | --- |
| `ResolvedPiAiProviderProfile` | 新增必填 `maxRequestImages` / `imageOffloadCountQuantum`（单请求图片条数上限，宿主默认 50 / 10）。插件手工拼 profile，宿主的默认化不会跑 → 已显式补齐 |
| pi-ai 1.3.0 的 api 入参 | 改为品牌化的 `TranscriptContext`（只有 `normalizeContext()` 能产出）。只影响 legacy（0.85）回填分支，已在该分支边界加断言，并注明 1.3.0 宿主走不到这里 |
| `ctx.locale.register` | 签名加宽成 `Record<BuiltInLocaleId, …> & Record<LocaleId, …>`，实参需要 string 索引签名 → 已给 `QoderLocale` 加索引签名（双语仍合法，缺的语种按英文兜底） |
| peer 范围 | 补 `\|\| >=0.2.2-rc.1 <0.3.0-0` 一支；在此之前 npm 标准语义判 false、宿主门禁一直判 true |
| modern 直通路径 | **无回归**：真实 1.3.0 栈上提示词与工具都在（modern fixture 升到 1.3.0 后 4 条直通用例全绿） |
| 中途 system 消息 | 0.2.2 起默认改写成 user 角色的 `<system-reminder>`（除非模型声明 `supportsMidConvoSystemMessages`）；Qoder 路由目前取默认 |
| 插件用到的槽位 / 事件 | `conversation.input.*`、`conversation.composer.dock`、`settings.section`、`plugins.*.config` 契约未变；`webserver/index-inject` 的 `peer` 参数与 `WebResourceRoute` 都是新增，插件不涉及 |
| 回归 | `pnpm run typecheck`（host + client 两套）与 `pnpm test` 全绿 |

> 0.2.1-rc.4 / rc.5 那一轮的逐条核查保留在 [`docs/DSH-0.2.1-RC1-FOLLOWUP.md`](docs/DSH-0.2.1-RC1-FOLLOWUP.md)；rc.1 那一轮的实测依据、复现脚本与仍待决策项见 [`docs/DSH-0.2.2-RC1-FOLLOWUP.md`](docs/DSH-0.2.2-RC1-FOLLOWUP.md)。

### 历史宿主基线：0.2.2-rc.2（2026-11-12 实测）

宿主升到 `0.2.2-rc.2`。**这一轮不改运行时代码** —— pi-ai（`1.3.0`）、cordis（`4.1.0`）、
schemastery（`3.19.0`）都没换，`dsh-*` 的改动全是**新增**面：

| 检查项 | 结论 |
| --- | --- |
| 失败分类器 | 🔴 宿主把 `classifyPiAiError` 改成「先取报文开头的状态码」（新增常量 `LEADING_HTTP_STATUS`）→ 测试夹具**必须重提取**，已改为一条命令 `pnpm run fixture:host-classifier` |
| 分类结果 | **行为不变**：插件的净化一直把裸 401/403 改写成 `4xx` 并加 `qoder upstream <kind> (http …)` 前缀，新判据读到的是同一个结论（逐条对比见 followup 文档 §二） |
| `dsh-llm-pi-ai` | 新增可选的请求前缀摘要（`PrefixDigests`）与 `onThinkingOmitted` 观察点；插件不构造 replay、只用于 Anthropic 的 signed thinking → 未触及 |
| `HarnessError` / `AttachmentError` | `HarnessError` 搬进独立的 `@deepseek-ai/dsh-error`；插件从不使用错误基类，只 `import type { AttachmentStore }` |
| 槽位 | `dsh-client-ui-slots` 新增 `hoc` 种类、`conversation.input.model.options` 等新槽；插件用到的六个槽契约未变（`settings.launcher` 的 `openSettings` 只多了可选形参，插件也不注册它） |
| peer 范围 | **不需要新分支**：`0.2.2-rc.2` 与 `0.2.2-rc.1` 同一元组，第四支已经开闸。下一个要补的仍是 `0.2.3-rc.1` |
| 回归 | `pnpm run check` 全绿（1472 例通过 / 12 跳过） |

> 那一轮的逐包 diff 与「哪些面看起来要改其实不用」的清单见 [`docs/DSH-0.2.2-RC2-FOLLOWUP.md`](docs/DSH-0.2.2-RC2-FOLLOWUP.md)。

### 历史宿主基线：0.2.2-rc.3（2026-11-14 实测）

宿主升到 `0.2.2-rc.3`。**这一轮同样不改运行时代码** —— pi-ai（`1.3.0`）、cordis（`4.1.0`）、
schemastery（`3.19.0`）还是没换，rc.3 的内容几乎全部来自一个 commit
（DeepSeek 官网对话导出导入，一个全新的 experimental bundle）：

| 检查项 | 结论 |
| --- | --- |
| 新包 `dsh-deepseek-chat-import` | 全新的 experimental bundle，随 rc.3 首发、需用户显式安装；插件不引用 |
| `sidebar.session.action`（新 hoc 槽） | 「新建会话」行改由 `renderSlot` 包裹。插件用的是 `sidebar.panellist` / `panellist.actions`，两处逐字未变 |
| `workspace.picker`（新 Factory 槽） | `ui-workspace` 第一次用 `SlotFactoryMap`；插件既不碰 workspace 也不碰 directory picker |
| 设置页外壳 | 🟢 `settings-jump.ts` 依赖的三样逐字核对过：`sidebar.settings` 的 store 座位、`aria-haspopup="dialog"` 触发器、`data-shortcut-modal="settings"` 全部未变（`ui-settings-general` 的 bundle 只有版本串变了） |
| 失败分类器夹具 | 🟢 三段源码宿主**没动**，只有 asar 的 sha 变了 → 重提取一次元数据；顺手把 `extractedAt` 改成本地日期（UTC+8 凌晨跑会写前一天） |
| 槽位目录 | 114 → 116 条，新增的两条都不是我们的；插件用到的九个槽 kind / scope 逐条相同，`conversation.input.model.label` 仍是 `single` 且仍无 `entryKey` |
| peer 范围 | **仍然不需要新分支**（第二次实证同一元组开闸）。下一个要补的仍是 `0.2.3-rc.1` |
| 回归 | `pnpm run check` 全绿（1472 例通过 / 12 跳过） |

> 逐包 diff（329 个钉在 rc.3 的包里 17 个有实质变化、11 个被 import 的逐字节相同）与「哪些面看起来
> 要改其实不用」的清单见 [`docs/DSH-0.2.2-RC3-FOLLOWUP.md`](docs/DSH-0.2.2-RC3-FOLLOWUP.md)。

### 历史宿主基线（legacy）：0.2.2-rc.5（2026-11-19 实测）

宿主升到 `0.2.2-rc.5`（跨 rc.4、rc.5 两个版本）。**这一轮同样不改运行时代码** —— pi-ai
（`1.3.0`）、cordis（`4.1.0`）、schemastery（`3.19.0`）还是没换，两条适用升级指南都落在
**DeepSeek 模型面**（拒答码 `CONTENT_REFUSED`、模型搜索默认提供方），本插件不涉及：

| 检查项 | 结论 |
| --- | --- |
| `v0.2.2-rc.3` 升级指南（拒答码） | 🟢 `MALFORMED_RESPONSE` → `CONTENT_REFUSED`；插件只用 `dsh-llm` 的 `resolveRetryPolicy` 与类型，不读错误码表 |
| `v0.2.2-rc.4` 升级指南（搜索默认） | 🟢 搜索提供方改由 `dsh-web` 按模型路由选；插件不碰 web 搜索 |
| 插件 import 的 11 个宿主包 | 🟢 10 个逐字节相同；`dsh-llm` 只多一个错误码枚举，不影响类型与 retry policy |
| 设置页外壳 / 侧边栏 | 🟢 `client.js` 只有内嵌版本串变了，归一化后逐字节相同；`settings-jump.ts` 依赖的座位全未变 |
| 失败分类器夹具 | 🟢 三段源码宿主**没动**，`--check` 已过；只重提取刷新溯源元数据（asar sha + 版本 + 日期） |
| peer 范围 | **仍然不需要新分支**（第三次实证同一元组开闸）。下一个要补的仍是 `0.2.3-rc.1` |
| 回归 | `pnpm run check` 全绿（1510 例通过 / 12 跳过） |

> 逐包 diff（329 个钉在 rc.5 的包、约 20 个有实质变化但都不在插件面上）与逐条排除清单见
> [`docs/DSH-0.2.2-RC5-FOLLOWUP.md`](docs/DSH-0.2.2-RC5-FOLLOWUP.md)。

## 安全说明

- PAT 只写入本地插件配置（或环境变量）。它会作为请求体发往 Qoder 官方端点（网关与开放平台的 jobToken 交换端点；这是唯一一次离开插件进程，由 Qoder 官方接收），之后对外请求一律使用 cosy 会话令牌（jobToken）+ 机器指纹头。除用户显式导出外，PAT 不进入 pi-ai、页面或会话记录。
- 本地 shim 用随机端口的 loopback 服务 + 进程内 secret 鉴权，并校验 Host / Origin / Content-Type，请求体有 64MB 上限。
- 本插件只读你显式提供的 PAT；**不读取、不修改** Qoder 桌面端的本地登录/凭据文件。
- 卡片诊断栏默认脱敏（账号名只显示首字符，令牌、邮箱与本机主目录路径隐藏），并提供「复制脱敏诊断」按钮；`doctor` / `status` 会显示路径、设备标识或余额，分享前仍请检查。不要把未脱敏的原始诊断直接贴到 issue。
- **账号转移导出文件含明文 PAT**（`access_token`），等同于账号钥匙；请只保存在可信位置，不要分享或提交，使用后删除。

## 市场收录与展示

本插件声明了可安装的 `dsh.bundle` manifest（`dsh.bundle.patch: ./cordis.patch.yml`），因此可以用 `dsh plugin add` 安装。社区市场通常从 [Awesome DSH Plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 注册表同步条目；仓库内面向 `moyuboy/dsh-connect-qoder` 的提交条目位于 [`awesome-dsh-plugin-submission/moyuboy__dsh-connect-qoder.yml`](awesome-dsh-plugin-submission/moyuboy__dsh-connect-qoder.yml)。

**收录目录规范**（依据 [contributing.md](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)）：

- 每个插件一个 YAML：`data/plugins/<owner>__<repo>.yml`，字段为 `url`（与仓库地址完全一致）、`name`（`owner/repo`）、`category`（有效值之一，本项目为 `model`）、`description.en`（必填，以句号结尾）/ `description.zh`（可选）；描述中含 `: ` 必须加引号。
- 仓库需声明 `dsh.bundle` manifest、被 `dsh-plugin` topic 标记、创建满 1 天且处于活跃维护；描述必须属实、不带营销词——它会被逐条对照代码核对。
- 注册表的两个 README 由脚本生成，不得手工编辑；修改 YAML 后在其仓库执行 `npm ci` + `node scripts/generate-readme.mjs` 重新生成。
- 一个 PR 最多收录 3 条；只改自己的条目。

市场卡片中的截图与 GitHub README 徽章是两套机制：

- **市场截图**按当前约定由**插件自己仓库根目录的 `screenshots.json`** 声明（本项目声明了 [screenshots.json](screenshots.json)；旧截图已过期，目前只登记一张待重拍占位图）；注册表的 `data/screenshots.json` 是旧约定下的回退，**不再添加新键**。
- **GitHub 徽章**由本 README 顶部的 Shields 图片链接生成；**市场图标/占位图**由具体市场的展示规则决定，不是 npm 字段，也不是 README 徽章。

## 已知限制

- 依赖 Qoder 的 cosy 网关与 `sash` 接口（**非官方开放 API**），上游变动后插件可能需要随之调整。协议行为参照 [Zhengyuuuui/qoder2api](https://github.com/Zhengyuuuui/qoder2api)，本项目独立实现，不复制其源码。
- **每日签到**是 Qoder 面向**个人用户**的运营活动（企业版账号不参与），规则与额度以官方为准；国际版的签到活动要求请求带本机 Qoder 客户端的设备身份，因此**未安装 Qoder 客户端的机器上国际版签到不可用**（插件如实报错，不静默降级）。
- 图片输入按**已核实**的清单给出：清单外的模型一律不预勾选，因此某些其实可用的模型可能需要你手动勾一次。**图片开关是白名单**——保存过一次选择后，未勾的模型就是关着的；把勾全部取消再保存，它们会保持关闭，不会被默认值重新打开。「可关闭思考」按上游声明给出（见「诚实的模型能力」），实测被拒绝的模型可按 model id 撤回。
- 模型可用性测试与批量测试**都会发出真实请求**，会消耗少量上游额度；没有「测试已勾选」这类批量按钮，批量动作只作用于你显式勾选进池的账号。
- **独立 CLI 依赖宿主提供的 peer 包**（`@deepseek-ai/dsh-atomic-write` / `dsh-home-paths`）。本机实测：pnpm 会随包把它们装进 profile 的依赖树，`pnpm exec dsh-connect-qoder …` 与本地 tarball 都跑得通；但这取决于 pnpm 版本与 `auto-install-peers` 配置，若报 `Cannot find package '@deepseek-ai/dsh-atomic-write'` 就是这一层没装上。provider 注册、设置页与对话**都不受影响**（它们在宿主进程内，宿主负责解析这些名字）。同族 workbuddy 的修复方案（宿主优先、按需回落自带实现）适用于本项目，尚未移植。

## 隐私与截图

**仓库与分发包里不出现任何真实账号数据。** 这一条是硬约束，规则与操作细则见 [docs/PRIVACY.md](docs/PRIVACY.md)：

- README 与 `docs/` 里的截图**一律用假数据拍**：账号名是 `acct-demo`，邮箱是 `account-a@example.com`，余额是整数。**遮挡用不透明白块或直接换成假值，模糊 / 马赛克 / 半透明色块都不算脱敏**——它们保留了字符宽度与亮暗分布。
- 代码、注释、CHANGELOG 里记录「用户实拍」现象时，同样只保留现象、换掉身份。
- `tests/privacy.spec.ts` 会扫描仓库里不该出现的邮箱、上游昵称、凭据指纹、本机绝对路径与凭据本体，CI 单独跑一步。**它读不了图片内容**，所以新增或替换 `docs/assets/` 下的图仍必须自己打开看一眼实际像素。

> 这条规则是吃过教训写下的：早期版本的截图里用过真实数据，后来统一换成了假值。「已经泄露了怎么办」写在 [docs/PRIVACY.md](docs/PRIVACY.md)。

## 免责声明

- 本项目**仅供个人学习和研究使用**，仅驱动使用者自己的 Qoder 账号在本机调用，请勿用于商业用途或超出个人合理使用的场景。
- 使用者需遵守 Qoder / 通义灵码的服务条款；因使用本项目产生的任何后果（包括但不限于账号被限制、额度被清空、服务中断），由使用者自行承担。
- 本项目作者不对任何因使用或滥用本项目产生的直接或间接损失负责。
- 本项目与阿里巴巴、通义灵码、Qoder、DeepSeek 均无关联，未获其授权或认可；文中出现的名称仅用于描述兼容关系，其商标权利归各自所有。

## 致谢

本项目建立在他人已公开的工作之上，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)：

- [**Zhengyuuuui/qoder2api**](https://github.com/Zhengyuuuui/qoder2api)：cosy 协议 wire behavior 的参照实现（编码、签名、会话、指纹、jobToken、SSE 形状、错误分类）。本项目按其行为**独立实现**为 TypeScript，不复制其源码；该仓库未附独立 LICENSE，其 README 声明源自 `wangtufly/QCCG`（GPL-3.0）。
- [**L0NE-6/Qoder-Daily**](https://github.com/L0NE-6/Qoder-Daily)（MIT）：每日签到的协议参照（`campaigns` / `claim` 形状、幂等判定、国际版设备风控思路）。本项目按其文档与本机实测行为独立实现，不复制其源码。
- [**dingminhua/dsh-connect-workbuddy**](https://github.com/dingminhua/dsh-connect-workbuddy)（MIT）：插件工程结构、卡片交互模型、loopback shim 模式与 npm 发布工程的基准。
- [**dingminhua/dsh-connect-trae**](https://github.com/dingminhua/dsh-connect-trae)（MIT）：经 workbuddy 转引的卡片外观与发布工程基准。
- [**franksong2702/dsh-codex-connect**](https://github.com/franksong2702/dsh-codex-connect)（Apache-2.0）：经 workbuddy 转引的 DSH 插件结构与 pi-ai provider 注册参照。
- Qoder 官方 SDK 的类型定义：仅用于 usage/头的形状核对，不随本项目分发。

## License

MIT © LaoDing —— 详见 [LICENSE](LICENSE)。

## 上游同步

本仓库是衍生版，`upstream` remote 指向上游，改动只落在自己的 `main` 上：

```bash
git remote -v                 # origin = moyuboy/dsh-connect-qoder，upstream = dingminhua/dsh-connect-qoder
git fetch upstream            # 上游已停更，这一步通常没有新提交
git log --oneline main..upstream/main   # 看上游有没有比本仓库新的提交
git cherry-pick <sha>         # 有选择地摘取，不要整支 merge
pnpm run check                # 摘完必须全绿
```

上游与本仓库的分叉点是 1.27.1（本仓库的 `main` 从 1.28.0 起是适配 0.3.0 的本地线）。**不要对上游整支 rebase 或 merge**：两边对 `package.json` 的 scope、`engines.dsh` 区间与 `src/client` 的依赖集合都已不同，整支合并只会产生无意义的冲突。
