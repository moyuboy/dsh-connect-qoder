/**
 * 文案层的语义测试 —— 用**真实的** locale 表，而不是 pool-render 里那个保留 key 的
 * 假翻译器。
 *
 * 为什么要有这个文件（用户实拍：「已签到 · 00:39:22 后刷新」，并指出 39 分钟后是
 * **可以签到**，所以不该显示「已签到」）：`tests/pool-render.spec.tsx` 的 `t` 返回
 * 的是 key 本身，它能钉住「用了哪个 key」，**永远钉不住「这句话读起来通不通」** ——
 * 那句自相矛盾的话就是这么发出去的。这里断言的是用户真正看到的字符串。
 *
 * key 的双语对齐不用测：`zh` 的类型是 `Record<QoderSettingsKey, string>`，缺键与
 * 多键都由 `tsc` 挡住。
 *
 * @module dsh-connect-qoder/tests/locales
 */

import { describe, expect, it } from 'vitest'

import { qoderLocales, render, en, zh } from '../src/client/locales.ts'

type Lang = 'zh' | 'en'

const cell = (lang: Lang, key: 'row.poolCheckinNext' | 'row.poolCheckinDue' | 'row.poolCheckedIn'): string =>
  qoderLocales[lang][key]

/** 倒计时那一格渲染出来的实际文字（用户实拍里的那个 `00:39:22`）。 */
const ticking = (lang: Lang): string => render(cell(lang, 'row.poolCheckinNext'), { countdown: '00:39:22' })

/**
 * 倒计时格的三条要求。按语言各调一次，报告里能直接看出是哪一侧的文案坏了 ——
 * 不用 `it.each`（它的带格式串重载在这个 vitest 版本下推不出参数类型）。
 */
function checkTickingCopy(lang: Lang): void {
  const text = ticking(lang)
  // 数字本身要在。
  expect(text).toContain('00:39:22')
  // 「已签到」不能出现在这一格里：它说的是**上一窗**，而数字说的是**下一窗**什么
  // 时候开 —— 并排就是用户读出来的那个矛盾。
  expect(text).not.toContain(cell(lang, 'row.poolCheckedIn'))
  // 文案必须点明「再 / again」：它蕴含「这一窗已经签过了」，所以去掉「已签到」
  // 不丢事实。而旧文案的「后刷新 / next in」把数字说成了「这行多久刷新」，
  // 那是另一件事。
  expect(text).toMatch(lang === 'zh' ? /再签/ : /\bagain\b/i)
  expect(text).not.toMatch(lang === 'zh' ? /刷新/ : /refresh/i)
}

describe('签到单元格的文案（用户实拍「已签到 · 00:39:22 后刷新」）', () => {
  it('zh：倒计时那一格说「可再签到」，不并排「已签到」、也不说「刷新」', () => {
    checkTickingCopy('zh')
  })

  it('en：倒计时那一格说「claimable again」，不并排「Checked in」', () => {
    checkTickingCopy('en')
  })

  it.each([
    ['zh', '已签到', '现在可以签到'],
    ['en', 'Checked in', 'Claimable now'],
  ] as const satisfies readonly [Lang, string, string][])('%s：到点那一格不与「已签到」并排', (lang, checkedIn, due) => {
    // 「已签到 · 现在可以签到」比截图那句更矛盾（七个字里自我否定），所以 due
    // 单独成格、不带「已签到」。
    expect(cell(lang, 'row.poolCheckinDue')).toBe(due)
    expect(cell(lang, 'row.poolCheckinDue')).not.toContain(checkedIn)
  })

  it('提示语（title）里不放 Markdown 星号', () => {
    // `title` 属性按纯文本渲染，`**重点**` 会连星号一起显示出来。
    for (const lang of ['zh', 'en'] as const) {
      for (const key of ['row.poolCheckinNextHint', 'row.poolCheckinDueHint'] as const) {
        expect(qoderLocales[lang][key]).not.toContain('**')
      }
    }
  })
})

// ==========================================================================
// out-of-credit 那一档的措辞（本轮第二个错）
//
// 修好误判之后，110 会正确落到 out-of-credit —— 但既有的文案是「积分不足 /
// Not enough credits」，而这个账号**实测还有 500 积分**、`isQuotaExceeded:
// false`：官方 110 是「达到当日用量**次数**限制」，与积分余额无关。照发就是
// 第二句自相矛盾的话（0.4.1 刚为第一句发过补丁）。
// ==========================================================================
describe('out-of-credit 档不说「积分不足」', () => {
  it.each(['zh', 'en'] as const)('%s：行标签与排除芯片用同一口径', lang => {
    const label = qoderLocales[lang]['row.probeOutOfCreditUnknown']
    const chip = qoderLocales[lang]['row.poolExcludedOutOfCredit']
    // 「积分 / credit」这个名词不能出现在这一档：它断言了一件上游没说的事。
    expect(label).not.toMatch(/积分|credit/i)
    expect(chip).not.toMatch(/积分|credit/i)
    // 两处必须是同一说法，否则同一张卡片上两个词指同一件事。
    expect(label).toContain(chip)
  })

  it('带恢复时刻的版本也不带「积分包」这个限定', () => {
    // {at} 可能来自上游的重置句子，而非积分包到期 —— 限定错了就是编造来源。
    for (const lang of ['zh', 'en'] as const) {
      const at = render(qoderLocales[lang]['row.probeOutOfCreditAt'], { at: '10-14 00:00' })
      expect(at).toContain('10-14 00:00')
      expect(at).not.toMatch(/积分|credit/i)
    }
  })

  it('凭据被拒那一档保持原样 —— 只有 105 才是 PAT 的事', () => {
    // 这条不是要弱化它，而是钉住「改分类不该顺手改掉真凭据被拒的措辞」。
    for (const lang of ['zh', 'en'] as const) {
      expect(qoderLocales[lang]['row.probeCredentialRejected']).toMatch(/PAT/)
    }
  })
})

describe('两个模型徽标的悬停文案', () => {
  it('「免费」的悬停说清判据是倍率 0、且不消耗积分（不是「限时」）', () => {
    for (const lang of ['zh', 'en'] as const) {
      const hint = qoderLocales[lang]['row.modelFreeHint']
      // 判据要写出来：卡片上「免费」与「错峰 4 折」并排，后者才是限时的那个，
      // 不写清判据就会被读成「这模型在搞活动」。
      expect(hint).toMatch(lang === 'zh' ? /倍率/ : /multiplier/i)
      expect(hint).toMatch(lang === 'zh' ? /不消耗|不扣/ : /no credits|consume/i)
      expect(hint).not.toMatch(lang === 'zh' ? /限时|活动/ : /limited|promo/i)
    }
  })

  it('灰显徽标的悬停带 {start} 占位，插进去是上游声明的起点', () => {
    for (const lang of ['zh', 'en'] as const) {
      const pending = render(qoderLocales[lang]['row.promoPending'], { start: '22:00' })
      // 起点必须真的被插进去：只剩模板文本等于没说几点生效。
      expect(pending).toContain('22:00')
      expect(pending).not.toContain('{start}')
      // 措辞必须点明「还没生效」——灰胶囊挂的是上游那句「错峰 4 折」，
      // 悬停若不说清状态，读者会以为现在就在打折。
      expect(pending).toMatch(lang === 'zh' ? /未生效|还没/ : /not active|not yet|starts/i)
    }
  })
})

/**
 * 输入框积分面板的两个动作：免费「重读余额」与显式「重测账号」。
 *
 * 断言的是**真实**的 locale 表（不是测试替身 `t`——它只回显 key，永远看不见缺
 * 翻译或丢掉成本说明的提示）。
 *
 * 为什么必须分开写：「刷新」听起来是免费重读，而旧控件底下是一批真实的探测
 * ——花积分、最长约一分钟。让人意外掏钱的控件，比标签长一点的控件更糟。
 */
describe('积分面板「重读余额 / 重测账号」的文案', () => {
  it('重读余额的标签与提示都说明它是免费的只读操作，不夹探测动作', () => {
    for (const dictionary of [en, zh]) {
      expect(dictionary['composer.reload'].length).toBeGreaterThan(0)
      expect(dictionary['composer.reloading'].length).toBeGreaterThan(0)
      expect(dictionary['composer.reloadHint'].length).toBeGreaterThan(20)
    }
    expect(en['composer.reload']).not.toMatch(/test|probe/i)
    expect(zh['composer.reload']).not.toMatch(/测|探测/)
    expect(en['composer.reloadHint']).toMatch(/without sending test requests/i)
    expect(en['composer.reloadHint']).toMatch(/does not spend credits/i)
    expect(zh['composer.reloadHint']).toMatch(/不发送测试请求/)
    expect(zh['composer.reloadHint']).toMatch(/不消耗积分/)
  })

  it('重测账号的标签与提示写明真实请求与积分成本', () => {
    for (const dictionary of [en, zh]) {
      expect(dictionary['composer.retest'].length).toBeGreaterThan(0)
      expect(dictionary['composer.retesting'].length).toBeGreaterThan(0)
      expect(dictionary['composer.retestHint'].length).toBeGreaterThan(20)
    }
    expect(en['composer.retestHint']).toMatch(/real test request/i)
    expect(en['composer.retestHint']).toMatch(/spends credits/i)
    expect(zh['composer.retestHint']).toMatch(/真实测试请求/)
    expect(zh['composer.retestHint']).toMatch(/会消耗积分/)
  })

  it('付费、自动免费与放大体积的摘要/确认文案都带模型、数量与代价', () => {
    const paid = render(en['composer.retestSummaryPaid'], { model: 'paid-model', count: '3' })
    expect(paid).toContain('paid-model')
    expect(paid).toContain('3')
    expect(paid).toMatch(/spending credits/i)
    expect(render(zh['composer.retestSummaryPaid'], { model: '付费模型', count: '3' })).toMatch(/付费模型.*3.*消耗积分/)

    const freeAuto = render(en['composer.retestSummaryFreeAuto'], { model: 'free-model', count: '2' })
    expect(freeAuto).toMatch(/auto-selected free model/i)
    expect(freeAuto).toMatch(/no credit cost/i)
    expect(render(zh['composer.retestSummaryFreeAuto'], { model: '免费模型', count: '2' })).toMatch(/自动.*免费.*不消耗积分/)

    const large = render(en['composer.retestLargeProbe'], { tokens: '50', default: '25' })
    expect(large).toContain('50K')
    expect(large).toContain('25K')
    expect(large).toMatch(/limits/i)
    expect(render(zh['composer.retestLargeProbe'], { tokens: '50', default: '25' })).toMatch(/50K.*25K.*限流/)

    const confirm = render(en['composer.retestConfirmBody'], {
      count: '2',
      model: 'paid-model',
      reason: en['composer.retestConfirmReasonPaid'],
    })
    expect(confirm).toContain('paid-model')
    expect(confirm).toContain('2')
    expect(confirm).toMatch(/spends credits/i)
    expect(en['composer.retestConfirmCancel']).toBe('Cancel')
    expect(zh['composer.retestConfirmCancel']).toBe('取消')
    expect(en['composer.retestConfirm'].length).toBeGreaterThan(0)
    expect(zh['composer.retestConfirm'].length).toBeGreaterThan(0)
  })

  it('没有池成员 / 没有测试模型时给出不可重测的原因', () => {
    expect(en['composer.retestNoMembers']).toMatch(/no pool members/i)
    expect(zh['composer.retestNoMembers']).toMatch(/未勾选成员/)
    expect(en['composer.retestNoTarget']).toMatch(/no test model/i)
    expect(zh['composer.retestNoTarget']).toMatch(/没有可用的测试模型/)
  })

  it('每一条文案都是**纯文本**：不夹 markdown 记号（它们会原样显示成星号）', () => {
    // 真出过的缺陷：「显示活动」那行的提示写作「……**只读**，签到仍在账号池里
    // 操作……」，而这里的所有文案都是**插值进纯文本节点**的 —— 界面上于是出现
    // 两个星号。`t()` 不做 markdown 渲染，`**` 就该当成拼写错误。
    //
    // 只查 `**`／反引号：`{var}` 插值、方括号、破折号都是正常的。
    for (const [language, dictionary] of Object.entries({ en, zh })) {
      for (const [key, value] of Object.entries(dictionary)) {
        expect(value, `${language} ${key}`).not.toContain('**')
        expect(value, `${language} ${key}`).not.toContain('`')
      }
    }
  })

  it('「显示活动」两侧都说清了它管什么、以及关掉之后发生什么', () => {
    // 开关的文案要回答两件事：这块是什么（上游活动），关掉之后这一页长什么样。
    // 只说「显示活动」而不说关掉的后果，读者会担心关掉是不是把签到也关了。
    expect(zh['row.showCampaigns']).toContain('活动')
    expect(zh['row.showCampaignsHint']).toContain('签到')
    expect(zh['row.showCampaignsHint']).toContain('tab')
    expect(en['row.showCampaignsHint']).toMatch(/check-in/i)
    expect(en['row.showCampaignsHint']).toMatch(/account pool/i)
  })

  it('账号重测失败与积分读取失败是**两条**不同的消息', () => {
    // 两行都写「刷新失败」会让读者分不清是哪一次操作坏了 —— 积分读取失败与
    // 账号重测是两件事，共用一个 key 就等于把其中一条永久藏起来。
    expect(en['composer.retestFailed']).not.toBe(en['composer.refreshFailed'])
    expect(zh['composer.retestFailed']).not.toBe(zh['composer.refreshFailed'])
    // 账号那条要说清是「账号」这一层。
    expect(en['composer.retestFailed']).toMatch(/account/i)
    expect(zh['composer.retestFailed']).toMatch(/账号/)
  })
})

describe('传输与账号池新增文案（中英成对）', () => {
  it('传输错误与跨区域提示都有中英文，占位符能被真实渲染', () => {
    for (const lang of ['zh', 'en'] as const) {
      const dictionary = qoderLocales[lang]
      expect(dictionary['row.transferNoSelection'].length).toBeGreaterThan(0)
      expect(dictionary['row.transferOtherRegion'].length).toBeGreaterThan(0)
      const mismatch = render(dictionary['row.transferCountMismatch'], { returned: '0', selected: '1' })
      expect(mismatch).toContain('0')
      expect(mismatch).toContain('1')
      expect(mismatch).not.toContain('{')
      expect(mismatch).not.toContain('row.transferCountMismatch')
    }
    expect(en['row.transferNoSelection']).toMatch(/no accounts/i)
    expect(zh['row.transferNoSelection']).toContain('没有勾选')
    expect(en['row.transferOtherRegion']).toMatch(/other region/i)
    expect(zh['row.transferOtherRegion']).toContain('其他区域')
  })

  it('脏草稿禁用批量动作的提示两语都有', () => {
    expect(en['row.poolSaveBeforeBatch']).toMatch(/save|discard/i)
    expect(zh['row.poolSaveBeforeBatch']).toMatch(/保存|放弃/)
  })

  it('导出弹窗的明文凭据警示两语都写明风险、禁止去向与用完删除', () => {
    expect(en['row.transferExportWarning']).toMatch(/plaintext PAT/i)
    expect(en['row.transferExportWarning']).toMatch(/account key/i)
    expect(en['row.transferExportWarning']).toMatch(/do not share/i)
    expect(en['row.transferExportWarning']).toMatch(/cloud storage|repository/i)
    expect(en['row.transferExportWarning']).toMatch(/delete/i)
    expect(zh['row.transferExportWarning']).toContain('明文 PAT')
    expect(zh['row.transferExportWarning']).toContain('账号钥匙')
    expect(zh['row.transferExportWarning']).toMatch(/请勿分享/)
    expect(zh['row.transferExportWarning']).toMatch(/网盘|仓库/)
    expect(zh['row.transferExportWarning']).toContain('删除')
  })

  it('诊断栏文案说明已脱敏与复制入口，不再鼓励把原始诊断整段贴出去', () => {
    expect(en['row.diagHint']).toMatch(/redacted|masked|shortened/i)
    expect(en['row.diagHint']).toMatch(/copy/i)
    expect(en['row.diagHint']).toMatch(/check/i)
    expect(zh['row.diagHint']).toContain('脱敏')
    expect(zh['row.diagHint']).toMatch(/复制|检查/)
    expect(en['row.diagCopy']).toMatch(/redacted/i)
    expect(zh['row.diagCopy']).toContain('脱敏')
    expect(en['row.diagHint']).not.toMatch(/paste the whole|quote it/i)
    expect(zh['row.diagHint']).not.toContain('整段贴')
  })
})

describe('全量文案键与占位符对称', () => {
  it('en 与 zh 键集合一致，每个模板的占位符集合也一致', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
    const placeholders = (template: string): string[] => [...template.matchAll(/\{(\w+)\}/g)].map(match => match[1]!).sort()
    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      expect(placeholders(en[key]), key).toEqual(placeholders(zh[key]))
    }
  })
})
