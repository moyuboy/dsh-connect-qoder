/**
 * Plugin-card copy registered under the settings.qoder locale namespace.
 *
 * 参考：dingminhua/dsh-connect-workbuddy（MIT，Copyright (c) 2026 LaoDing）
 *   — `row.*` / `composer.*` 的文案键约定与中英 1:1 键对齐（`zh: Record<Key,
 *     string>` 强制双语同步）、`Translate` 类型，均来自该项目；其又承
 *     dingminhua/dsh-connect-trae（MIT）。
 * 改动（按 Qoder 现实）：
 *   1. 账号是 PAT（Personal Access Token），不是桌面端登录——没有
 *      searched-paths、没有 OAuth、没有「桌面端重新登录」文案；账号来源是
 *      settings PAT / 环境变量 / 插件保险库（vault）；
 *   2. 每日签到走 Qoder 的 campaigns 端点，CN 与国际版都已接通；卡片按区域的
 *      `checkinSupported` 决定是否渲染签到列与按钮（为 false 时整列不出现）；
 *   3. 国内版 = 通义灵码 / Qoder CN（qoder.com.cn，QD CN），国际版 = Qoder
 *      （qoder.sh，QD AI）；composer 读数是 region 标注的「QD CN」/「QD AI」。
 *
 * @module dsh-connect-qoder/client/locales
 */

import { QODER_PACKAGE_NAME } from '../version.ts'

export const en = {
  // 包名用构建期注入的真实值，而不是手抄 —— 改名过一次，手抄的那份就过期了。
  'row.title': `Qoder (Lingma) credits & models (${QODER_PACKAGE_NAME})`,
  'row.desc': 'Use Qoder (Lingma CN / global) models in DSH and see your remaining credits; the CN and international sides are two independent providers (qoder / qoder-global), each with its own PAT and accounts — use both at the same time.',
  'row.expand': 'Expand',
  'row.collapse': 'Collapse',

  // ---- Settings page (settings.section) ----
  // The nav-rail label doubles as the DOM anchor the composer's Settings button
  // looks for (see `settings-jump.ts`), so it must equal what the shell renders
  // — which is exactly this key. Two languages are both ours, so the search
  // string cannot drift from the registered one.
  'section.label': 'Qoder',
  'section.title': 'Qoder (Lingma) accounts, credits & models',
  'row.tabCn': 'CN',
  'row.tabGlobal': 'Global',
  'row.tabHint': 'Each tab is a separate provider (qoder / qoder-global) with its own PAT, accounts, credits, and models. Both sides are live at once: different sessions can pick from either side, and changes on one tab never touch the other.',
  'row.tabSwitchHint': 'Uncheck to switch this provider off. Its models disappear from the DSH model picker; your PAT, accounts, credits, and model settings are kept and return when you check it again.',
  'row.tabSwitchAria': 'Offer the {region} provider to DSH',
  'row.tabOffNotice': 'This provider is switched off: none of its models are offered to DSH. Your PAT, accounts, credits, and model settings are kept — check the box above the tab to bring it back.',

  // ---- Card sections (accounts / models / diagnostics) ----
  // The card carries two unrelated jobs — running an account (who serves, how much
  // is left, which pool member) and editing the catalog (which models, what context
  // budget, which reasoning tier). They do not even commit the same way (an account
  // change lands on the click, a catalog change is a draft until saved), so one
  // column put the save button screens away from what it saves.
  'row.panelAccounts': 'Accounts',
  'row.panelModels': 'Models',
  'row.panelCapabilities': 'Capabilities',
  'row.panelDiag': 'Diagnostics',
  'row.panelAria': 'Card sections',
  'row.diagHint': 'Redacted for sharing: account names are shortened, and tokens, emails and home paths are hidden. Copy the diagnostics below; still check once more before posting.',
  'row.diagCopy': 'Copy redacted diagnostics',
  'row.diagCopied': 'Redacted diagnostics copied.',
  'row.diagCopyFailed': 'Could not copy — select the text manually.',
  'row.diagRegion': 'Region',
  'row.diagDomain': 'Upstream domain',
  'row.diagAccount': 'Serving account',
  'row.diagSource': 'Credential source',
  'row.diagCreditsAt': 'Credits read at',
  'row.diagCatalog': 'Models in the catalog',
  'row.diagEnabled': 'Enabled models',
  'row.diagPool': 'Account pool',
  'row.diagPoolOn': '{count} account(s)',
  'row.diagPoolOff': 'off',
  'row.diagFailures': 'Last failure',
  'row.diagNoFailures': 'Nothing reported.',

  // ---- PAT / account list ----
  'row.patLabel': 'PAT (Personal Access Token)',
  'row.patPlaceholder': 'pt-… paste here; empty reads the environment variable',
  'row.patHint': 'Stored locally in the plugin configuration only. Takes precedence over the environment variable.',
  'row.patEnvHint': 'You may also set the environment variable {var}',
  'row.accountsHint': 'The serving account for this region, chosen from the settings PAT, the environment PAT, and the plugin vault.',
  'row.accountSelectLabel': 'Account in effect',
  'row.accountSelectAuto': 'Auto — settings, then env, then vault',
  'row.accountSelectAria': 'Choose which account serves this region',
  'row.accountsScanning': 'Re-reading…',
  // 首次加载的一瞬。此前这段时间渲染的是「未登录 / 请填写 PAT」的引导，
  // 而实际上账号正在飞回来的路上——用户看到的第一屏是错的（issue #77 同族）。
  'row.accountsLoading': 'Loading your accounts…',
  'row.onboardingTitle': 'Connect your first Qoder account',
  'row.onboardingIntro': 'Add a Qoder Personal Access Token (PAT). The models and credits for this region appear once the token is validated.',
  'row.onboardingStepPat': 'Create a PAT in the Qoder console.',
  'row.onboardingStepPaste': 'Paste it into Add PAT below; mainland and international accounts live in separate tabs.',
  'row.onboardingStepModels': 'Refresh the model catalog, then enable the models you want to use.',
  'row.onboardingCta': 'Add a PAT',
  'row.usageReadFailed': 'Could not read this region: {message}',
  'row.retry': 'Retry',
  'row.accountSourceSettings': 'settings PAT',
  'row.accountSourceEnv': 'environment PAT',
  'row.accountSourceVault': 'vault',
  'row.accountUnnamed': 'Unnamed account',
  'row.accountRemoving': 'Removing the account…',
  'row.accountsWriteFailed': 'The account change was not saved: {message}',
  'row.selectionLostHint': 'The saved account no longer exists among the available PATs.',
  'row.selectionLostMessage': 'The account saved for this region is no longer among the available PAT sources (settings / env / vault). Pick a current one from the list above; adding a PAT will not fix a lost selection on its own.',

  // ---- Credential rejected ----
  'row.credentialRejectedTitle': 'Qoder refused this account\'s PAT',
  'row.credentialRejectedIntro': 'The PAT for "{accountName}" is no longer accepted by Qoder, so credits and testing are unavailable here. Re-adding the same PAT will not help — what actually applies:',
  'row.credentialRejectedSwitch': 'Another account in this region answered the upstream: "{accountName}". Switching to it fixes this — add its PAT if you do not already have it.',
  'row.credentialRejectedSwitchAction': 'Switch to "{accountName}"',
  'row.credentialRejectedRelogin': 'No other account exists to switch to. Add a valid PAT for this region.',
  'row.credentialRejectedChoose': 'Other accounts exist but none of them answered the upstream just now. Try switching to one above; if none works, add a fresh PAT.',

  // ---- Transfer ----
  'row.transferTitle': 'Export / import accounts',
  'row.transferHint': 'Move PAT accounts between machines as a JSON file. The file carries the credentials — keep it private.',
  'row.transferExport': 'Export accounts',
  'row.transferExporting': 'Exporting…',
  'row.transferExportPick': 'Choose the accounts to export ({total} available):',
  'row.transferExportWarning': 'The downloaded file contains plaintext PAT credentials — treat it like an account key. Do not share it, put it in cloud storage or a repository, and delete it when done.',
  'row.transferExportConfirm': 'Export {count} account(s)',
  'row.transferExported': 'Exported {count} account(s) to {fileName}.',
  'row.transferImport': 'Import accounts',
  'row.transferImporting': 'Importing…',
  'row.transferPreviewing': 'Reading the file…',
  'row.transferPreviewTotal': '{total} account(s) in the file — untick what should stay out. Accounts already stored here are overwritten by the import.',
  'row.transferImportConfirm': 'Import {count} account(s)',
  'row.transferImported': 'Imported {imported} account(s); {skipped} skipped (no token, or belongs to the other region).',
  'row.transferEntryUnknown': 'unknown account',
  'row.transferNoToken': 'no token in this record',
  'row.transferCancel': 'Cancel',
  'row.transferError': 'Transfer failed: {message}',
  'row.transferNoSelection': 'No accounts selected.',
  'row.transferCountMismatch': 'The host returned {returned} of {selected} selected account(s).',
  'row.transferOtherRegion': 'other region — will not be imported',

  // ---- Add PAT ----
  'row.addAccountTitle': 'Add a PAT',
  'row.addAccountPatLabel': 'Qoder PAT (personal access token)',
  'row.addAccountNameLabel': 'Account display name (optional)',
  'row.addAccountStart': 'Add PAT',
  'row.addAccountPlaceholder': 'Paste a Qoder PAT (pt-…) here',
  'row.addAccountNameHint': 'Optional display name (a validated token yields one automatically)',
  /**
   * 「PAT 从哪来」的就地说明。放在「添加 PAT」这一行上，而不是只靠对话框里
   * 那个文档链接 —— 用户看到这个入口的瞬间，最想知道的正是「去哪弄一个令牌」。
   * 域名逐区域不同（国内 qoder.com.cn / 国际 qoder.com），所以写成参数。
   */
  'row.addAccountPatHint': 'Sign in at {domain} → Service integrations → New token (the other region uses a different domain)',
  'row.addAccountValidating': 'Validating…',
  'row.addAccountDone': 'Added “{accountName}”. It now serves this region.',
  'row.addAccountError': 'Could not add this PAT: {message}',
  'row.addAccountInvalid': 'This does not look like a PAT (expected pt-…).',
  'row.addAccountTouchedOnce': 'Validate the token against the region gateway; the account appears above when it is accepted.',
  'row.addAccountDialogClose': 'Close',

  // ---- Shared busy veil ----
  'row.veilHintList': 'The list refreshes as soon as this finishes.',
  'row.addAccountSyncing': 'Adding the account…',

  // ---- Credits ----
  'row.creditsError': 'Credit query unavailable: {message}',
  'row.usageTitle': 'Credits',
  'row.usageUnavailable': 'Credits unavailable (no PAT, or the upstream is not answering).',
  // ---- Campaigns (活动) ----
  'row.campaignsTitle': 'Campaigns',
  'row.campaignsEmpty': 'No active campaigns right now.',
  'row.campaignsLoading': 'Loading campaigns…',
  'row.campaignsError': 'Campaigns unavailable: {message}',
  'row.campaignsNoCredential': 'No credential configured — add a PAT in the account pool to load campaigns.',
  'row.campaignUntitled': 'Untitled campaign',
  'row.campaignDetails': 'View details',
  'row.campaignClaimable': 'Claimable',
  'row.campaignClaimed': 'Claimed',
  'row.usageBucketBase': 'Base quota',
  'row.usageBucketAddon': 'Add-on quota',
  'row.usageBucketOrg': 'Org quota',
  'row.usageUsed': 'used',
  'row.usageTotal': 'total',
  'row.usageExpiresAt': 'expires {at}',
  'row.usageExpired': 'expired',
  'row.refreshUsage': 'Refresh credits',
  'row.refreshingUsage': 'Refreshing credits…',

  // ---- Models ----
  'row.modelsTitle': 'Models',
  'row.modelsSummary': '{count} enabled',
  'row.modelsDirty': 'unsaved changes',
  'row.modelsRefresh': 'Refresh from Qoder',
  'row.modelsRefreshing': 'Refreshing models…',
  'row.discard': 'Discard changes',
  'row.save': 'Save',
  'row.saving': 'Saving…',
  'row.saveError': 'Save failed: {message}',
  'row.saveContentionHint': ' (The file was locked, so the write was refused — on Windows this is usually an antivirus scanner, a sync client such as OneDrive, or an editor with that file open. Close whatever holds it and save again; your edits are still here.)',
  'row.modelContext': 'Maximum context {context}',
  'row.contextBudget': 'Context',
  'row.modelOutput': 'Output {output}',
  'row.modelReasoningLabel': 'Reasoning',
  'row.modelReasoningFollowUpstream': 'Upstream default',
  'row.modelReasoningFollowUpstreamNamed': '{effort} (upstream default)',

  'row.modelMultimodal': 'Multimodal',
  'row.modelFree': 'Free',
  // 「免费」徽标的悬停：上游对这个徽标只给一个 `is_free` 布尔量，没有 description /
  // 时段 / 链接可引用，所以这句是插件自己写的解释。判据仍是上游的（倍率 0），
  // 没有替上游承诺任何它没说过的事。
  'row.modelFreeHint': 'Zero multiplier — calls with this model consume no credits',
  // 「错峰」徽标在窗口外灰显时的悬停前缀：{start} 是上游声明的起点（如 22:00），
  // 用来说清「还没到点」，与实心状态下的「正在打折」区分开。
  'row.promoPending': 'Not active yet — starts at {start}',
  // issue #41：显示倍率被活动改写时，倍率标签的悬停补一句「基准价」，免得用户
  // 拿活动实际价去和别处对账以为出错。{base} 是从不参与计费的 price_factor。
  'row.ratePromoHint': 'Promotional rate — base rate is x{base}',
  'row.modelEnabledAria': 'Enable {model} in the model picker',
  'row.modelImageAria': 'Allow image input for {model}',
  'row.modelOffAria': 'Offer an Off thinking level for {model}',
  'row.modelReasoningAria': 'Thinking effort for {model}',
  'row.modelContextAria': 'Context budget for {model}',
  'row.modelProbeAria': 'Test {model}',
  'row.modelImage': 'Image',
  'row.modelImageText': 'This model is documented as text-only — it does not accept image input',
  'row.modelImageUnverified': 'Native multimodal support is not verified for this model; leave it off unless you know it accepts images',
  'row.modelOff': 'Can disable thinking',
  'row.modelOffHint': 'Offer the "off" thinking level for this model',
  'row.modelFallback': 'Built-in catalog (upstream unreachable)',
  'row.modelNoProbe': 'Test',
  'row.modelUnknown': 'Unknown',
  'row.modelCapabilityPending': 'Only capabilities advertised by Qoder are shown.',
  'row.probe': 'Test',
  'row.probing': 'Testing…',
  'row.probeHint': 'Send one real chat request to this model and report whether it answers right now. This costs a little credit and runs one model at a time.',
  'row.probeOk': '✓ Usable',
  'row.probeOkMs': '✓ Usable ({ms})',
  'row.probeRateLimitedUnknown': '✗ Rate limited · the upstream gave no time for when it frees up',
  'row.probeRateLimitedAt': '✗ Rate limited · usable again after {at}',
  // "Usage limit reached" rather than "Not enough credits": this bucket carries
  // the whole quota family (official codes 110 daily limit / 113 quota exhausted
  // / 115-119 credits / 122 billing group). The account measured for 110 still
  // had **500 credits** and `isQuotaExceeded: false` — "not enough credits"
  // would be a second self-contradicting sentence.
  'row.probeOutOfCreditUnknown': '✗ Usage limit reached · the upstream gave no time for when it frees up',
  'row.probeOutOfCreditAt': '✗ Usage limit reached · recovers {at}',
  'row.probeCredentialRejected': '✗ Qoder refused this account\'s PAT — add a new one or pick another account',
  'row.probePolicyRejected': '✗ Qoder\'s server refused this request under its content policy — re-adding the PAT will not help',
  'row.probeNotFound': '✗ The upstream does not know this model',
  // Queued is NOT "could not be reached" (issue #26): the upstream said the
  // service is fine and that this model sits in a queue. Say the wait and the
  // queue length; the account is not broken.
  'row.probeQueuedUnknown': '✗ Queued upstream · the upstream gave no time for when it frees up',
  'row.probeQueuedAt': '✗ Queued upstream · usable again after {at}',
  'row.probeQueuedCount': '{count} ahead in the queue',
  'row.probeUnavailable': '✗ The upstream could not be reached — no usable answer came back',
  'row.probeFailed': '✗ Test failed',
  'row.probeFailedStatus': '✗ Test failed (HTTP {status})',
  'row.probeError': 'Could not run the test: {message}',
  'row.cheer': 'Star on GitHub',
  'row.docsHint': 'How to create a PAT?',

  // ---- Account pool ----
  'row.poolTitle': 'Account pool',
  'row.poolNoCandidate': 'No account in this pool can be used right now.',
  // "Usage limit reached" rather than "out of credits", matching the
  // poolExcludedOutOfCredit chip: this bucket covers the whole quota family
  // (incl. official code 110, the daily limit), and the account measured for it
  // still had 500 credits — two different words in one sentence would collide.
  'row.poolNoCandidateHint': 'Members are rate-limited, at their usage limit, queued upstream, rejected, or unreachable. Rate limits, usage limits, upstream queues and transient failures return to the pool on their own — at the time the upstream states, or after a 30-minute fallback. Only a rejected credential needs a new PAT.',
  'row.poolEmptyHint': 'This region has no accounts yet. Use “Add PAT” above to paste one, or “Export / import accounts” to bring them over from another machine — the pool, the model tests and the daily check-in all need at least one account.',
  // 「勾选的」而不是「所有」：两个按钮只走勾选进池的成员，表格里未勾选的行
  // 就摆在旁边——「所有账号」会被读成「我登录过的每一个账号」，与禁用条件
  // （一个都没勾就置灰）和成员区那句「只有勾选的账号参与轮换」都对不上。
  'row.poolTestAll': 'Test selected',
  'row.poolCheckinAll': 'Check in selected',
  'row.poolCheckingIn': 'Claiming…',
  'row.poolLogCheckinStart': 'Claiming daily credits for {count} account(s)',
  'row.poolLogCheckinClaimed': '{accountName}: claimed',
  'row.poolLogCheckinClaimedAmount': '{accountName}: claimed {credit} credits',
  'row.poolLogCheckinAlready': '{accountName}: already claimed today',
  'row.poolLogCheckinFailed': '{accountName}: failed — {message}',
  'row.poolLogCheckinDone': 'Check-in finished',
  'row.poolTesting': 'Testing…',
  'row.poolBusyHint': 'Running one account at a time…',
  'row.poolSaveBeforeBatch': 'Save or discard the unsaved pool changes before check-in or tests.',
  'row.poolTargetAuto': 'Auto',
  'row.poolTargetFree': 'Auto-picked free model: {model}',
  'row.poolTargetPreferred': 'Your chosen model: {model}',
  'row.poolTargetCurrentPreferred': 'Current: {model} (your choice).',
  'row.poolTargetCurrentFree': 'Current: {model} (auto-picked free model).',
  'row.poolTargetNone': 'No zero-multiplier model to test with in this region.',
  'row.poolRank': 'Priority #{rank}',
  'row.poolRankAuto': 'Auto-ranked',
  'row.poolRankHint': 'You set this order. Requests go to the highest available account first.',
  'row.poolRankExcluded': 'Position #{rank} · not in use',
  'row.poolRankExcludedHint': 'You set this position, but the account is excluded right now, so it sinks below every usable one until it recovers.',
  'row.poolRankAutoHint': 'No manual order yet — the pool picks by expiring credits first, then balance. Use ↑/↓ to set your own order.',
  'row.poolMoveUp': 'Higher priority',
  'row.poolMoveDown': 'Lower priority',
  'row.poolMoveAria': 'Priority order for {accountName}',
  'row.poolTargetNoneHint': 'Two things cause this, and neither is the account: either the catalog has not revealed its multipliers yet (refresh the models in the Models section), or this region genuinely lists no multiplier-0 model right now. Your enabled models do not matter here — ticking a model only decides what the DSH picker lists, not what may be tested. Rather than quietly spending credits on a paid model, testing stays off until a free one is available; you can also pin a target model yourself.',
  'row.poolTargetStale': 'The target model you saved is no longer offered: {model}',
  'row.poolTargetStaleHint': 'The region\'s catalog changed and no longer lists this model, so testing is off rather than running against a model the upstream may not accept. Pick another target, or switch back to automatic.',
  'row.poolTargetStaleClear': 'Switch back to automatic',
  'row.poolTargetStaleShort': 'target model unavailable',
  'row.poolTargetNoneShort': 'no free model',
  'row.poolColumnAccount': 'Account',
  'row.poolColumnCredits': 'Credits',
  'row.poolColumnProbe': 'Status',
  'row.poolColumnCheckin': 'Check-in',
  'row.poolCheckedIn': 'Checked in',
  'row.poolNotCheckedIn': 'Not checked in',
  'row.poolCheckinUnknown': '—',
  // The countdown is the UPSTREAM's next-window opening time (campaign `endAt`),
  // not a local guess: the daily window runs 10:00 → next day 09:59 (UTC+8), which
  // is what the Qoder web page shows.
  //
  // **The copy has to name what the number refers to** (user screenshot: "Checked
  // in · refreshes in 00:39:22"). "Refreshes in" describes when this ROW reloads,
  // while the number is when you can CLAIM again — side by side they contradict
  // each other: done for today, yet refreshing in 39 minutes.
  'row.poolCheckinNext': 'Claimable again in {countdown}',
  'row.poolCheckinNextHint': 'This daily window has been claimed. The number is when the NEXT window opens (claim again then) — the same countdown the Qoder web page shows, not how often this row refreshes.',
  // Once the window opens, do not repeat "Checked in": that was the PREVIOUS
  // window, and "Checked in · claimable now" contradicts itself.
  'row.poolCheckinDue': 'Claimable now',
  'row.poolCheckinDueHint': 'The next window has opened, so this account can claim again now. "Checked in" referred to the previous window, so it is not repeated here.',
  'row.poolNeverTested': 'Untested',
  'row.poolTestedAt': 'Tested {at}',
  'row.poolExcludedRateLimited': 'Rate limited',
  // Same reason as `probeOutOfCredit*`: this bucket covers the whole quota
  // family, and the account measured for code 110 still had 500 credits —
  // "Out of credits" would contradict the credits number on the very same row.
  'row.poolExcludedOutOfCredit': 'Usage limit reached',
  'row.poolExcludedRejected': 'Rejected',
  'row.poolExcludedQueued': 'Queued upstream',
  'row.poolExcludedUnusable': 'Unusable',
  'row.poolRetryUnknown': 'The upstream gave no time for when this frees up',
  // 兜底节奏那一档（issue #32）：上游与快照都没给时刻，池子在按自己的节奏重试。
  // 说「节奏」而不是「恢复时刻」——后者是上游的事实，我们手里没有。
  'row.poolRetryFallback': 'Retrying automatically about every 30 min',
  // 原因行尾的解禁提示：「Rate limited · unblocks in about 12 min」。
  // 用相对时长而不是绝对时刻 —— 读者要的是「还要等多久」。
  'row.unlockSuffix': 'unblocks {when}',
  // 这个时刻不是上游在这条失败里说的，而是按签到快照的当日额度窗口推的
  // （issue #32）—— 必须与上一句分开，否则读者会把推算当成上游的承诺。
  'row.unlockSuffixWindow': 'unblocks {when} (daily quota window)',
  'row.remainingImminent': 'any moment now',
  'row.remainingMinutes': 'in about {count} min',
  'row.remainingHours': 'in about {count} h',
  'row.remainingDays': 'in about {count} d',
  'row.poolProbeJustNow': 'just now',
  'row.poolProbeMinutesAgo': '{count} min ago',
  'row.poolProbeHoursAgo': '{count} h ago',
  'row.poolProbeDaysAgo': '{count} d ago',
  'row.poolProbeSourceTest': 'tested',
  'row.poolProbeSourceLive': 'hit by a live request',
  'row.poolProbeSourceUnknown': 'source unknown',
  'row.poolProbeOtherModel': 'measured on {model}',
  'row.poolProbeOtherModelHint': 'This result is about a different model — it says nothing about the currently selected one. Qoder rate-limits per model, so the same account can be fine on one and throttled on another.',
  'row.poolEnabled': 'Enable the account pool',
  'row.poolEnabledHint': 'On: the pool picks the account for every request and moves to the next one when it fails. Off: the account you select serves every request, and a failure is reported as it is.',
  'row.poolModeAuto': 'picking automatically',
  'row.poolModeManual': 'you pick',
  'row.poolAutoCheckin': 'Check in automatically each day',
  // 与「启用账号池」那句 hint 同长度（一行）。它要回答的三件事：做什么、为什么
  // 不会多领、不做会怎样；剩下的细节（退避阶梯、窗口边界）在 README 里，
  // 不铺在卡片上——这一页已经被删过好几段「读起来像开发注释」的说明了。
  'row.poolAutoCheckinHint': 'On: claims the daily check-in for pool members once a day, in the background — it reads the campaign first, so an account already claimed today is never re-claimed. Off: only the button claims. A missed window is a missed reward.',
  'row.poolAutoCheckinToday': 'Today: {done} of {total} checked in',
  'row.poolAutoCheckinDone': 'Today: all {total} checked in',
  'row.poolAutoCheckinPending': '{count} still to retry',
  'row.poolAutoCheckinFailed': 'Last attempt failed: {message}',
  'row.poolManualAccountLabel': 'Which account to use',
  'row.poolManualAccountNone': 'No account in effect',
  'row.poolTargetLabel': 'Test model (whole pool)',
  'row.poolTargetHint': 'One model for every account here — the test measures each row with it. Auto picks a zero-multiplier model from this region catalog, preferring the largest context window; a manual choice wins.',
  'row.poolTargetAutoOption': 'Auto — pick a free model',
  'row.poolTargetStaleOption': 'Saved target no longer offered: {model}',
  'row.poolProbeSizeLabel': 'Test request size',
  'row.poolProbeSizeHint': 'How much text a test sends. A larger test is more truthful but costs more credit each.',
  'row.poolProbeSizeDefault': 'Default (25K)',
  'row.poolProbeSizeOption': '{tokens}K tokens',
  'row.poolSaved': 'Save',
  'row.poolSaving': 'Saving…',
  'row.poolSaveFailed': 'Could not save: {message}',
  'row.poolSavedStaleRefresh': 'Saved, but the panel could not re-read it. The value is stored; the next refresh will show it.',
  'row.poolDiscard': 'Discard changes',
  'row.poolDirty': '● Unsaved changes',
  'row.poolLogTitle': 'Activity',
  'row.poolLogClear': 'Clear',
  'row.poolLogEmpty': 'Nothing yet. Tests and account switches are recorded here.',
  'row.poolLogTestStart': 'Testing {count} account(s) against {model}',
  'row.poolLogTestRow': '{accountName}: {outcome}',
  'row.poolLogTestDone': 'Test finished; the pool was re-ranked',
  'row.poolLogTestRowMalformed': '{accountName}: the host returned no result for this account',
  'row.poolLogBatchFailed': 'Batch failed — nothing ran: {message}',
  // 「Host 没回这一行」与「没有任何账号被真测过」是两件事（issue #33）。
  // 前者说这一行怎么了，后者说整批为什么一行都没有 —— 后者过去被套上
  // 「本区域没有免费模型」，于是用户去翻模型目录，而实际可能只是成员都没有
  // 可用的 PAT（幽灵 id 被跳过）。
  'row.poolLogTestNoneRan': 'Nothing was tested: no checked account in this pool has a usable PAT right now.',
  'row.poolMembersTitle': 'Accounts in this pool',
  'row.poolMembersHint': 'Only checked accounts rotate, get checked in, and get tested.',
  'row.poolSelectAll': 'Select all',
  'row.poolSelectNone': 'Clear all',
  'row.poolSelectedCount': '{count} of {total} selected',
  'row.poolNoneSelectedHint': 'Check at least one account to enable check-in and test.',
  'row.poolSelectAria': 'Include {accountName} in this region\'s account pool',
  'row.poolCurrentBadge': 'In use',
  'row.poolCurrentHeader': 'In use: {account}',
  'row.poolCurrentHeaderFailover': 'In use: {account} (taking over for the benched selection)',
  'row.poolCurrentBadgeFailover': 'Takeover',
  'row.poolCurrentHintFailover': 'The pool is on and the selected account is currently benched: every request still goes to the selection first, and only when it is rejected before the first byte does this account take over and get billed. That is why this row says "in use" while the selection reads "usage limit reached" — both are true.',
  'row.poolCurrentHintSelected': 'This account is the region\'s explicit selection, so requests go straight to it.',
  'row.poolCurrentHeaderUnavailable': 'No account usable right now',
  'row.poolCurrentHintUnavailable': 'Every member of this pool is benched (rate-limited, out of quota, rejected, or the model is busy) — including the saved selection. No row says "in use", because nothing is serving: the next request will fail rather than bill anyone. This clears on its own once an account\'s cooldown expires.',
  'row.poolNotMember': 'Not in pool',
  'row.poolServingOutside': '“{account}” is serving right now but is not in this pool: rotation will not pick it, and batch check-in and test will not touch it.',
  'row.poolUnsavedMembers': 'Selection changed — save to apply',
  'row.poolRowTest': 'Test',
  'row.poolRowDelete': 'Delete',
  'row.poolRowDeleteHint': 'Delete this account for good: its stored PAT is erased, and it drops out of the pool and the region selection. To only take it out of the rotation, untick it and save instead.',
  'row.poolRowDeleteAria': 'Delete the account {accountName}',
  'row.poolDeleteConfirm': 'Delete {accountName} for good? Its stored PAT is erased and cannot be recovered.',
  'row.poolDeleteConfirmAria': 'Confirm deleting {accountName}',
  'row.poolDeleteConfirmYes': 'Delete for good',
  'row.poolDeleteCancel': 'Keep it',
  'row.poolRowDeleting': 'Deleting the account…',
  'row.poolRowRemoved': '{accountName}: deleted, along with its stored PAT.',
  'row.poolErrNotDeletable': 'This account\'s PAT does not come from this plugin — it comes from the app\'s settings or the environment, where it is managed outside here. Remove it there instead.',
  'row.poolErrUnavailable': 'The account pool is not available in this build (or its batch route is missing). Restart the app; if it persists, the plugin needs reinstalling.',
  'row.poolErrFailed': 'The batch failed on the host side: {message}',
  'row.poolErrHttp': 'The batch was refused (HTTP {status}). Check the plugin is up to date and try again.',
  'row.poolErrNoMembers': 'No account is checked into this pool — the batch had nothing to run. Check at least one account and save.',
  'row.poolErrNoLiveMembers': 'No checked account currently has a usable PAT, so the batch had nothing to run.',
  'row.poolErrNoFreeModel': 'This region has no zero-multiplier model to test with. Refresh the model catalog, or pick a target model yourself.',
  'row.poolErrNoCheckin': 'This region has no daily check-in — the action is not offered here.',
  'row.poolErrStaleModel': 'The target model is no longer offered by this region. Pick another, or switch back to automatic.',
  // A 405 whose body was empty or unparseable did NOT come from this plugin: it
  // is the Host's HTTP layer answering for a route that was never registered —
  // i.e. a Host process still running older code. The fix is to restart DSH,
  // NOT to reinstall/upgrade this plugin. (Mirrors workbuddy fix for issue #86,
  // which otherwise told the user "confirm the plugin is up to date" while the
  // plugin was already current.)
  'row.poolErrRouteMissing': 'The batch route answered 405 with no response body. This is the host process answering for a route it never registered — restart the app; do not reinstall or upgrade this plugin.',
  'row.requestFailed': 'Request failed',
  'row.requestFailedHint': 'Refresh failed — showing the last loaded data: {message}',

  // ---- Composer credits ----
  'row.showCreditsCn': 'Show QD CN credits in the composer',
  'row.showCreditsGlobal': 'Show QD AI credits in the composer',
  'row.showCreditsCnHint': 'Show the CN (QD CN) credit balance in the composer toolbar, but only while this session uses a CN model. Click it for per-account balances and a manual refresh (refreshes by itself every 5 minutes).',
  'row.showCreditsGlobalHint': 'Show the international (QD AI) credit balance in the composer toolbar, but only while this session uses a global model. Click it for per-account balances and a manual refresh (refreshes by itself every 5 minutes).',
  // ---- Campaign feed visibility ----
  'row.showCampaigns': 'Show campaigns',
  'row.showCampaignsHint': 'Show this region\'s campaign feed (the daily check-in offer and any limited-time banners the upstream is sending) above the tabs. Read-only — claiming stays in the account pool. Turn it off and the page goes straight to accounts; nothing else changes.',
  'row.showCreditsCnDesc': 'A clickable readout in the composer toolbar (shown only while this session uses a CN model): "QD CN · balance". Where it sits is the next line.',
  'row.showCreditsGlobalDesc': 'A clickable readout in the composer toolbar (shown only while this session uses a global model): "QD AI · plan". Where it sits is the next line.',
  'row.creditPositionLabel': 'Position',
  'row.creditPositionAria': 'Credit readout position for {region}',
  'row.creditPositionComposer': 'In the composer toolbar',
  'row.creditPositionStats': 'Below the composer',
  'row.creditPositionHint': 'Where the credit readout sits. "In the composer toolbar" is the closer spot, but that row is a shared list slot — if another plugin parks something there and the readout disappears, choose "Below the composer" (the ambient row next to the session token counts).',
  'row.sidebarPanelLabel': 'Show Qoder in the sidebar',
  'row.sidebarPanelHint': 'Adds a Qoder row to the DSH sidebar that opens this page as a full-screen panel. Off by default: the row takes a global sidebar slot shared by every installed plugin, and Settings → Qoder already reaches the same content. Takes effect on the click — no Save needed — and switching it off while the page is open returns you to the conversation.',
  'row.sidebarPanelFailed': 'Could not change the sidebar setting: {message}',
  'row.pollMinutesLabel': 'Auto-refresh upstream',
  'row.pollMinutesHint': 'How often the settings page and the composer credit readout re-read usage from upstream, in minutes. One global rhythm for both regions and both surfaces — they ask the same route and near-simultaneous reads are coalesced into one upstream call. Takes effect immediately; no Save needed.',
  'row.pollMinutesAria': 'Upstream auto-refresh interval',
  'row.pollMinutesOption': 'Every {minutes} min',
  'row.pollMinutesFailed': 'Could not change the refresh interval: {message}',
  // ---- Credit consumption ledger (estimated from balance differences) ----
  'creditUsage.title': 'Credit consumption',
  'creditUsage.hint': 'Estimated from changes between successful balance readings. Not a bill; opening this panel or reloading balances never spends credits.',
  'creditUsage.readOnlyReload': 'Reload balances (read-only)',
  'creditUsage.reading': 'Reading…',
  'creditUsage.alertsTitle': 'Credit warnings',
  'creditUsage.alertExpiry': '“{account}” has {amount} credits expiring by {at}.',
  'creditUsage.alertLow': '“{account}” balance {balance} is below your threshold of {threshold}.',
  'creditUsage.currentBalance': 'Current balance',
  'creditUsage.knownAccounts': '{count} account(s) with readings',
  'creditUsage.lastGood': 'Last successful reading',
  'creditUsage.readFailed': 'One or more account reads failed — showing the last good readings.',
  'creditUsage.rowReadFailed': 'last read failed',
  'creditUsage.periodSpent': 'Consumed in period (estimated)',
  'creditUsage.estimateNote': 'Estimated from balance differences',
  'creditUsage.noSamplesInRange': 'No samples in this period',
  'creditUsage.periodAria': 'Consumption period',
  'creditUsage.period_today': 'Today',
  'creditUsage.period_7d': '7 days',
  'creditUsage.period_30d': '30 days',
  'creditUsage.period_custom': 'Custom',
  'creditUsage.fromDate': 'From',
  'creditUsage.toDate': 'To',
  'creditUsage.invalidRange': 'Choose a valid date range.',
  'creditUsage.breakdown': 'Breakdown: consumed {spent} · added {granted} · expired {expired} · unattributed {unknown}',
  'creditUsage.gapsNote': '{count} sampling gap(s) exceed the threshold; consumption during gaps is not counted.',
  'creditUsage.probeOverlap': 'Some samples overlap with known account/model tests (real requests may consume credits). Amounts are not attributed to the tests.',
  'creditUsage.emptyFirst': 'No credit history yet. One successful reading only creates a baseline; consumption appears after at least two successful readings.',
  'creditUsage.emptyPeriod': 'No sampling records in this period.',
  'creditUsage.colAccount': 'Account',
  'creditUsage.colCurrent': 'Current',
  'creditUsage.colSpent': 'Consumed in period',
  'creditUsage.colLastRead': 'Last successful reading',
  'creditUsage.rowUnknown': '(unattributed {amount})',
  'creditUsage.dailyDetails': 'Daily detail',
  'creditUsage.colDay': 'Day',
  'creditUsage.colSamples': 'Samples',
  'creditUsage.alertsConfigTitle': 'Warnings',
  'creditUsage.lowBalanceLabel': 'Low-balance threshold (credits, 0 = off)',
  'creditUsage.expiryReminderLabel': 'Remind when credits expire within 3 days',
  'creditUsage.alertsConfigHint': 'The threshold applies to each account’s latest known balance. Expiry uses the existing check-in batch estimate, not every credit package’s expiry.',
  'creditUsage.saveAlerts': 'Save warnings',
  'creditUsage.savingAlerts': 'Saving…',
  'creditUsage.alertsSaved': 'Saved.',
  'creditUsage.saveAlertsFailed': 'Could not save: {message}',
  'creditUsage.invalidThreshold': 'Enter a whole number ≥ 0.',
  'creditUsage.unknownAccount': 'Unknown account',
  'creditUsage.convTitle': 'By conversation',
  'creditUsage.convHint': 'Credits are allocated from real balance drops to each conversation. The newest calls that have not yet seen a follow-up balance reading show only call and token counts with credits marked "Pending". Probe and free-model requests get zero allocation; balance drops that cannot be matched to plugin requests are listed separately as unattributed spend.',
  'creditUsage.convConversations': 'Conversations',
  'creditUsage.convTurns': 'Model calls',
  'creditUsage.convSettledCredits': 'Settled allocated credits',
  'creditUsage.convUnattributed': 'Unattributed spend',
  'creditUsage.convUnattributedHint': 'Balance drops in this window not matched to plugin requests (e.g. external clients).',
  'creditUsage.convPendingSummary': '{count} recent call(s) awaiting the next balance reading to settle',
  'creditUsage.convUnassigned': 'Non-conversation direct requests',
  'creditUsage.convPending': 'Pending',
  'creditUsage.convTurnsCount': '{count} call(s)',
  'creditUsage.convTokens': 'in {input} / out {output}',
  'creditUsage.convRecentAt': 'Last {time}',
  'creditUsage.convCreditsLabel': 'Allocated credits',
  'creditUsage.convEmpty': 'No model calls in this period yet. Start a conversation and credits appear here once balance readings pair with them.',
  'creditUsage.convCustomNote': 'Custom range filters recent conversation calls by local dates; unattributed spend is only shown for whole preset windows.',
  'nav.panel': 'Qoder',
  'nav.back': 'Back to conversation',
  'row.quotaExhaustedTitle': 'Upstream reported quota exhausted',
  'row.quotaExhaustedDetail': 'Last seen at {time} (business code {code}). Per-account detail lives in the pool table when the pool is on; this notice is the only surface when it is off.',
  'composer.pointsCn': 'QD CN',
  'composer.pointsGlobal': 'QD AI',
  'composer.panelTitleCn': 'QD CN credits',
  'composer.panelTitleGlobal': 'QD AI credits',
  'composer.account': 'Account',
  // 悬停/读屏明细：合计（基础 + 加量 + 计入合计的专属积分）、逐积分桶、到期与
  // 专属积分逐条。数字旁边不再常驻组成行。
  'composer.creditTotal': 'Total {amount}',
  'composer.creditNotCounted': ' (not counted)',
  'composer.creditBaseExpiryAt': 'Base credits refresh with the plan period on {at}',
  'composer.creditBaseExpirySoon': 'Base credits reset with the plan {left} ({at})',
  'composer.creditBaseExpiryPast': 'The plan period for base credits ended on {at}; waiting on upstream refresh',
  'composer.creditBaseExpiryUnknown': 'Base credit expiry: unknown (not reported upstream)',
  'composer.dedicatedFallbackTitle': 'Dedicated credits',
  'composer.creditDedicatedExpires': 'valid until {at}',
  'composer.creditDedicatedExpiryUnknown': 'expiry unknown',
  'composer.creditRemain': '{amount} left',
  'composer.creditCapacity': 'of {amount}',
  // 积分桶标签（bucket 名 base/addon/org 来自宿主 `creditsOf`，是稳定键）。
  'composer.packageBase': 'Base',
  'composer.packageAddon': 'Add-on',
  'composer.packageOrg': 'Org',
  'composer.packageOther': 'Other credits',
  'composer.credits': 'Credits',
  'composer.switchTo': 'Switch to {account}',
  'composer.noAccounts': 'No account in this region',
  'composer.signedOut': 'Not signed in',
  'composer.loading': 'Loading balances…',
  'composer.loadFailed': 'Could not load balances.',
  'composer.retry': 'Retry',
  'composer.openSettings': 'Settings',
  'composer.openSettingsHint': 'Open Settings → Qoder (account pool, model catalog, diagnostics)',
  // Two verbs, two prices. The header's reload re-reads usage and balances and
  // spends nothing. The paid action lives beside its persistent note naming the
  // model, account count and cost; it asks for confirmation when it is billable
  // or the probe size is enlarged. An old 「Refresh」 label hid a probe batch
  // behind a word that reads as a free re-read.
  'composer.reload': 'Reload balances',
  'composer.reloading': 'Reloading…',
  'composer.reloadHint': 'Read usage and account balances again without sending test requests. Does not spend credits.',
  'composer.retest': 'Retest accounts',
  'composer.retesting': 'Retesting…',
  'composer.retestHint': 'Send one real test request to every selected pool account. Spends credits and can take up to a minute.',
  'composer.retestSummaryFreeAuto': 'Auto-selected free model {model}: retest {count} account(s) at no credit cost.',
  'composer.retestSummaryFree': 'Free model {model}: retest {count} account(s) at no credit cost.',
  'composer.retestSummaryPaid': 'Paid model {model}: retest {count} account(s), spending credits.',
  'composer.retestLargeProbe': 'Test request enlarged to {tokens}K tokens (default {default}K) — slower and more likely to hit limits.',
  'composer.retestNoMembers': 'No pool members selected — nothing to retest.',
  'composer.retestNoTarget': 'No test model available — retesting is unavailable.',
  'composer.retestConfirmTitle': 'Confirm account retest',
  'composer.retestConfirmBody': 'Retest {count} account(s) with {model}. {reason}',
  'composer.retestConfirmReasonPaid': 'This sends real requests and spends credits.',
  'composer.retestConfirmReasonLarge': 'The test request is enlarged to {tokens}K tokens (default {default}K): slower and more likely to hit limits.',
  'composer.retestConfirmReasonPaidLarge': 'This sends real requests and spends credits; the enlarged {tokens}K request (default {default}K) is slower and more likely to hit limits.',
  'composer.retestConfirm': 'Confirm retest',
  'composer.retestConfirmCancel': 'Cancel',
  'composer.retestFailed': 'Could not retest the accounts',
  'composer.refreshFailed': 'Could not refresh credits',
  'composer.creditsUnavailable': 'Could not read account balances',
  'composer.lastRefresh': 'Last refreshed',
  'composer.dataStale': 'not updated',
  // 第二行的「当前选用」提示：能用的号本来就是绿点，哪一个是它靠这行字说。
  'composer.currentPick': 'In use',
  // 胶囊悬停：这个数字是**哪个号**的。池接管时胶囊与「选中」不是同一个号，
  // 不说清就会读成「我还有 773」而面板说在用 100 的那个（issue 截图的同款困惑）。
  'composer.billingAccount': 'Balance of the account billing right now: {name}',
  'composer.panelTitle': 'Qoder credits',
  // 机器读的一条：卡片用它问「宿主现在按哪种语言渲染」，好去上游的中英文案里挑
  // 对的那一条（见 `promo-badge.ts` 的 `hostLanguage`）。人不会看到它。
  'promo.locale': 'en',
} as const

export type QoderSettingsKey = keyof typeof en

export const zh: Record<QoderSettingsKey, string> = {
  'row.title': `接入使用 Qoder（通义灵码）积分与模型（${QODER_PACKAGE_NAME}）`,
  'row.desc': '在 DSH 中使用 Qoder（通义灵码 国内/国际）模型并随时查看剩余积分；国内版与国际版是两个独立供应商（qoder / qoder-global），各有自己的 PAT 与账号，可同时使用。',
  'row.expand': '展开',
  'row.collapse': '收起',

  // ---- 设置页（settings.section）----
  // 导航标签同时是 composer 那颗「设置」按钮在 DOM 里要找的锚点
  // （见 `settings-jump.ts`）：外壳渲染的就是这个键的值，而两个语种都在本仓库里，
  // 所以「找的」与「注册的」不可能漂移。
  'section.label': 'Qoder',
  'section.title': 'Qoder（通义灵码）账号、积分与模型',
  'row.tabCn': '国内版',
  'row.tabGlobal': '国际版',
  'row.tabHint': '每个 tab 是一个独立供应商（qoder / qoder-global），各有自己的 PAT、账号、积分与模型。两边同时生效：不同会话可各选一边，一侧的改动不影响另一侧。',
  'row.tabSwitchHint': '取消勾选即关闭该供应商：它的模型不再出现在 DSH 模型选择器里；PAT、账号、积分与模型设置都会保留，重新勾选即恢复。',
  'row.tabSwitchAria': '是否向 DSH 提供{region}供应商',
  'row.tabOffNotice': '该供应商已关闭：它的模型不会提供给 DSH。PAT、账号、积分与模型设置均已保留——勾选上方复选框即可恢复。',

  // ---- 卡片分栏（账号 / 模型 / 诊断） ----
  // 卡片上并着两件互不相干的事：运维账号（谁在服务、剩多少、池里哪几个）与编辑
  // 目录（勾哪些模型、上下文预算、思考档位）。它们连提交语义都不同——账号改动
  // 点一下即生效，目录改动是草稿、要点保存——所以排成一列时，保存按钮离它保存
  // 的东西隔着好几屏。
  'row.panelAccounts': '账号',
  'row.panelModels': '模型',
  'row.panelCapabilities': '能力',
  'row.panelDiag': '诊断',
  'row.panelAria': '卡片分区',
  'row.diagHint': '已为分享脱敏：账号名只留首字符，令牌、邮箱与本机主目录路径已隐藏。可复制下方脱敏诊断；粘贴前仍请再检查一次。',
  'row.diagCopy': '复制脱敏诊断',
  'row.diagCopied': '已复制脱敏诊断。',
  'row.diagCopyFailed': '复制失败，请手动选择文本。',
  'row.diagRegion': '区域',
  'row.diagDomain': '上游域名',
  'row.diagAccount': '当前服务账号',
  'row.diagSource': '凭据来源',
  'row.diagCreditsAt': '积分读取于',
  'row.diagCatalog': '目录中的模型',
  'row.diagEnabled': '已启用的模型',
  'row.diagPool': '账号池',
  'row.diagPoolOn': '{count} 个账号',
  'row.diagPoolOff': '关闭',
  'row.diagFailures': '最近一次失败',
  'row.diagNoFailures': '没有报错。',

  // ---- PAT / 账号列表 ----
  'row.patLabel': 'PAT（Personal Access Token）',
  'row.patPlaceholder': 'pt-… 粘贴到这里；留空则读环境变量',
  'row.patHint': '只在本地保存到插件配置。优先于环境变量。',
  'row.patEnvHint': '也可设置环境变量 {var}',
  'row.accountsHint': '本区域生效的账号，从设置中的 PAT、环境变量 PAT 与插件保险库中选择。',
  'row.accountSelectLabel': '生效账号',
  'row.accountSelectAuto': '自动 —— 设置 → 环境变量 → 保险库',
  'row.accountSelectAria': '选择哪个账号服务本区域',
  'row.accountsScanning': '正在读取…',
  'row.accountsLoading': '正在加载账号…',
  'row.onboardingTitle': '连接第一个 Qoder 账号',
  'row.onboardingIntro': '添加 Qoder 个人访问令牌（PAT）。验证通过后，这个区域的模型与积分会显示出来。',
  'row.onboardingStepPat': '在 Qoder 控制台创建一个 PAT。',
  'row.onboardingStepPaste': '粘贴到下方「添加 PAT」；国内版与国际版账号分属不同 tab。',
  'row.onboardingStepModels': '刷新模型目录，再勾选要用的模型。',
  'row.onboardingCta': '添加 PAT',
  'row.usageReadFailed': '读取该区域失败：{message}',
  'row.retry': '重试',
  'row.accountSourceSettings': '设置 PAT',
  'row.accountSourceEnv': '环境变量 PAT',
  'row.accountSourceVault': '保险库',
  'row.accountUnnamed': '未命名账号',
  'row.accountRemoving': '正在删除账号…',
  'row.accountsWriteFailed': '账号改动未保存：{message}',
  'row.selectionLostHint': '已保存的账号已不在可用的 PAT 之中。',
  'row.selectionLostMessage': '该区域保存的账号已不在可用的 PAT 来源（设置 / 环境变量 / 保险库）中。请在上方重新选择一个当前账号；仅添加新 PAT 并不会单独修复这个丢失的选择。',

  // ---- 凭据被拒 ----
  'row.credentialRejectedTitle': 'Qoder 拒绝了这个账号的 PAT',
  'row.credentialRejectedIntro': '「{accountName}」的 PAT 已不被 Qoder 接受，因此这里的积分与测试都不可用。重新添加同一个 PAT 没有意义——当前实际适用的是：',
  'row.credentialRejectedSwitch': '本区域另一个账号「{accountName}」刚刚实测可用，切换到它即可恢复；若你还没有它的 PAT，请先添加。',
  'row.credentialRejectedSwitchAction': '切换到「{accountName}」',
  'row.credentialRejectedRelogin': '本区域没有其他可切换的账号。请为本区域添加一个有效的 PAT。',
  'row.credentialRejectedChoose': '本区域还有其他账号，但刚才都没能通过上游校验。可以在上方切换一个试试；如果都不行，请添加一个全新的 PAT。',

  // ---- 导出 / 导入 ----
  'row.transferTitle': '导出 / 导入账号',
  'row.transferHint': '用 JSON 文件在电脑之间迁移 PAT 账号。文件里是账号凭据——请妥善保管。',
  'row.transferExport': '导出账号',
  'row.transferExporting': '正在导出…',
  'row.transferExportPick': '选择要导出的账号（共 {total} 个）：',
  'row.transferExportWarning': '下载的文件包含明文 PAT 凭据，等同于账号钥匙。请勿分享、上传网盘或提交到仓库，用完请删除。',
  'row.transferExportConfirm': '导出 {count} 个账号',
  'row.transferExported': '已导出 {count} 个账号到 {fileName}。',
  'row.transferImport': '导入账号',
  'row.transferImporting': '正在导入…',
  'row.transferPreviewing': '正在读取文件…',
  'row.transferPreviewTotal': '文件中共 {total} 个账号——不需要的请取消勾选。导入会覆盖这里已存储的同名账号。',
  'row.transferImportConfirm': '导入 {count} 个账号',
  'row.transferImported': '已导入 {imported} 个账号；跳过 {skipped} 个（缺 token，或属于另一个区域）。',
  'row.transferEntryUnknown': '未知账号',
  'row.transferNoToken': '此记录没有 token',
  'row.transferCancel': '取消',
  'row.transferError': '传输失败：{message}',
  'row.transferNoSelection': '没有勾选任何账号。',
  'row.transferCountMismatch': '宿主只返回了选中的 {selected} 个账号中的 {returned} 个。',
  'row.transferOtherRegion': '其他区域，不会导入',

  // ---- 添加 PAT ----
  'row.addAccountTitle': '添加一个 PAT',
  'row.addAccountPatLabel': 'Qoder PAT（个人访问令牌）',
  'row.addAccountNameLabel': '账号显示名称（可选）',
  'row.addAccountStart': '添加 PAT',
  'row.addAccountPlaceholder': '在此粘贴一个 Qoder PAT（pt-…）',
  'row.addAccountNameHint': '可选显示名（验证通过的 token 会自动取一个）',
  'row.addAccountPatHint': '登录网页 {domain} → 服务集成 → 新建令牌（另一个区域域名不同）',
  'row.addAccountValidating': '正在验证…',
  'row.addAccountDone': '已添加「{accountName}」，它现在为这个区域服务。',
  'row.addAccountError': '无法添加此 PAT：{message}',
  'row.addAccountInvalid': '这不是 PAT 的格式（期望 pt-…）。',
  'row.addAccountTouchedOnce': '会用区域网关验证该 token，通过后账号会出现在上方。',
  'row.addAccountDialogClose': '关闭',

  // ---- 共用缓冲遮罩 ----
  'row.veilHintList': '完成后列表会立即刷新。',
  'row.addAccountSyncing': '正在添加账号…',

  // ---- 积分 ----
  'row.creditsError': '积分查询失败：{message}',
  'row.usageTitle': '额度',
  'row.usageUnavailable': '额度暂不可用（未配置 PAT，或上游未响应）。',
  // ---- 活动 ----
  'row.campaignsTitle': '活动',
  'row.campaignsEmpty': '当前没有活动。',
  'row.campaignsLoading': '正在加载活动…',
  'row.campaignsError': '活动信息暂不可用：{message}',
  'row.campaignsNoCredential': '尚未配置凭据——请在账号池添加一个 PAT 后即可加载活动。',
  'row.campaignUntitled': '未命名活动',
  'row.campaignDetails': '查看详情',
  'row.campaignClaimable': '可领取',
  'row.campaignClaimed': '已领取',
  'row.usageBucketBase': '基础额度',
  'row.usageBucketAddon': '附加额度',
  'row.usageBucketOrg': '组织额度',
  'row.usageUsed': '已用',
  'row.usageTotal': '总量',
  'row.usageExpiresAt': '{at} 到期',
  'row.usageExpired': '已到期',
  'row.refreshUsage': '刷新额度',
  'row.refreshingUsage': '正在刷新额度…',

  // ---- 模型 ----
  'row.modelsTitle': '模型',
  'row.modelsSummary': '已启用 {count} 个',
  'row.modelsDirty': '有未保存的修改',
  'row.modelsRefresh': '从 Qoder 刷新',
  'row.modelsRefreshing': '正在刷新模型…',
  'row.discard': '放弃修改',
  'row.save': '保存',
  'row.saving': '保存中…',
  'row.saveError': '保存失败：{message}',
  'row.saveContentionHint': '（该文件被占用，写入被拒——Windows 上通常是杀毒软件、OneDrive 这类同步盘，或正打开该文件的编辑器。请先关闭占用者再保存一次；你的改动仍然还在。）',
  'row.modelContext': '最大上下文 {context}',
  'row.contextBudget': '上下文',
  'row.modelOutput': '最大输出 {output}',
  'row.modelReasoningLabel': '思考强度',
  'row.modelReasoningFollowUpstream': '跟随上游默认',
  'row.modelReasoningFollowUpstreamNamed': '{effort}（上游默认）',

  'row.modelMultimodal': '多模态',
  'row.modelFree': '免费',
  // 见 en 侧同名注释：上游只给 `is_free` 布尔量，这句解释由插件自己写。
  'row.modelFreeHint': '倍率为 0，不消耗积分',
  // 窗口外灰显时的悬停前缀，见 en 侧同名注释。
  'row.promoPending': '当前未生效，{start} 起生效',
  // 见 en 侧同名注释：显示的是活动实际价时补一句基准价（issue #41）。
  'row.ratePromoHint': '活动价，基准价 x{base}',
  'row.modelEnabledAria': '在模型选择器中启用 {model}',
  'row.modelImageAria': '为 {model} 启用图片输入',
  'row.modelOffAria': '为 {model} 提供关闭思考档位',
  'row.modelReasoningAria': '{model} 的思考强度',
  'row.modelContextAria': '{model} 的上下文预算',
  'row.modelProbeAria': '测试 {model}',
  'row.modelImage': '图片',
  'row.modelImageText': '厂商文档标注该模型为纯文本，不接收图片输入',
  'row.modelImageUnverified': '该模型的原生多模态能力未经核实；除非你确定它能读图，否则请保持关闭',
  'row.modelOff': '可关闭思考',
  'row.modelOffHint': '为这个模型提供「关闭思考」档位',
  'row.modelFallback': '内置目录（上游暂不可达）',
  'row.modelNoProbe': '测试',
  'row.modelUnknown': '未知',
  'row.modelCapabilityPending': '仅展示 Qoder 接口明确公布的模型能力。',
  'row.probe': '测试',
  'row.probing': '测试中…',
  'row.probeHint': '对该模型发一条真实聊天请求，报告它现在能不能用。会消耗少量额度，且一次只测一个模型。',
  'row.probeOk': '✓ 可用',
  'row.probeOkMs': '✓ 可用（{ms}）',
  'row.probeRateLimitedUnknown': '✗ 被限流 · 上游未给出何时恢复',
  'row.probeRateLimitedAt': '✗ 被限流 · {at} 之后可再用',
  // 「用量已达上限」而不是「积分不足」：这一档收的是整个配额族（官方码表 110
  // 当日次数用尽 / 113 配额耗尽 / 115-119 Credits 耗尽 / 122 Billing Group 上限）。
  // 实测 110 那个账号**还有 500 积分**、`isQuotaExceeded: false` —— 说「积分不足」
  // 是第二句自相矛盾的话（本轮刚为第一句发过 0.4.1）。恢复时刻也可能来自上游
  // 的重置句子而非积分包到期，所以 {at} 不带「积分包」这个限定。
  'row.probeOutOfCreditUnknown': '✗ 用量已达上限 · 上游未给出何时恢复',
  'row.probeOutOfCreditAt': '✗ 用量已达上限 · {at} 恢复',
  'row.probeCredentialRejected': '✗ Qoder 拒绝了这个账号的 PAT——请添加新 PAT 或换一个账号',
  'row.probePolicyRejected': '✗ Qoder 服务端按内容策略拒绝了这次请求——重新添加 PAT 无效',
  'row.probeNotFound': '✗ 上游不认识这个模型',
  // 排队**不是**「连不上上游」（issue #26）：上游明说服务是好的、只是这个模型
  // 在排队。说清「等多久」与「排在第几位」—— 用户看到红色的「连不上上游」
  // 会以为账号坏了、要求换 PAT。
  'row.probeQueuedUnknown': '✗ 上游排队中 · 上游未给出何时恢复',
  'row.probeQueuedAt': '✗ 上游排队中 · {at} 之后可再用',
  'row.probeQueuedCount': '前面还有 {count} 个',
  'row.probeUnavailable': '✗ 连不上上游——上游没有给出可用答复',
  'row.probeFailed': '✗ 测试失败',
  'row.probeFailedStatus': '✗ 测试失败（HTTP {status}）',
  'row.probeError': '无法执行测试：{message}',
  'row.cheer': '鼓励一下',
  'row.docsHint': '如何创建 PAT？',

  // ---- 账号池 ----
  'row.poolTitle': '账号池',
  'row.poolNoCandidate': '账号池里目前没有可用的账号。',
  // 用「用量已达上限」而不是「积分耗尽」，与 `poolExcludedOutOfCredit` 芯片同一
  // 口径：这档收的是整个配额族（含官方 110 当日次数用尽），而实测那个账号
  // **还有 500 积分** —— 一句话里两个说法会当面对撞。
  'row.poolNoCandidateHint': '成员要么在限流冷却中、要么用量已达上限、要么上游排队中、要么凭据被拒、要么上游无响应。限流、用量上限、上游排队与瞬时故障都会自动回池——按上游给出的恢复时间，没给时间就按 30 分钟兜底，不需要你操作；只有「凭据被拒」需要换一个新 PAT。',
  'row.poolEmptyHint': '这个区域还没有账号。用上面的「添加 PAT」粘贴一个，或用「导出 / 导入账号」把别的机器上的账号搬过来 —— 账号池、模型测试与每日签到都需要至少一个账号。',
  'row.poolTestAll': '测试勾选的账号',
  'row.poolCheckinAll': '签到勾选的账号',
  'row.poolCheckingIn': '签到中…',
  'row.poolLogCheckinStart': '开始为 {count} 个账号签到',
  'row.poolLogCheckinClaimed': '{accountName}：已领取',
  'row.poolLogCheckinClaimedAmount': '{accountName}：已领取 {credit} Credits',
  'row.poolLogCheckinAlready': '{accountName}：今天已领过',
  'row.poolLogCheckinFailed': '{accountName}：签到失败 — {message}',
  'row.poolLogCheckinDone': '签到完成',
  'row.poolTesting': '测试中…',
  'row.poolBusyHint': '正在逐个账号执行…',
  'row.poolSaveBeforeBatch': '请先保存或放弃账号池的未保存修改，再签到或测试。',
  'row.poolTargetAuto': '自动',
  'row.poolTargetFree': '自动选中的免费模型：{model}',
  'row.poolTargetPreferred': '你指定的模型：{model}',
  'row.poolTargetCurrentPreferred': '当前：{model}（你指定）。',
  'row.poolTargetCurrentFree': '当前：{model}（自动挑选的免费模型）。',
  'row.poolTargetNone': '本区域没有可用来测试的倍率为 0 的免费模型。',
  'row.poolRank': '第 {rank} 位',
  'row.poolRankAuto': '自动排序',
  'row.poolRankHint': '这个顺序是你手动排的。请求会优先发给排在前面且可用的账号。',
  'row.poolRankExcluded': '第 {rank} 位 · 暂不参与',
  'row.poolRankExcludedHint': '你把它排在了这个位置，但它此刻被排除，所以排在所有可用账号之后，直到恢复。',
  'row.poolRankAutoHint': '还没有手动排序：池会先花临期积分，再按余额多寡选号。用 ↑/↓ 自己指定顺序。',
  'row.poolMoveUp': '提高优先级',
  'row.poolMoveDown': '降低优先级',
  'row.poolMoveAria': '{accountName} 的优先级顺序',
  'row.poolTargetNoneHint': '这有两种原因，且都不是账号的问题：要么本区域的倍率还没刷出来（去「模型」区刷新一次目录），要么本区域此刻确实一个倍率为 0 的模型都没有。「已启用模型」在这里不影响任何事 —— 勾选只决定 DSH 的选择器里列哪些，不决定能测哪些。为了不让你在不知情的情况下花掉积分，在免费模型可用之前测试会保持关闭；你也可以自己指定一个目标模型。',
  'row.poolTargetStale': '你保存的目标模型已不在目录中：{model}',
  'row.poolTargetStaleHint': '本区域的模型目录已变化，不再包含这个模型，因此测试被停用。请改选一个目标模型，或切回自动。',
  'row.poolTargetStaleClear': '切回自动',
  'row.poolTargetStaleShort': '目标模型已失效',
  'row.poolTargetNoneShort': '无免费模型',
  'row.poolColumnAccount': '账号',
  'row.poolColumnCredits': '积分',
  'row.poolColumnProbe': '状态',
  'row.poolColumnCheckin': '签到',
  'row.poolCheckedIn': '已签到',
  'row.poolNotCheckedIn': '未签到',
  'row.poolCheckinUnknown': '—',
  // 倒计时是**上游给的**下一窗开窗时刻（活动行的 `endAt`），不是本地猜的：每日活动
  // 窗是 10:00 → 次日 09:59（UTC+8），也就是 Qoder 网页上显示的那个数。
  //
  // **措辞必须点明这个数字是什么**（用户实拍：「已签到 · 00:39:22 后刷新」）。
  // 「后刷新」字面说的是这一行数据什么时候更新，而数字其实是**什么时候可以再签** ——
  // 两者混在一格，读起来就成了「已经签完了，却又 39 分钟后刷新」，自相矛盾。
  'row.poolCheckinNext': '{countdown} 后可再签到',
  'row.poolCheckinNextHint': '这一窗已经签到过了。这个数字是下一窗什么时候开（到点就能再签），与 Qoder 网页上的倒计时是同一个数 —— 不是「这一行多久刷新」。',
  // 到点之后**不再重复「已签到」**：那是上一窗的状态，而此刻下一窗已经开了。
  // 两者并排（「已签到 · 现在可以签到」）就是一句自相矛盾的话。
  'row.poolCheckinDue': '现在可以签到',
  'row.poolCheckinDueHint': '下一窗已经开了，这个账号现在可以再签。「已签到」说的是上一窗，所以这里不再重复它。',
  'row.poolNeverTested': '未测试',
  'row.poolTestedAt': '测试于 {at}',
  'row.poolExcludedRateLimited': '被限流',
  // 与 `probeOutOfCredit*` 同一理由：这一档收的是整个配额族，实测 110 的账号
  // 还有 500 积分 —— 芯片说「积分耗尽」会与同一行的积分数字当面对撞。
  'row.poolExcludedOutOfCredit': '用量已达上限',
  'row.poolExcludedRejected': '被拒绝',
  'row.poolExcludedQueued': '上游排队中',
  'row.poolExcludedUnusable': '不可用',
  'row.poolRetryUnknown': '上游未给出何时恢复',
  // 兜底节奏那一档（issue #32）：上游与快照都没给时刻，池子在按自己的节奏重试。
  // 说「节奏」而不是「恢复时刻」——后者是上游的事实，我们手里没有。
  'row.poolRetryFallback': '每 30 分钟自动重试一次',
  // 原因行尾的解禁提示：「被限流 · 约 12 分钟后解禁」。
  // 用相对时长而不是绝对时刻 —— 读者要的是「还要等多久」。
  'row.unlockSuffix': '{when}解禁',
  // 推算出来的时刻要标明来源（issue #32）：这是按签到快照的当日额度窗口推的，
  // 不是上游在这条失败报文里说的。
  'row.unlockSuffixWindow': '{when}解禁（按今日额度窗口推算）',
  'row.remainingImminent': '即将恢复',
  'row.remainingMinutes': '约 {count} 分钟后',
  'row.remainingHours': '约 {count} 小时后',
  'row.remainingDays': '约 {count} 天后',
  'row.poolProbeJustNow': '刚刚',
  'row.poolProbeMinutesAgo': '{count} 分钟前',
  'row.poolProbeHoursAgo': '{count} 小时前',
  'row.poolProbeDaysAgo': '{count} 天前',
  'row.poolProbeSourceTest': '测得',
  'row.poolProbeSourceLive': '聊天撞上',
  'row.poolProbeSourceUnknown': '来源未知',
  'row.poolProbeOtherModel': '针对 {model} 测得',
  'row.poolProbeOtherModelHint': '这条结论是针对另一个模型的，对当前选中的模型不作数。Qoder 按模型限流，同一个账号可能在一个模型上正常、在另一个上被限。',
  'row.poolEnabled': '启用账号池',
  'row.poolEnabledHint': '开启：由账号池为每次请求挑号，失败就换下一个。关闭：你选的账号服务每一次请求，失败如实报错。',
  'row.poolModeAuto': '自动挑号',
  'row.poolModeManual': '手动选号',
  'row.poolAutoCheckin': '每天自动签到',
  'row.poolAutoCheckinHint': '开启：后台为池成员每天领一次签到，先读活动状态，今天已领过的不会再领。关闭：只有点按钮才签到。错过一窗就是白丢一份。',
  'row.poolAutoCheckinToday': '今日：已签 {done} / {total}',
  'row.poolAutoCheckinDone': '今日：{total} 个全部已签',
  'row.poolAutoCheckinPending': '待重试 {count} 个',
  'row.poolAutoCheckinFailed': '上次尝试失败：{message}',
  'row.poolManualAccountLabel': '使用哪个账号',
  'row.poolManualAccountNone': '当前没有生效的账号',
  'row.poolTargetLabel': '测试用模型（全池统一）',
  'row.poolTargetHint': '全池共用这一个模型，测试就是拿它逐个去测。「自动」会从本区域目录里挑一个倍率为 0 的免费模型，多个候选取上下文窗口最大的；手动指定优先于自动。',
  'row.poolTargetAutoOption': '自动 —— 挑一个免费模型',
  'row.poolTargetStaleOption': '已保存的目标已下架：{model}',
  'row.poolProbeSizeLabel': '测试请求体积',
  'row.poolProbeSizeHint': '测试时发送多少文本。体积越大测得越准，但每次测试消耗的额度也越多。',
  'row.poolProbeSizeDefault': '默认（2.5 万）',
  'row.poolProbeSizeOption': '{tokens} 万 token',
  'row.poolSaved': '保存',
  'row.poolSaving': '保存中…',
  'row.poolSaveFailed': '保存失败：{message}',
  'row.poolSavedStaleRefresh': '已保存，但面板未能重新读取。设置已写入；下次刷新后会显示。',
  'row.poolDiscard': '放弃修改',
  'row.poolDirty': '● 有未保存的修改',
  'row.poolLogTitle': '活动记录',
  'row.poolLogClear': '清空',
  'row.poolLogEmpty': '尚无活动。测试与账号切换都会记录在这里。',
  'row.poolLogTestStart': '开始测试 {count} 个账号 × {model}',
  'row.poolLogTestRow': '{accountName}：{outcome}',
  'row.poolLogTestDone': '测试完成，已重新计算候选账号',
  'row.poolLogTestRowMalformed': '{accountName}：Host 未返回该账号的结果',
  'row.poolLogBatchFailed': '批量操作失败 —— 没有执行：{message}',
  // 同英文侧：这一行没结果 ≠ 整批没有目标。
  'row.poolLogTestNoneRan': '没有测任何账号：本池勾选的账号当前都没有可用的 PAT。',
  'row.poolMembersTitle': '本池包含的账号',
  'row.poolMembersHint': '只有勾选的账号参与轮换、签到与测试。',
  'row.poolSelectAll': '全选',
  'row.poolSelectNone': '全不选',
  'row.poolSelectedCount': '已选 {count} / {total}',
  'row.poolNoneSelectedHint': '勾选至少一个账号，才能签到与测试。',
  'row.poolSelectAria': '把 {accountName} 加入本区域的账号池',
  'row.poolCurrentBadge': '当前使用',
  'row.poolCurrentHeader': '当前使用：{account}',
  // 接管态的标题芯片（池开着、选中号被排除时，current 落在接管者身上）。
  // 用户实拍曾见「当前使用」与「用量已达上限」并存 —— 方向要说清楚：每个
  // 请求仍先打给选中号，首字节前被拒才由这个号接管并计费。两个事实必须一起
  // 出现，否则「当前使用」读起来像撒谎。
  'row.poolCurrentHeaderFailover': '当前使用：{account}（为被排除的选中号接管）',
  'row.poolCurrentBadgeFailover': '接管中',
  'row.poolCurrentHintFailover': '池已开启，且你选中的账号此刻被排除：每个请求仍先发给选中号，它在首字节前被拒绝时才由这个账号接管并计费。所以这一行标「当前使用」、选中号那行写「用量已达上限」——两句话都对。',
  'row.poolCurrentHintSelected': '区域手动选中的就是这个账号，请求直接发给它。',
  'row.poolCurrentHeaderUnavailable': '当前没有可用的账号',
  'row.poolCurrentHintUnavailable': '这个池里的成员全都被挡在门外（限流、积分耗尽、凭据被拒，或者模型正忙）——包括你保存的那个选择。所以没有一行标「当前使用」：此刻没有任何账号在服务，下一个请求会直接失败而不是记在谁头上。冷却时间一到会自动恢复。',
  'row.poolNotMember': '未入池',
  'row.poolServingOutside': '「{account}」正在使用，但不在这个池里：轮换不会挑它，批量签到与测试也不会动它。',
  'row.poolUnsavedMembers': '勾选已改动 —— 保存后生效',
  'row.poolRowTest': '测试',
  'row.poolRowDelete': '删除',
  'row.poolRowDeleteHint': '彻底删除这个账号：它的 PAT 会被抹掉，并自动退出账号池与该区域的选择。如果只想让它不参与轮换，取消勾选并保存即可。',
  'row.poolRowDeleteAria': '删除账号 {accountName}',
  'row.poolDeleteConfirm': '彻底删除 {accountName}？它保存的 PAT 会被抹掉，找不回来。',
  'row.poolDeleteConfirmAria': '确认删除 {accountName}',
  'row.poolDeleteConfirmYes': '彻底删除',
  'row.poolDeleteCancel': '保留',
  'row.poolRowDeleting': '正在删除账号…',
  'row.poolRowRemoved': '{accountName}：已删除，保存的 PAT 一并抹掉。',
  'row.poolErrNotDeletable': '这个账号的 PAT 不是本插件存的（来自应用设置或环境变量），由插件之外管理。请到那里删除。',
  'row.poolErrUnavailable': '本版本没有可用的账号池（或其批量接口缺失）。请重启应用；若仍不行，插件可能需要重新安装。',
  'row.poolErrFailed': '批量操作在宿主侧失败：{message}',
  'row.poolErrHttp': '批量操作被拒绝（HTTP {status}）。请确认插件是最新版本后重试。',
  'row.poolErrNoMembers': '本池没有勾选任何账号，批量操作没有可执行对象。请至少勾选一个账号并保存。',
  'row.poolErrNoLiveMembers': '本池勾选的账号当前都没有可用的 PAT，批量操作没有可执行对象。',
  'row.poolErrNoFreeModel': '本区域没有可用的免费（倍率为 0）模型。请先刷新模型目录，或自己指定一个目标模型。',
  'row.poolErrNoCheckin': '本区域没有每日签到 —— 这里不提供该操作。',
  'row.poolErrStaleModel': '目标模型已不在本区域目录中。请改选一个，或切回自动。',
  // 405 且响应体为空或不可解析时，说明不是本插件拒绝该方法，而是宿主 HTTP 层
  // 在为一个从未注册的路由作答——即宿主进程仍在跑更旧的构建。修复方式是重启应用，
  // 而不是重装或升级本插件。（对应 workbuddy 对 #86 的修复，否则会误导用户
  // "请确认插件是最新版本"，而插件其实已经是最新的。）
  'row.poolErrRouteMissing': '批量接口返回 405 且响应体为空。这是宿主进程在为一个从未注册的路由作答——请重启应用；不要重装或升级本插件。',
  'row.requestFailed': '请求失败',
  'row.requestFailedHint': '刷新失败——下方为上次加载的数据：{message}',

  // ---- 对话框积分 ----
  'row.showCreditsCn': '在对话框显示 QD CN 积分',
  'row.showCreditsGlobal': '在对话框显示 QD AI 积分',
  'row.showCreditsCnHint': '在对话输入框工具栏显示国内版（QD CN）剩余额度，仅当本会话使用 CN 模型时出现。点击可看各账号余额并手动刷新（每 5 分钟也会自动刷新）。',
  'row.showCreditsGlobalHint': '在对话输入框工具栏显示国际版（QD AI）剩余额度，仅当本会话使用国际版模型时出现。点击可看各账号余额并手动刷新（每 5 分钟也会自动刷新）。',
  // ---- 活动区显示开关 ----
  'row.showCampaigns': '显示活动',
  'row.showCampaignsHint': '在这个区域显示上游下发的活动（每日签到额度与限时活动公告），位置在 tab 栏之上。只读——签到仍在账号池里操作。关掉之后这一页直接从 tab 栏开始，其余功能不受影响。',
  'row.showCreditsCnDesc': '在输入框工具栏显示可点击读数（选中国内版模型时出现）：「QD CN · 余额」。读数位置在下一行。',
  'row.showCreditsGlobalDesc': '在输入框工具栏显示可点击读数（选中全球版模型时出现）：「QD AI · 套餐」。读数位置在下一行。',
  'row.creditPositionLabel': '显示位置',
  'row.creditPositionAria': '{region} 积分读数的位置',
  'row.creditPositionComposer': '输入框工具栏',
  'row.creditPositionStats': '输入框下方',
  'row.creditPositionHint': '积分读数放在哪里。「输入框工具栏」位置更近，但那一行是共享的 list 插槽——若另一个插件也把东西停在那里、读数消失，就选「输入框下方」（会话 token 统计旁边那行常驻栏）。',
  'row.sidebarPanelLabel': '在侧边栏显示 Qoder',
  'row.sidebarPanelHint': '在 DSH 侧边栏加一个 Qoder 行，点开就是这一页的整屏版。默认关闭：这一行占的是所有插件共用的全局侧边栏座位，而「设置 → Qoder」本来就能看到同样的内容。点一下即生效，不用保存；页面开着时关掉它，会直接回到对话。',
  'row.sidebarPanelFailed': '侧边栏开关没能保存：{message}',
  'row.pollMinutesLabel': '自动刷新上游',
  'row.pollMinutesHint': '设置页与输入框积分读数多久向上游重读一次（分钟）。两个区域、两个表面共用同一条节奏——它们问的是同一个路由，几乎同时到达的读会被合流成一次上游请求。改完立即生效，不用保存。',
  'row.pollMinutesAria': '上游自动刷新间隔',
  'row.pollMinutesOption': '每 {minutes} 分钟',
  'row.pollMinutesFailed': '刷新间隔没能保存：{message}',
  // ---- 积分消耗估算（按余额差）----
  'creditUsage.title': '积分消耗',
  'creditUsage.hint': '按相邻两次成功读取的余额差估算，不是账单；打开面板或重读余额不会消耗积分，也不会触发模型测试。',
  'creditUsage.readOnlyReload': '重读余额（只读）',
  'creditUsage.reading': '正在读取…',
  'creditUsage.alertsTitle': '积分提醒',
  'creditUsage.alertExpiry': '「{account}」有 {amount} 积分将于 {at} 前到期。',
  'creditUsage.alertLow': '「{account}」余额 {balance} 低于阈值 {threshold}。',
  'creditUsage.currentBalance': '当前余额',
  'creditUsage.knownAccounts': '{count} 个账号有读数',
  'creditUsage.lastGood': '最近成功读数',
  'creditUsage.readFailed': '有账号读取失败，显示的是最近一次成功读数。',
  'creditUsage.rowReadFailed': '最近一次读取失败',
  'creditUsage.periodSpent': '期间消耗（估算）',
  'creditUsage.estimateNote': '按余额差估算',
  'creditUsage.noSamplesInRange': '该周期无采样记录',
  'creditUsage.periodAria': '消耗统计周期',
  'creditUsage.period_today': '今日',
  'creditUsage.period_7d': '近 7 天',
  'creditUsage.period_30d': '近 30 天',
  'creditUsage.period_custom': '自定义',
  'creditUsage.fromDate': '开始日期',
  'creditUsage.toDate': '结束日期',
  'creditUsage.invalidRange': '请选择有效的起止日期。',
  'creditUsage.breakdown': '拆分：已确认消耗 {spent} · 增加 {granted} · 到期 {expired} · 不可归因 {unknown}',
  'creditUsage.gapsNote': '有 {count} 段采样空白超出阈值，空白期间的消耗未计入。',
  'creditUsage.probeOverlap': '部分采样与已知的账号/模型测试时间重叠（真实请求可能消耗积分）；金额未归因给测试。',
  'creditUsage.emptyFirst': '尚无消耗记录。第一次成功读取只建立基线，至少两次成功读数后才会出现消耗统计。',
  'creditUsage.emptyPeriod': '该周期没有采样记录。',
  'creditUsage.colAccount': '账号',
  'creditUsage.colCurrent': '当前',
  'creditUsage.colSpent': '期间消耗',
  'creditUsage.colLastRead': '最近成功读数',
  'creditUsage.rowUnknown': '（不可归因 {amount}）',
  'creditUsage.dailyDetails': '按日明细',
  'creditUsage.colDay': '日期',
  'creditUsage.colSamples': '采样数',
  'creditUsage.alertsConfigTitle': '预警设置',
  'creditUsage.lowBalanceLabel': '低余额阈值（积分，0 = 关闭）',
  'creditUsage.expiryReminderLabel': '临期 3 天提醒',
  'creditUsage.alertsConfigHint': '阈值按每个账号最近一次已知余额判断。临期提醒沿用现有签到批次估算，不代表所有积分包的到期。',
  'creditUsage.saveAlerts': '保存预警设置',
  'creditUsage.savingAlerts': '正在保存…',
  'creditUsage.alertsSaved': '已保存。',
  'creditUsage.saveAlertsFailed': '保存失败：{message}',
  'creditUsage.invalidThreshold': '请输入不小于 0 的整数。',
  'creditUsage.unknownAccount': '未知账号',
  'creditUsage.convTitle': '按对话统计',
  'creditUsage.convHint': '积分按「真实余额减少」分摊到各场对话；尚未等到下一次余额刷新的最新请求只显示次数与 token、积分标为「待结算」。探针与免费模型不摊积分；窗口内未能对应到插件请求的扣减单列为「未归属扣减」。',
  'creditUsage.convConversations': '对话场数',
  'creditUsage.convTurns': '模型调用次数',
  'creditUsage.convSettledCredits': '已结算分摊积分',
  'creditUsage.convUnattributed': '未归属扣减',
  'creditUsage.convUnattributedHint': '窗口内扣减未对应到插件请求（例如外部客户端消耗）。',
  'creditUsage.convPendingSummary': '{count} 次最新调用待余额刷新后结算',
  'creditUsage.convUnassigned': '非对话直连请求',
  'creditUsage.convPending': '待结算',
  'creditUsage.convTurnsCount': '{count} 次调用',
  'creditUsage.convTokens': '输入 {input} / 输出 {output}',
  'creditUsage.convRecentAt': '最近 {time}',
  'creditUsage.convCreditsLabel': '分摊积分',
  'creditUsage.convEmpty': '当前周期内暂无模型调用记录；发起对话并等到下一次余额配对后，这里会显示分摊积分。',
  'creditUsage.convCustomNote': '自定义周期按本地日期从近期对话明细中筛选；未归属扣减仅在预设整周期内统计。',
  'nav.panel': 'Qoder',
  'nav.back': '返回会话',
  'row.quotaExhaustedTitle': '上游报额度耗尽',
  'row.quotaExhaustedDetail': '最近一次 {time}（业务码 {code}）。逐账号明细在账号池表格里（池开着时）；池关着时这里是唯一能看到它的地方。',
  'composer.pointsCn': 'QD CN',
  'composer.pointsGlobal': 'QD AI',
  'composer.panelTitleCn': 'QD CN 积分',
  'composer.panelTitleGlobal': 'QD AI 积分',
  'composer.account': '账号',
  // 见 en 侧同名注释：悬停/读屏明细与积分桶标签。
  'composer.creditTotal': '合计 {amount}',
  'composer.creditNotCounted': '（不计入合计）',
  'composer.creditBaseExpiryAt': '基础积分随套餐周期于 {at} 刷新',
  'composer.creditBaseExpirySoon': '基础积分将于{left}随套餐周期重置（{at}）',
  'composer.creditBaseExpiryPast': '基础积分的套餐周期已于 {at} 结束，等待上游刷新',
  'composer.creditBaseExpiryUnknown': '基础积分到期时间：未知（上游未返回）',
  'composer.dedicatedFallbackTitle': '专属积分',
  'composer.creditDedicatedExpires': '有效期至 {at}',
  'composer.creditDedicatedExpiryUnknown': '有效期未知',
  'composer.creditRemain': '剩余 {amount}',
  'composer.creditCapacity': '共 {amount}',
  'composer.packageBase': '基础积分',
  'composer.packageAddon': '加量积分',
  'composer.packageOrg': '团队积分',
  'composer.packageOther': '其他积分',
  'composer.credits': '积分',
  'composer.switchTo': '切换到 {account}',
  'composer.noAccounts': '该区域暂无账号',
  'composer.signedOut': '未登录',
  'composer.loading': '正在读取余额…',
  'composer.loadFailed': '余额读取失败。',
  'composer.retry': '重试',
  'composer.openSettings': '设置',
  'composer.openSettingsHint': '打开「设置 → Qoder」（账号池、模型目录、诊断）',
  'composer.reload': '重读余额',
  'composer.reloading': '正在重读…',
  'composer.reloadHint': '重新读取积分用量与账号余额，不发送测试请求，不消耗积分。',
  'composer.retest': '重测账号',
  'composer.retesting': '正在重测…',
  'composer.retestHint': '对账号池中已勾选的每个账号发送一次真实测试请求，会消耗积分，最长约一分钟。',
  'composer.retestSummaryFreeAuto': '自动选择免费模型 {model}：重测已勾选的 {count} 个账号，不消耗积分。',
  'composer.retestSummaryFree': '免费模型 {model}：重测已勾选的 {count} 个账号，不消耗积分。',
  'composer.retestSummaryPaid': '付费模型 {model}：重测已勾选的 {count} 个账号，会消耗积分。',
  'composer.retestLargeProbe': '测试请求体积放大到 {tokens}K token（默认 {default}K）——更慢，也更容易触发限流。',
  'composer.retestNoMembers': '账号池未勾选成员，暂无可重测账号。',
  'composer.retestNoTarget': '没有可用的测试模型，无法重测账号。',
  'composer.retestConfirmTitle': '确认重测账号',
  'composer.retestConfirmBody': '将用 {model} 重测 {count} 个账号。{reason}',
  'composer.retestConfirmReasonPaid': '这会发送真实请求并消耗积分。',
  'composer.retestConfirmReasonLarge': '测试请求体积放大到 {tokens}K token（默认 {default}K）：更慢，也更容易触发限流。',
  'composer.retestConfirmReasonPaidLarge': '这会发送真实请求并消耗积分；请求体积放大到 {tokens}K token（默认 {default}K），更慢，也更容易触发限流。',
  'composer.retestConfirm': '确认重测',
  'composer.retestConfirmCancel': '取消',
  'composer.retestFailed': '账号重测失败',
  'composer.refreshFailed': '积分刷新失败',
  'composer.creditsUnavailable': '账号余额读取失败',
  'composer.lastRefresh': '最近刷新',
  'composer.dataStale': '未更新',
  // 第二行的「当前选用」提示：能用的号本来就是绿点，哪一个是它靠这行字说。
  'composer.currentPick': '当前选用',
  // 胶囊悬停：这个数字是**哪个号**的，见 en 侧同名注释。
  'composer.billingAccount': '当前计费的账号：{name}',
  'composer.panelTitle': 'Qoder 积分',
  // 机器读的一条，见 en 侧同名的注释。
  'promo.locale': 'zh-CN',
}

/** Localized copy lookup, with optional interpolation. */
export type Translate = (key: QoderSettingsKey, params?: Record<string, unknown>) => string

/**
 * 卡片文案的语种字典。
 *
 * 宿主 0.2.2-rc.1 把 `locale.register` 的签名从 `Record<BuiltInLocaleId, …>`
 * 加宽成 `Record<BuiltInLocaleId, …> & Record<LocaleId, …>`（`LocaleId = string`），
 * 实参因此必须带 string 索引签名 —— 而那正是 `{ zh, en }` 这种固定接口缺的东西。
 *
 * 索引签名在这里**不降低**键校验：`zh` / `en` 仍是各自完整的
 * `Record<QoderSettingsKey, string>`，缺键、多键照旧是编译错误。它只是允许
 * （而非要求）在双语之外追加 `de` / `ja` 这类新语种 —— 宿主 0.2.2 一次加了
 * de / es / fr / ja / pt / ru 六种，缺的语种按英文兜底，所以双语仍然合法。
 */
export interface QoderLocale {
  zh: Record<QoderSettingsKey, string>
  en: Record<QoderSettingsKey, string>
  [language: string]: Record<QoderSettingsKey, string>
}
export const qoderLocales: QoderLocale = { zh, en }

/** 模板字符串渲染（{var} → value）。 */
export function render(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? `{${name}}`)
}
