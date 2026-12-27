/**
 * Qoder 账号池运行时存储：readPoolProbes / writePoolProbes 的落盘与合并语义。
 *
 * 参考：dingminhua/dsh-connect-workbuddy（MIT，Copyright (c) 2026 LaoDing）
 *   `tests/account-pool-store.spec.ts` —— 行为沿用：按区域分文件、读写合并
 *   而非替换、损坏/缺文件/版本不符一律读成空、读写绝不抛异常给调用方。
 *   差异仅文件名前缀（`.qoder-pool.<region>.json`）。`vitest.config.ts` 已把
 *   `$DSH_HOME` 指向隔离目录，且 `setup-per-file-home.ts` 再为每个文件单独
 *   换一次 home，因此这些测试绝不碰真实 profile。
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  qoderPoolStorePath,
  readPoolDocument,
  readPoolProbes,
  writePoolDocument,
  writePoolProbes,
} from '../src/account-pool-store.ts'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'

let home: string
let previousHome: string | undefined

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'qoder-pool-'))
  previousHome = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
})
afterEach(async () => {
  if (previousHome === undefined) delete process.env['DSH_HOME']
  else process.env['DSH_HOME'] = previousHome
  await rm(home, { force: true, recursive: true })
})

describe('qoderPoolStorePath', () => {
  it('keys the file by region so the two pools never share measurements', () => {
    expect(qoderPoolStorePath('cn')).not.toBe(qoderPoolStorePath('global'))
    expect(qoderPoolStorePath('cn')).toContain('.qoder-pool.cn.json')
    expect(qoderPoolStorePath('global')).toContain('.qoder-pool.global.json')
  })

  it('names the file from the isolated DSH home', () => {
    expect(qoderPoolStorePath('cn')).toContain(join(resolveDshHome(), '.qoder-pool.cn.json'))
  })
})

describe('readPoolProbes', () => {
  it('reads nothing when the file is absent', async () => {
    expect(await readPoolProbes('cn')).toEqual({})
  })

  it('round-trips a written measurement', async () => {
    await writePoolProbes('cn', {
      alpha: { outcome: 'ok', atMs: 1_800_000_000_000 },
      beta: { outcome: 'rate-limited', atMs: 1_800_000_000_000, retryAtMs: 1_800_000_600_000 },
    })
    const probes = await readPoolProbes('cn')
    expect(probes['alpha']).toEqual({ outcome: 'ok', atMs: 1_800_000_000_000 })
    expect(probes['beta']?.retryAtMs).toBe(1_800_000_600_000)
  })

  it('round-trips the failure message, so the card can name the reason', async () => {
    await writePoolProbes('cn', {
      alpha: { outcome: 'unavailable', atMs: 7, message: 'transport error: AbortError' },
    })
    expect((await readPoolProbes('cn'))['alpha']?.message).toBe('transport error: AbortError')
  })

  it('treats a missing message as a complete record, not a corrupt one', async () => {
    // 字段加入前写下的测量必须仍可读；把缺失读成损毁会悄悄抹掉真实观测。
    await writePoolProbes('cn', { alpha: { outcome: 'ok', atMs: 1 } })
    const raw = JSON.parse(await readFile(qoderPoolStorePath('cn'), 'utf8')) as {
      probes: Record<string, Record<string, unknown>>
    }
    expect(raw.probes['alpha']).not.toHaveProperty('message')
    const probes = await readPoolProbes('cn')
    expect(probes['alpha']).toEqual({ outcome: 'ok', atMs: 1 })
  })

  it('keeps the two regions fully separate', async () => {
    await writePoolProbes('cn', { alpha: { outcome: 'ok', atMs: 1 } })
    expect(await readPoolProbes('global')).toEqual({})
  })

  it('merges rather than replacing, so a partial batch keeps earlier results', async () => {
    await writePoolProbes('cn', { alpha: { outcome: 'ok', atMs: 1 } })
    await writePoolProbes('cn', { beta: { outcome: 'out-of-credit', atMs: 2 } })
    const probes = await readPoolProbes('cn')
    expect(Object.keys(probes).sort()).toEqual(['alpha', 'beta'])
  })

  it('overwrites one account without disturbing the others', async () => {
    await writePoolProbes('cn', {
      alpha: { outcome: 'ok', atMs: 1 },
      beta: { outcome: 'ok', atMs: 1 },
    })
    await writePoolProbes('cn', { alpha: { outcome: 'rate-limited', atMs: 9 } })
    const probes = await readPoolProbes('cn')
    expect(probes['alpha']?.atMs).toBe(9)
    expect(probes['beta']?.atMs).toBe(1)
  })

  it('writes nothing for an empty update', async () => {
    await writePoolProbes('cn', {})
    await expect(readFile(qoderPoolStorePath('cn'), 'utf8')).rejects.toThrow()
  })

  it('contains no token material', async () => {
    await writePoolProbes('cn', { alpha: { outcome: 'ok', atMs: 1 } })
    const raw = await readFile(qoderPoolStorePath('cn'), 'utf8')
    expect(raw).not.toMatch(/eyJ[A-Za-z0-9_-]+\./u)
    expect(raw).not.toContain('accessToken')
    expect(raw).not.toContain('pt-')
  })

  it('survives a corrupt file by reporting nothing measured', async () => {
    await writeFile(qoderPoolStorePath('cn'), '{ not json', 'utf8')
    expect(await readPoolProbes('cn')).toEqual({})
  })

  it('ignores a document from an unknown format version', async () => {
    await writeFile(
      qoderPoolStorePath('cn'),
      JSON.stringify({ version: 99, probes: { alpha: { outcome: 'ok', atMs: 1 } } }),
      'utf8',
    )
    expect(await readPoolProbes('cn')).toEqual({})
  })

  it('skips individual malformed rows without discarding the good ones', async () => {
    await writeFile(
      qoderPoolStorePath('cn'),
      JSON.stringify({
        version: 1,
        probes: {
          good: { outcome: 'ok', atMs: 1 },
          bad: { outcome: 'ok' },
          worse: 'nonsense',
          '': { outcome: 'ok', atMs: 3 },
        },
      }),
      'utf8',
    )
    expect(Object.keys(await readPoolProbes('cn'))).toEqual(['good'])
  })

  it('round-trips the writer, so a record can say what produced it', async () => {
    await writePoolProbes('cn', { alpha: { outcome: 'ok', atMs: 1, source: 'test-batch' } })
    expect((await readPoolProbes('cn'))['alpha']).toEqual({ outcome: 'ok', atMs: 1, source: 'test-batch' })
  })

  it('preserves a measurement whose source label is one this build does not know', async () => {
    // 更新的 build 可能写出第三种 source；丢弃整条记录会悄悄丢掉真实测量。测量
    // 保留，只有不认识的 label 被丢掉。
    await writeFile(
      qoderPoolStorePath('cn'),
      JSON.stringify({
        version: 1,
        probes: { alpha: { outcome: 'rate-limited', atMs: 5, source: 'some-future-writer' } },
      }),
      'utf8',
    )
    const probes = await readPoolProbes('cn')
    expect(probes['alpha']?.outcome).toBe('rate-limited')
    expect(probes['alpha']?.atMs).toBe(5)
    expect(probes['alpha']?.source).toBeUndefined()
  })

  it('never throws when the write target is unusable', async () => {
    // 写失败只丢最新几条测量；批量结果本身仍有效，不应被持久化搞成错误。
    process.env['DSH_HOME'] = join(home, 'a-file-not-a-directory')
    await writeFile(process.env['DSH_HOME'], 'x', 'utf8')
    await expect(writePoolProbes('cn', { alpha: { outcome: 'ok', atMs: 1 } })).resolves.toBeUndefined()
  })
})
// ==========================================================================
// issue #26：排队信息要能落盘、也要能被读回来
//
// 上游说「排在第 1027 位」是要显示给人看的，落在磁盘上的那条测量里也得带着它
// —— 否则进程重启后卡片就退回「上游未给出」。
// ==========================================================================
describe('issue #26：排队信息的落盘往返', () => {
  it('写进去再读出来，排队人数与队列分档都还在', async () => {
    await writePoolProbes('global', {
      alpha: {
        outcome: 'queued',
        atMs: 1_800_000_000_000,
        retryAtMs: 1_800_000_030_000,
        modelId: 'dfmodel',
        queue: { queueCount: 1027, queueType: 'p3' },
      },
    })
    const probes = await readPoolProbes('global')
    expect(probes['alpha']?.queue).toEqual({ queueCount: 1027, queueType: 'p3' })
    expect(probes['alpha']?.retryAtMs).toBe(1_800_000_030_000)
    expect(probes['alpha']?.outcome).toBe('queued')
  })

  it('modelId 落盘往返 —— 读侧不透传就等于没写（issue #23 的第二半）', async () => {
    // 写进来是作用域的一半，另一半在读侧：`exclusionOf` 拿 `modelId` 判这条
    // 测量适不适用于当前目标模型。读的时候丢掉它，一条「模型 A 可用」的结论
    // 就会被当成「模型 B 也可用」。
    await writePoolProbes('cn', {
      alpha: { outcome: 'ok', atMs: 1, modelId: 'qwen3-coder' },
      blank: { outcome: 'ok', atMs: 2, modelId: '' },
    })
    const probes = await readPoolProbes('cn')
    expect(probes['alpha']?.modelId).toBe('qwen3-coder')
    // 空串不是「某个模型」，与缺席同义。
    expect(probes['blank']).not.toHaveProperty('modelId')
  })

  it('形状不对的排队信息被整个丢掉，不留半个对象', async () => {
    await writePoolProbes('cn', {
      alpha: { outcome: 'queued', atMs: 1_800_000_000_000, queue: { queueCount: 'many' } as never },
    })
    const probes = await readPoolProbes('cn')
    // `queueCount` 不是数字 ⇒ 丢掉这一项；没有任何可留的字段 ⇒ 整个 queue 丢弃。
    expect(probes['alpha']?.queue).toBeUndefined()
  })
})

// ==========================================================================
// issue #31 建议 3 / #32 第三条：签到批次与窗口时刻要跨进程
//
// 这两份数据描述的都是**已经发生过的事实**（领到多少分、有效期几天、上游说
// 窗口何时关），与进程活多久无关。只放内存的话，一次重启就把「30 天后作废」
// 变成「不知道什么时候作废」，把「约 6 小时后解禁」变成「每 30 分钟试探一次」。
// ==========================================================================
describe('issue #31/#32：签到批次与窗口时刻的落盘', () => {
  it('批次写进去再读出来，领取时刻/天数/数额都在', async () => {
    await writePoolDocument('cn', {
      credits: { alpha: [{ atMs: 1_800_000_000_000, validityDays: 30, amount: 100 }] },
    })
    const document = await readPoolDocument('cn')
    expect(document.credits['alpha']).toEqual([
      { atMs: 1_800_000_000_000, validityDays: 30, amount: 100 },
    ])
  })

  it('窗口时刻单独一键，读回来仍是那个绝对时间点', async () => {
    await writePoolDocument('cn', { windows: { alpha: 1_800_000_600_000 } })
    expect((await readPoolDocument('cn')).windows['alpha']).toBe(1_800_000_600_000)
  })

  it('三个键各自 merge：写窗口不会抹掉探针，写探针也不会抹掉批次', async () => {
    await writePoolProbes('cn', { alpha: { outcome: 'ok', atMs: 1 } })
    await writePoolDocument('cn', {
      credits: { alpha: [{ atMs: 2, validityDays: 30, amount: 100 }] },
      windows: { alpha: 3 },
    })
    await writePoolProbes('cn', { beta: { outcome: 'rate-limited', atMs: 4 } })
    const document = await readPoolDocument('cn')
    expect(Object.keys(document.probes).sort()).toEqual(['alpha', 'beta'])
    expect(document.credits['alpha']).toEqual([{ atMs: 2, validityDays: 30, amount: 100 }])
    expect(document.windows['alpha']).toBe(3)
  })

  it('旧文件没有 credits / windows 两个键时读成空表，不报错', async () => {
    await writeFile(
      qoderPoolStorePath('cn'),
      JSON.stringify({ version: 1, probes: { alpha: { outcome: 'ok', atMs: 1 } } }),
      'utf8',
    )
    const document = await readPoolDocument('cn')
    expect(document.credits).toEqual({})
    expect(document.windows).toEqual({})
    expect(document.probes['alpha']?.outcome).toBe('ok')
  })

  it('validityDays 为 0 / 负数的批次被丢掉（否则「到期」落在领取之前）', async () => {
    await writeFile(
      qoderPoolStorePath('cn'),
      JSON.stringify({
        version: 1,
        probes: {},
        credits: { alpha: [{ atMs: 1, validityDays: 0 }, { atMs: 2, validityDays: -5 }, { atMs: 3, validityDays: 30 }] },
      }),
      'utf8',
    )
    expect((await readPoolDocument('cn')).credits['alpha']).toEqual([{ atMs: 3, validityDays: 30 }])
  })

  it('窗口时刻若不是正的有限数就被丢掉，不猜', async () => {
    await writeFile(
      qoderPoolStorePath('cn'),
      JSON.stringify({ version: 1, probes: {}, windows: { alpha: 0, beta: 'soon', gamma: 1_800_000_600_000 } }),
      'utf8',
    )
    expect((await readPoolDocument('cn')).windows).toEqual({ gamma: 1_800_000_600_000 })
  })

  it('retrySource 落盘往返（含新加的 unknown-cooldown）', async () => {
    await writePoolProbes('cn', {
      alpha: { outcome: 'out-of-credit', atMs: 1, retrySource: 'unknown-cooldown' },
      beta: { outcome: 'out-of-credit', atMs: 2, retryAtMs: 9, retrySource: 'quota-refresh' },
    })
    const probes = await readPoolProbes('cn')
    expect(probes['alpha']?.retrySource).toBe('unknown-cooldown')
    expect(probes['beta']?.retrySource).toBe('quota-refresh')
  })

  it('落盘的批次里不含凭据材料', async () => {
    await writePoolDocument('cn', {
      credits: { 'pat-abc': [{ atMs: 1, validityDays: 30, amount: 100 }] },
      windows: { 'pat-abc': 2 },
    })
    const raw = await readFile(qoderPoolStorePath('cn'), 'utf8')
    expect(raw).not.toContain('pt-')
    expect(raw).not.toMatch(/eyJ[A-Za-z0-9_-]+\./u)
  })
})

describe('strict write-path read + missing home', () => {
  it('creates a missing DSH_HOME directory before locking', async () => {
    process.env['DSH_HOME'] = join(home, 'fresh-home')
    await expect(writePoolProbes('cn', { alpha: { outcome: 'ok', atMs: 1 } })).resolves.toBeUndefined()
    expect((await readPoolProbes('cn'))['alpha']?.outcome).toBe('ok')
  })

  it('does not rewrite a corrupt JSON store (bytes stay identical)', async () => {
    const path = qoderPoolStorePath('cn')
    const original = '{ not json'
    await writeFile(path, original, 'utf8')
    await expect(writePoolProbes('cn', { alpha: { outcome: 'ok', atMs: 1 } })).resolves.toBeUndefined()
    expect(await readFile(path, 'utf8')).toBe(original)
  })

  it('refuses to downgrade a newer format version (version 2 stays intact)', async () => {
    const path = qoderPoolStorePath('cn')
    const original = JSON.stringify({
      version: 2,
      probes: { alpha: { outcome: 'ok', atMs: 1 } },
      futureField: { keep: true },
    }, null, 2)
    await writeFile(path, original, 'utf8')
    await expect(writePoolProbes('cn', { beta: { outcome: 'ok', atMs: 2 } })).resolves.toBeUndefined()
    expect(await readFile(path, 'utf8')).toBe(original)
  })

  it('refuses to rewrite when any probe entry is malformed (no silent row deletion)', async () => {
    const path = qoderPoolStorePath('cn')
    const original = JSON.stringify({
      version: 1,
      probes: {
        good: { outcome: 'ok', atMs: 1 },
        bad: { outcome: 'ok' },
      },
    }, null, 2)
    await writeFile(path, original, 'utf8')
    await expect(writePoolProbes('cn', { alpha: { outcome: 'ok', atMs: 1 } })).resolves.toBeUndefined()
    expect(await readFile(path, 'utf8')).toBe(original)
  })

  it('refuses to rewrite when a credits batch or window entry is malformed', async () => {
    const path = qoderPoolStorePath('cn')
    const badCredits = JSON.stringify({
      version: 1,
      probes: {},
      credits: { alpha: [{ atMs: 1, validityDays: 0 }] },
    })
    await writeFile(path, badCredits, 'utf8')
    await writePoolDocument('cn', { windows: { alpha: 1 } })
    expect(await readFile(path, 'utf8')).toBe(badCredits)

    const badWindow = JSON.stringify({ version: 1, probes: {}, windows: { alpha: 0 } })
    await writeFile(path, badWindow, 'utf8')
    await writePoolDocument('cn', { probes: { alpha: { outcome: 'ok', atMs: 1 } } })
    expect(await readFile(path, 'utf8')).toBe(badWindow)
  })

  it('drops probes with non-finite atMs / retryAtMs on read (1e999 → Infinity)', async () => {
    const path = qoderPoolStorePath('cn')
    await writeFile(path, '{"version":1,"probes":{'
      + '"infAt":{"outcome":"ok","atMs":1e999},'
      + '"infRetry":{"outcome":"rate-limited","atMs":1,"retryAtMs":1e999},'
      + '"good":{"outcome":"ok","atMs":2}}}', 'utf8')
    expect(Object.keys(await readPoolProbes('cn'))).toEqual(['good'])
  })
})

// ==========================================================================
// P1-6: 排名用的纯数值积分快照也要能跨重启 / 无 UI 恢复。
// 只落账号 id 与数值，不带任何凭据；严格写路径必须拒绝坏形状而不是清空。
// ==========================================================================
describe('creditSnapshot 持久化（P1-6）', () => {
  const snapshot = {
    atMs: 1_800_000_000_000,
    readings: {
      alpha: { total: 888, expiringSoon: 88, nearestExpiryMs: 1_800_000_100_000, planExpiresAtMs: 1_800_500_000_000 },
      beta: { total: 111, expiringSoon: 0 },
    },
  }

  it('round-trips the numeric snapshot and keeps probes/credits/windows on rewrite', async () => {
    await writePoolProbes('cn', { alpha: { outcome: 'ok', atMs: 1 } })
    await writePoolDocument('cn', { creditSnapshot: snapshot })
    let document = await readPoolDocument('cn')
    expect(document.creditSnapshot).toEqual(snapshot)
    expect(document.probes['alpha']?.outcome).toBe('ok')

    // Later writes of the other keys must not erase the snapshot, and vice versa.
    await writePoolDocument('cn', {
      credits: { alpha: [{ atMs: 2, validityDays: 30, amount: 100 }] },
      windows: { alpha: 3 },
    })
    await writePoolProbes('cn', { beta: { outcome: 'rate-limited', atMs: 4 } })
    document = await readPoolDocument('cn')
    expect(document.creditSnapshot).toEqual(snapshot)
    expect(document.probes['beta']?.outcome).toBe('rate-limited')
    expect(document.credits['alpha']).toEqual([{ atMs: 2, validityDays: 30, amount: 100 }])
  })

  it('old files without a snapshot read as absent, and malformed readings are dropped', async () => {
    await writeFile(qoderPoolStorePath('cn'), JSON.stringify({ version: 1, probes: {} }), 'utf8')
    expect((await readPoolDocument('cn')).creditSnapshot).toBeUndefined()

    await writeFile(qoderPoolStorePath('cn'), JSON.stringify({
      version: 1,
      probes: {},
      creditSnapshot: {
        atMs: 5,
        readings: {
          good: { total: 10, expiringSoon: 0 },
          bad: { total: 'lots', expiringSoon: 0 },
          inf: { total: 1, expiringSoon: 0, nearestExpiryMs: 1e999 },
        },
      },
    }), 'utf8')
    expect((await readPoolDocument('cn')).creditSnapshot).toEqual({
      atMs: 5,
      readings: { good: { total: 10, expiringSoon: 0 } },
    })
  })

  it('strict write refuses a malformed snapshot and leaves the file byte-identical', async () => {
    const path = qoderPoolStorePath('cn')
    const original = JSON.stringify({
      version: 1,
      probes: {},
      creditSnapshot: { atMs: 5, readings: { alpha: { total: 1 } } },
    }, null, 2)
    await writeFile(path, original, 'utf8')
    await writePoolProbes('cn', { beta: { outcome: 'ok', atMs: 1 } })
    expect(await readFile(path, 'utf8')).toBe(original)
  })

  it('persists only account ids and numbers — no credential material', async () => {
    await writePoolDocument('cn', { creditSnapshot: snapshot })
    const raw = await readFile(qoderPoolStorePath('cn'), 'utf8')
    expect(raw).not.toContain('pt-')
    expect(raw).not.toMatch(/eyJ[A-Za-z0-9_-]+\./u)
    expect(raw).not.toContain('accountName')
  })
})

// ==========================================================================
// 积分消耗账本：与 creditSnapshot 同文档但独立字段；不存凭据/账号名/上游原文。
// ==========================================================================
describe('creditLedger 持久化', () => {
  const ledger = {
    version: 1 as const,
    startedAtMs: 1_800_000_000_000,
    lastAttemptAtMs: 1_800_000_300_000,
    lastSuccessAtMs: 1_800_000_300_000,
    accounts: {
      alpha: {
        baseline: { atMs: 1_800_000_300_000, total: 888, expiringSoon: 0 },
        lastAttemptAtMs: 1_800_000_300_000,
        lastSuccessAtMs: 1_800_000_300_000,
      },
    },
    buckets: [{
      dayStartMs: 1_800_000_000_000,
      accountId: 'alpha',
      spent: 12,
      granted: 0,
      expired: 0,
      unknown: 0,
      samples: 2,
    }],
  }

  it('round-trips the ledger alongside the credit snapshot and is preserved by other writes', async () => {
    await writePoolDocument('cn', { creditLedger: ledger })
    expect((await readPoolDocument('cn')).creditLedger).toEqual(ledger)
    await writePoolDocument('cn', { creditSnapshot: { atMs: 1, readings: { alpha: { total: 1, expiringSoon: 0 } } } })
    expect((await readPoolDocument('cn')).creditLedger).toEqual(ledger)
    await writePoolDocument('cn', { creditLedger: { ...ledger, buckets: [] } })
    const document = await readPoolDocument('cn')
    expect(document.creditLedger?.buckets).toEqual([])
    expect(document.creditSnapshot?.atMs).toBe(1)
  })

  it('never stores account names, credentials or raw error text', async () => {
    await writePoolDocument('cn', { creditLedger: ledger })
    const raw = await readFile(qoderPoolStorePath('cn'), 'utf8')
    expect(raw).not.toContain('accountName')
    expect(raw).not.toContain('pt-')
    expect(raw).not.toContain('message')
    expect(JSON.parse(raw)).toMatchObject({ creditLedger: ledger })
  })

  it('drops a malformed ledger on lenient read but keeps the rest of the document', async () => {
    await writeFile(qoderPoolStorePath('cn'), JSON.stringify({
      version: 1,
      probes: { alpha: { outcome: 'ok', atMs: 1 } },
      creditLedger: { ...ledger, buckets: [{ ...ledger.buckets[0], spent: -5 }] },
    }), 'utf8')
    const document = await readPoolDocument('cn')
    expect(document.creditLedger).toBeUndefined()
    expect(document.probes['alpha']?.outcome).toBe('ok')
  })

  it('strict write refuses a malformed ledger and leaves the file byte-identical', async () => {
    const path = qoderPoolStorePath('cn')
    const original = JSON.stringify({
      version: 1,
      probes: {},
      creditLedger: { ...ledger, buckets: [{ ...ledger.buckets[0], spent: 'lots' }] },
    }, null, 2)
    await writeFile(path, original, 'utf8')
    await writePoolProbes('cn', { beta: { outcome: 'ok', atMs: 1 } })
    expect(await readFile(path, 'utf8')).toBe(original)
  })
})

describe('conversationCredit persistence', () => {
  it('persists conversationCredit alongside creditLedger and survives restarts without dropping probes', async () => {
    const atMs = Date.now() - 10_000
    const store: import('../src/conversation-credit.ts').QoderConversationCreditStore = {
      version: 2,
      startedAtMs: atMs,
      accounts: { 'acct-a': { lastBalanceAtMs: atMs, lastBalanceTotal: 888, lastAttemptAtMs: atMs } },
      buckets: [{
        dayStartMs: new Date(atMs).setHours(0, 0, 0, 0),
        events: [{
          id: 'request-demo-1', atMs: atMs + 1000, sessionId: 'sess-demo-1', accountId: 'acct-a', modelKey: 'qmodel_latest',
          inputTokens: 1200, outputTokens: 80, priceFactor: 0.5,
        }],
      }],
      aggregates: [],
      unattributed: [],
    }
    await writePoolDocument('cn', {
      conversationCredit: store,
      probes: { 'acct-a': { outcome: 'ok', atMs, source: 'live-request' } },
    })
    const read = await readPoolDocument('cn')
    expect(read.probes['acct-a']?.outcome).toBe('ok')
    expect(read.conversationCredit?.buckets[0]?.events[0]).toMatchObject({
      sessionId: 'sess-demo-1', inputTokens: 1200, outputTokens: 80, priceFactor: 0.5,
    })

    // A malformed conversationCredit field must be refused on write and keep the file untouched.
    const rawBefore = await readFile(qoderPoolStorePath('cn'), 'utf8')
    const parsedTamper = JSON.parse(rawBefore)
    parsedTamper.conversationCredit.buckets[0].events[0].inputTokens = 'not-a-number'
    await writeFile(qoderPoolStorePath('cn'), JSON.stringify(parsedTamper, null, 2) + '\n', 'utf8')
    const tampered = await readFile(qoderPoolStorePath('cn'), 'utf8')
    await writePoolDocument('cn', { conversationCredit: store })
    const after = await readFile(qoderPoolStorePath('cn'), 'utf8')
    expect(after).toBe(tampered)
    expect(after).not.toBe(rawBefore)
  })

  it('preserves unknown conversation fields on strict reads and rejects clamped v2 values', async () => {
    const atMs = Date.now() - 10_000
    const store = {
      version: 2,
      unknownTop: 'keep-top',
      accounts: { 'acct-a': { lastBalanceAtMs: atMs, lastBalanceTotal: 888, futureAccount: 'keep-account' } },
      buckets: [{
        dayStartMs: new Date(atMs).setHours(0, 0, 0, 0),
        unknownBucket: 'keep-bucket',
        events: [{
          id: 'request-demo-2', atMs: atMs + 1000, sessionId: 'sess-demo-2', accountId: 'acct-a', modelKey: 'qmodel_latest',
          inputTokens: 1200, outputTokens: 80, cachedTokens: 400, priceFactor: 0.5, unknownEvent: 'keep-event',
        }],
      }],
      aggregates: [{
        dayStartMs: new Date(atMs).setHours(0, 0, 0, 0), sessionId: 'sess-demo-2', accountIds: ['acct-a'],
        firstAtMs: atMs + 1000, lastAtMs: atMs + 1000, turns: 1, inputTokens: 1200, outputTokens: 80,
        cachedTokens: 400, estimatedCredits: 7, unmeasuredTurns: 0, models: { qmodel_latest: 1 },
        eventIds: ['request-demo-2'], unknownAggregate: 'keep-aggregate',
        recentTurns: [{
          key: 'request-demo-2', atMs: atMs + 1000, accountId: 'acct-a', modelKey: 'qmodel_latest',
          inputTokens: 1200, outputTokens: 80, cachedTokens: 400, estimatedCredits: 7, weight: 900,
          unknownTurn: 'keep-turn',
        }],
      }],
      unattributed: [{ id: 'spend-demo', dayStartMs: new Date(atMs).setHours(0, 0, 0, 0), spent: 1, unknownUnattributed: 'keep-unattributed' }],
      unknownFuture: { keep: true },
    }
    await writePoolDocument('cn', { conversationCredit: store as never })
    const after = JSON.parse(await readFile(qoderPoolStorePath('cn'), 'utf8'))
    expect(after.conversationCredit).toMatchObject({
      unknownTop: 'keep-top',
      unknownFuture: { keep: true },
      accounts: { 'acct-a': { futureAccount: 'keep-account' } },
      buckets: [{ unknownBucket: 'keep-bucket', events: [{ unknownEvent: 'keep-event' }] }],
      aggregates: [{
        unknownAggregate: 'keep-aggregate',
        recentTurns: [{ unknownTurn: 'keep-turn' }],
      }],
      unattributed: [{ unknownUnattributed: 'keep-unattributed' }],
    })
    const raw = await readFile(qoderPoolStorePath('cn'), 'utf8')
    const tampered = JSON.parse(raw)
    tampered.conversationCredit.aggregates[0].recentTurns[0].cachedTokens = 1201
    await writeFile(qoderPoolStorePath('cn'), JSON.stringify(tampered, null, 2) + '\n', 'utf8')
    const before = await readFile(qoderPoolStorePath('cn'), 'utf8')
    await writePoolDocument('cn', { probes: { 'acct-a': { outcome: 'ok', atMs } } })
    expect(await readFile(qoderPoolStorePath('cn'), 'utf8')).toBe(before)
  })

  it('preserves unknown root fields while keeping legacy ledger DTO-only fields sanitized', async () => {
    const atMs = Date.now() - 10_000
    const day = new Date(atMs).setHours(0, 0, 0, 0)
    const original = JSON.stringify({
      version: 1,
      probes: { 'acct-a': { outcome: 'ok', atMs } },
      futureRoot: { keep: true },
      creditLedger: {
        version: 1,
        futureLedger: 'keep-ledger',
      accounts: { 'acct-a': { baseline: { atMs, total: 888, expiringSoon: 0 }, accountName: 'acct-demo', pat: 'pt-example' } },
        buckets: [{
          dayStartMs: day, accountId: 'acct-a', spent: 0, granted: 0, expired: 0, unknown: 0, samples: 1,
          futureBucket: 'keep-bucket',
        }],
      },
    }, null, 2)
    await writeFile(qoderPoolStorePath('cn'), original, 'utf8')
    await writePoolDocument('cn', { probes: { 'acct-a': { outcome: 'ok', atMs: atMs + 1 } } })
    const saved = JSON.parse(await readFile(qoderPoolStorePath('cn'), 'utf8'))
    expect(saved.futureRoot).toEqual({ keep: true })
    // 旧积分账本曾明确测试“只留已知数值字段”：意外混入的账号名/凭据不得进入 DTO。
    expect(saved.creditLedger.futureLedger).toBeUndefined()
    expect(saved.creditLedger.accounts['acct-a'].accountName).toBeUndefined()
    expect(saved.creditLedger.accounts['acct-a'].pat).toBeUndefined()
    expect(saved.creditLedger.buckets[0].futureBucket).toBeUndefined()
  })
})
