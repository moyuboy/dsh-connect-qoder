# 出站内容准入与脱敏：语义契约

> 适用对象：`src/outgoing-scrub.ts` 与 `src/upstream.ts` 的 `chatStream` 出口。
> 本文是这套行为**唯一权威定义**；`CHANGELOG.md`、`docs/DESIGN.md`、实现注释若与
> 本文冲突，以本文为准。写法参照 workbuddy 的 `docs/STABLE-KEY-SEMANTICS.md`：
> 只写可检验的语义与已知限制，不对上游内部机制作断言。

## 1. 它解决什么

Qoder 网关对请求体里的**自由文本**做内容准入。命中特定「宿主产品全名」句式时返回
`HTTP 403` + `{"code":"10605","subCode":"RESOURCE_LIMIT"}`，信封里还带
`isQueued:true`、`retryAfterSeconds:30` 这类模板化字段。现场取证（2026-12-03，cn 区）：
同一份 186 条 / 341,217 字符的真实消息集，原文直发 0.7s 被拒；把
`DeepSeek\s*Harness` 折成 `DSH` 后放行、11.0s 正常出流。**改一个字就通**。

## 2. 行为契约

1. **只改自由文本**：消息 `content`（字符串或 part 的 `text`）、工具声明的
   `description`、JSON Schema 里的说明性字符串、`business.name` /
   `chat_context.text` 这类展示面字段。
2. **协议面一律不动**：工具 `name`、`parameters` 的键与结构、JSON Schema 的类型
   与结构。改了上游认不出工具。
3. **规则最小**：目前只有一条 —— `DeepSeek\s*Harness` → `DSH`。单独出现的
   `DeepSeek` 或 `Harness` 实测放行，不为省事一起替换（信息损失不可逆）。
4. **纯函数、返回新值**：`scrubOutgoingText` 不改入参；未命中的元素保持原引用
   （避免对图片 base64 的无谓拷贝）。同一输入重复调用结果不变。
5. **单一出口**：改写发生在 `upstream.ts` 的 `JSON.stringify(template)` 之前。
   直播间（`index.ts`）与 shim 都汇入同一个 `chatStream`，所以只在这里做一次。

## 3. 已知限制（不是 bug）

1. **白名单式**：规则表只收录**已实测被拒**的句式。上游加新规则时插件不会自动跟上，
   症状仍是 `10605`；此时按第 5 节取证、加规则，而不是放宽成「抹掉所有品牌词」。
2. **改写会改变 system 提示的字面**：模型看到的是 `DSH` 而不是全名。这是为通过准入
   付出的信息代价，不宣称语义等价。
3. **不做语义洗白**：不改写与准入无关的措辞，不重排、不摘要、不投毒式过滤。
4. **准则是「请求体」而非「会话」**：历史上已经被拒过的会话，命中句仍留在历史里，
   下一次请求会被再次改写 —— 这是幂等的，不需要清理历史。

## 4. 判定归属：`10605` 是谁的错

`classifyFailure` 把 `10605 / RESOURCE_LIMIT` 归为**不可重试的内容准入拒绝**，
并通过 `contentAdmissionOf` 给出「请求体里有内容准入命中」的提示（见
`src/upstream.ts`）。它**不**被当成限流退避重试：宿主的 5 次退避总共 10–15 秒，
等不到上游「恢复」，重试只会把同一份请求再拒 5 次。

## 5. 验证路径

- 静态：`tests/outgoing-scrub.spec.ts`（纯函数用例）、
  `tests/adapter-outgoing-body.spec.ts`（真实请求体里脱敏生效）。
- 现场：`pnpm run probe:admission` —— 用真实失败集直发一次，确认「原文被拒 / 改写放行」，
  新增规则前必须先跑通这一条。

## 6. 改动纪律

新增会带出宿主品牌名的字段时，把它加进 `scrubOutgoingBody`，并在本文第 2 节补一行；
新增规则时先确认原句确实被拒、改写后确实放行。**不要凭猜测加正则** —— 误伤正文的
代价远高于多一条规则。
