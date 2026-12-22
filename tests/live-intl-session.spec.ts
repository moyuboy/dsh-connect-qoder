import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { QODER_REGIONS, QoderUpstreamClient } from '../src/upstream.ts'

/**
 * 这个文件会**打真实上游**，所以默认不参与 `pnpm test`。
 *
 * 其余 500 条测试都跑在隔离的 `DSH_HOME` 里且不发一个网络请求；这里不一样，
 * 它验证的是「国际版的 sash 面到底通不通」—— 那个事实只能问上游。
 *
 * 跑法：
 *   QODER_LIVE_TESTS=1 QODER_LIVE_DSH_HOME=/path/to/.dsh pnpm vitest run tests/live-intl-session.spec.ts
 *   QODER_LIVE_TESTS=1 QODER_LIVE_PAT_CN=pt-… QODER_LIVE_PAT_GLOBAL=pt-… pnpm vitest run tests/live-intl-session.spec.ts
 *
 * 没有环境变量时整个文件被跳过（`describe.skipIf`），所以 CI 与 `pnpm test`
 * 不会因为网络不通而变红。
 *
 * **不要用 `os.homedir()` 找真实 vault**：`vitest.config.ts` 为了隔离测试会把
 * `HOME`/`USERPROFILE` 全部指到临时目录，`homedir()` 永远读不到真实账号。
 * 真实凭据必须由 `QODER_LIVE_DSH_HOME`（一个包含 `.qoder-accounts.<region>.json`
 * 的 DSH home 目录）或 `QODER_LIVE_PAT_CN` / `QODER_LIVE_PAT_GLOBAL` 显式提供；
 * 开了 live 却没有对应凭据时用例**失败并说明缺哪个变量**，不再静默通过。
 */
const LIVE = process.env['QODER_LIVE_TESTS'] === '1'
const LIVE_PAT_ENV = {
  cn: 'QODER_LIVE_PAT_CN',
  global: 'QODER_LIVE_PAT_GLOBAL',
} as const

/**
 * Resolve a live-test PAT from explicit opt-in variables only.
 *
 * Never falls back to `homedir()` (vitest replaces it with an isolated temp
 * directory, which is exactly how the old suite accidentally passed with zero
 * network requests). Precedence: direct PAT env var, then an explicit DSH home
 * whose vault contains the region's first account.
 */
export function livePatOf(
  region: 'cn' | 'global',
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const direct = env[LIVE_PAT_ENV[region]]?.trim()
  if (direct !== undefined && direct !== '') return direct
  const liveHome = env['QODER_LIVE_DSH_HOME']?.trim()
  if (liveHome === undefined || liveHome === '') return undefined
  const path = join(liveHome, `.qoder-accounts.${region}.json`)
  if (!existsSync(path)) return undefined
  let doc: { accounts?: Array<{ pat?: unknown }> }
  try {
    doc = JSON.parse(readFileSync(path, 'utf8')) as { accounts?: Array<{ pat?: unknown }> }
  } catch (error) {
    throw new Error(`QODER_LIVE_DSH_HOME: ${path} is not readable JSON: ${String((error as Error)?.message ?? error)}`)
  }
  const pat = doc.accounts?.[0]?.pat
  return typeof pat === 'string' && pat.trim() !== '' ? pat.trim() : undefined
}

function missingLivePatMessage(region: 'cn' | 'global'): string {
  return [
    `No live credential for ${region}.`,
    `Set ${LIVE_PAT_ENV[region]} directly, or set QODER_LIVE_DSH_HOME to a real DSH home`,
    `containing .qoder-accounts.${region}.json. This suite never reads the vitest-isolated homedir.`,
  ].join(' ')
}

/**
 * 国际版的 sash 面（积分 / 签到 / 额度）需要**另一族令牌**。
 *
 * 实测（本机两个真实 PAT，只读；唯一变动的是「怎么换令牌」）：
 *
 *   chat / cosy 面（模型对话）只认 `/algo/api/v3/user/jobToken` 的
 *   `securityOauthToken`：
 *     国际版 + 旧令牌 → ✅ got-delta
 *     国际版 + 新令牌 → ❌ HTTP 403 code 105「登录态失效」
 *
 *   sash / 额度面只认 `/api/v1/jobToken/exchange` 的 `token`：
 *     国际版 + 旧令牌 → ❌ 401 TOKEN_EXPIRE
 *     国际版 + 新令牌 → ✅ 200
 *
 * 国内版两族等价，所以这个差异**只在国际版显形** —— 这就是它一直查不出来的原因。
 *
 * 因此本插件必须同时持有两枚令牌：旧的给 chat，新的给 sash；本文件钉住这个
 * 事实，默认跳过，只在显式提供真实凭据与网络时运行。
 *
 * @see https://github.com/Liki4/qodercli2api
 * @see https://github.com/shuishuipingan/qoder2api-hub
 * @see https://github.com/eghrhegpe/dsh-connect-qoder
 */

const REGIONS = ['cn', 'global'] as const

describe.skipIf(!LIVE)('两族令牌：chat 用旧的，sash 用新的（需要真实凭据与网络）', () => {
  it.each(REGIONS)('%s —— 积分读得到（sash 面）', async region => {
    const pat = livePatOf(region)
    if (pat === undefined) throw new Error(missingLivePatMessage(region))
    const usage = await new QoderUpstreamClient(region).fetchUsage(pat)
    // 国际版此前恒为 undefined / 抛 401。`userQuota` 是 creditsOf 读的那一份。
    expect(usage).toBeDefined()
    expect(usage?.userQuota).toBeDefined()
  }, 60_000)

  it.each(REGIONS)('%s —— 签到活动读得到（sash 面）', async region => {
    const pat = livePatOf(region)
    if (pat === undefined) throw new Error(missingLivePatMessage(region))
    const campaigns = await new QoderUpstreamClient(region).fetchCampaigns(pat)
    // 国际版此前恒为 401。每日活动是 CLAIM_BENEFIT 那一条（VIEW_DETAILS 是纯展示）。
    expect(campaigns.some(c => c.actionType === 'CLAIM_BENEFIT')).toBe(true)
  }, 60_000)

  it.each(REGIONS)('%s —— 对话仍然可用（chat/cosy 面没被换令牌打断）', async region => {
    const pat = livePatOf(region)
    if (pat === undefined) throw new Error(missingLivePatMessage(region))
    let gotDelta = false
    await new QoderUpstreamClient(region).chatStream(
      pat,
      'qfmodel',
      [{ role: 'system', content: 'say ok' }, { role: 'user', content: 'hi' }],
      {
        isReasoning: false,
        isVl: false,
        signal: AbortSignal.timeout(45_000),
        onDelta: () => { gotDelta = true },
      },
    )
    expect(gotDelta).toBe(true)
  }, 60_000)

  it('两个区域各自用自己的网关与 openapi（不共用）', () => {
    // 纯断言，防止将来把某区域的 baseUrl 写成另一个区域的。
    expect(QODER_REGIONS.cn.gateway).not.toBe(QODER_REGIONS.global.gateway)
    expect(QODER_REGIONS.cn.openapi).not.toBe(QODER_REGIONS.global.openapi)
  })
})

describe('live credential resolution (explicit env only, no network)', () => {
  it('returns undefined from an empty environment and never consults homedir', () => {
    expect(livePatOf('cn', {})).toBeUndefined()
    expect(livePatOf('global', {})).toBeUndefined()
  })

  it('takes QODER_LIVE_PAT_* directly and prefers it over QODER_LIVE_DSH_HOME', () => {
    const env = {
      QODER_LIVE_PAT_CN: 'pt-example-live',
      QODER_LIVE_DSH_HOME: join(tmpdir(), 'not-used-for-this-read'),
    }
    expect(livePatOf('cn', env)).toBe('pt-example-live')
    expect(livePatOf('global', env)).toBeUndefined()
  })

  it('reads the first account PAT from an explicit QODER_LIVE_DSH_HOME vault', () => {
    const home = mkdtempSync(join(tmpdir(), 'qoder-live-'))
    try {
      writeFileSync(join(home, '.qoder-accounts.global.json'), JSON.stringify({
        version: 1,
        accounts: [{ id: 'pat-0123456789abcdef', pat: 'pt-example-live', accountName: 'acct-demo', addedAtMs: 1 }],
      }))
      expect(livePatOf('global', { QODER_LIVE_DSH_HOME: home })).toBe('pt-example-live')
      expect(livePatOf('cn', { QODER_LIVE_DSH_HOME: home })).toBeUndefined()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
