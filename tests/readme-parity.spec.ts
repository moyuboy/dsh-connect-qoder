/**
 * 双语 README 的**同步**守卫。
 *
 * ## 为什么要有这个文件
 *
 * 中文 README 与英文 README 是两份**手写**的文档，没有任何机制保证它们同步。
 * issue #29 的修复就是活生生的例子：中文 README 补了两节新内容
 * （`queueWaitMs` 的作用、两种「排队」的区别），**英文 README 一字未提** ——
 * 于是英文用户读到的仍是「配了 `maxDelayMs: 30000` 就万事大吉」，而那正是
 * issue 第四节指出的错误结论。
 *
 * 这一类缺口不会让任何构建或测试失败：文档不是产物的一部分，只有真去读它的人
 * 才会撞上。所以它需要一条**钉住**双语同步的用例。
 *
 * 参考：dingminhua/dsh-connect-workbuddy（MIT，Copyright (c) 2026 LaoDing）
 *   —— 它的 `tests/dsh-line.spec.ts` 里有同款的「两份 README 都要有某句话」
 *   断言（`keeps the supported-range table in both READMEs`）。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const repoRoot = new URL('../', import.meta.url)

const read = (name: string): string => readFileSync(fileURLToPath(new URL(name, repoRoot)), 'utf8')

const zh = read('README.md')
const en = read('README.en.md')

describe('双语 README 同步', () => {
  it('排队等待的三个配置键在两份 README 里都出现', () => {
    // 这三个键是「用户要改重试行为」时唯一要碰的东西。缺一个，那份语言的读者
    // 就配不出来 —— 而 issue #29 的现场正是「配了 30000 以为万事大吉」。
    for (const key of ['maxRetries', 'initialDelayMs', 'maxDelayMs', 'queueWaitMs']) {
      expect(zh, `中文 README 缺 ${key}`).toContain(key)
      expect(en, `英文 README 缺 ${key}`).toContain(key)
    }
  })

  it('两种「排队」的判据（serviceAvailable）在两份 README 里都说清', () => {
    // issue #29 第四节的核心：`isQueued: true` 有两种形态，用户对它们的行动
    // 指导完全不同。不写出来的读者会去换 PAT —— 而换 PAT 没用。
    for (const doc of [zh, en]) {
      expect(doc).toContain('serviceAvailable')
      // 两个形态都要写出来，光提字段名不够。
      expect(doc).toMatch(/serviceAvailable\s*[:：|]\s*true/)
      expect(doc).toMatch(/serviceAvailable\s*[:：|]\s*false/)
    }
  })

  it('「queueWaitMs 是 0 时关掉」在两份 README 里都写明', () => {
    // 0 的含义与另外三个键**不同**（那几个是「跟随宿主默认」，这个是「关掉」）。
    // 混为一谈会让用户以为配 0 是「用宿主默认」，于是关不掉这个功能。
    expect(zh).toMatch(/queueWaitMs[\s\S]{0,80}?0\s*=\s*关掉|0 = 关掉/)
    expect(en).toMatch(/queueWaitMs[\s\S]{0,120}?0\s*=\s*off|0 = turn/)
  })

  it('两份 README 的「重试预算」一节都在，且都提到 issue #29', () => {
    // issue 编号是读者报新问题时的引用锚点 —— 它把「这个现象已经被处理过」
    // 这件事写在了文档里。
    expect(zh).toContain('issue #29')
    expect(en).toContain('issue #29')
  })
})

// ==========================================================================
// issue #31 / #32：两组语义拆分，两份 README 都要说清
//
// 这两条的共同点是「名字骗人」：
//   · `expiresAt` 叫得像积分包到期，其实是账号套餐 / 14 天试用；
//   · `retryAtMs` 缺席看起来像「什么都不做」，其实在按 30 分钟重试。
// 名字不改，下一个人还会再踩一次，而代价是重新做一遍取证 —— 所以文档要写。
// ==========================================================================
describe('issue #31 / #32：两份 README 都要解释这两处语义', () => {
  it('套餐到期与积分到期被说成两件事（两份）', () => {
    for (const [name, doc] of [['zh', zh], ['en', en]] as const) {
      expect(doc, `${name} 缺 planExpires / 套餐解释`).toMatch(/planExpiresAtMs|套餐/iu)
      expect(doc, `${name} 缺 issue #31 锚点`).toContain('issue #31')
      // 必须点明「不是积分包到期」这件事 —— 只提字段名不够，误导就在名字里。
      expect(doc, `${name} 没说明它不属于积分`).toMatch(/积分包|credit package|credit-package/iu)
    }
  })

  it('兜底重试节奏与「上游说了时刻」被分开（两份）', () => {
    for (const [name, doc] of [['zh', zh], ['en', en]] as const) {
      expect(doc, `${name} 缺 unknown-cooldown`).toContain('unknown-cooldown')
      expect(doc, `${name} 缺 issue #32 锚点`).toContain('issue #32')
      // 节奏本身要说出来（30 分钟），否则读者不知道系统还在动。
      expect(doc, `${name} 没说 30 分钟节奏`).toMatch(/30\s*分钟|30\s*min/iu)
    }
  })

  it('窗口时刻落盘这件事两份都写了（否则「重启就没了」这个坑会重现）', () => {
    for (const [name, doc] of [['zh', zh], ['en', en]] as const) {
      expect(doc, `${name} 缺 windows 键`).toContain('windows')
      // 落盘的目标文件要写出来，读者才能自己去核对。
      expect(doc, `${name} 缺落盘文件名`).toContain('.qoder-pool.')
    }
  })

  it('自动签到的契约在两份 README 里都写清（issue #36）', () => {
    // 这一条最要紧的是「默认关」与「幂等」两个事实：前者决定升级不会让任何人的
    // 账号开始被自动领取，后者决定它不会领两次。任何一边缺一句，那份语言的读者
    // 就会对这两件事各有一种猜测。
    for (const [name, doc] of [['zh', zh], ['en', en]] as const) {
      expect(doc, `${name} 缺 autoCheckin 配置键`).toContain('autoCheckin')
      expect(doc, `${name} 缺签到进度落盘文件名`).toContain('.qoder-auto-checkin.')
      // 「先读状态再领」是幂等的全部依据。
      expect(doc, `${name} 没写幂等的前提`).toMatch(/claimStatus|先读活动状态|reads the campaign status/iu)
      // 「按窗口记账而不是日历日」是这次移植唯一的硬改动，读者要能从文档里核到。
      expect(doc, `${name} 没写窗口边界`).toMatch(/10:00/iu)
    }
  })
})

// ==========================================================================
// 2026-12-22 评审后的文档事实守卫
//
// 这些事实改源码/测试都不会变红：README 的“推荐安装”还指向不发布到 npm 的
// 上游旧包、受支持宿主表少了 0.3.0 分支、PAT 安全说明与代码相反、截图停在
// 1.19.2。把关键结论钉住，避免下次版本升级又把它们改回去。
// ==========================================================================
describe('README 与当前发布事实一致', () => {
  it('安装主路径是 npm registry 的 @moyuboy2026/dsh-connect-qoder，并保留开发用本地 tarball 校验路径', () => {
    for (const [name, doc] of [['zh', zh], ['en', en]] as const) {
      expect(doc, `${name} 缺 npm 安装的包名`).toContain('@moyuboy2026/dsh-connect-qoder')
      expect(doc, `${name} 缺 npm 包页`).toContain('https://www.npmjs.com/package/@moyuboy2026/dsh-connect-qoder')
      expect(doc, `${name} 缺刷新更新说明`).toMatch(/刷新.*(更新|升级)|refresh.*(update|upgrade)/iu)
      expect(doc, `${name} 缺开发用本地 tarball 路径`).toContain('pack:local')
      expect(doc, `${name} 缺 verify:installed`).toContain('verify:installed')
      expect(doc, `${name} 仍称不发布到 npm`).not.toMatch(/不发布到 npm|private fork and is not published to npm/)
    }
  })

  it('受支持宿主表含 0.3.0 / 0.4.0 / 0.4.1 线，并注明当前基线 0.4.1-alpha.1 与 legacy 旧线', () => {
    for (const [name, doc] of [['zh', zh], ['en', en]] as const) {
      expect(doc, `${name} 缺 0.3.0 分支`).toContain('>=0.3.0-rc.1 <0.4.0-0')
      expect(doc, `${name} 缺 0.4.0 分支`).toContain('>=0.4.0-rc.1 <0.5.0-0')
      expect(doc, `${name} 缺 0.4.1 分支`).toContain('>=0.4.1-alpha.1 <0.5.0-0')
      expect(doc, `${name} 缺当前基线`).toContain('0.4.1-alpha.1')
      expect(doc, `${name} 缺 legacy 说明`).toMatch(/legacy/i)
    }
  })

  it('正文栏目是四栏：账号 / 模型 / 能力 / 诊断', () => {
    expect(zh).toContain('账号 / 模型 / 能力 / 诊断')
    expect(en).toContain('Accounts / Models / Capabilities / Diagnostics')
    expect(zh).not.toContain('账号 / 模型 / 诊断')
    expect(en).not.toContain('Accounts / Models / Diagnostics')
  })

  it('PAT 安全说明与真实流向一致：只发往 Qoder jobToken 交换端点', () => {
    for (const [name, doc] of [['zh', zh], ['en', en]] as const) {
      expect(doc, `${name} 仍写 PAT 不进任何网络请求`).not.toMatch(/从不进入任何网络请求|never enters any network request|never leaves the process except/)
      expect(doc, `${name} 缺 jobToken 交换说明`).toMatch(/jobToken 交换端点|jobToken exchange endpoint/)
    }
  })

  it('导出文件含明文 PAT 的警告在双语 README 都在', () => {
    expect(zh).toContain('导出文件包含明文 PAT')
    expect(en).toContain('exported file contains plaintext PATs')
  })

  it('旧截图已移除并标明待重拍，README 不再引用过期截图', () => {
    for (const [name, doc] of [['zh', zh], ['en', en]] as const) {
      expect(doc, `${name} 仍引用旧截图`).not.toContain('docs/assets/dsh-connect-qoder-')
      expect(doc, `${name} 缺待重拍说明`).toMatch(/截图状态|Screenshot status/)
    }
  })

  it('CLI 诊断说明列出 CLI 可见来源、退出码与 live 测试凭据', () => {
    for (const [name, doc] of [['zh', zh], ['en', en]] as const) {
      expect(doc, `${name} 缺 CLI 可见来源说明`).toMatch(/CLI 可见来源|CLI-visible sources/)
      expect(doc, `${name} 缺退出码说明`).toMatch(/退出码|Exit codes/)
      expect(doc, `${name} 缺 creditsError`).toContain('creditsError')
      expect(doc, `${name} 缺 live 测试凭据变量`).toContain('QODER_LIVE_DSH_HOME')
    }
  })
})
