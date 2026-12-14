#!/usr/bin/env node
/**
 * 一次性只读探测：把 /sash/api/v1/me/usage 里 `dedicatedResourcePackages`
 * **原始** 的 title/description 打出来，用来核对「QBot 专属包」的判据是否
 * 还命中上游当前的文案（2026-12-14 面板上又出现「Qoder Bot 专…」那一列）。
 *
 * 安全：只 GET；PAT 只报来源与掩码，绝不打印。
 * 用法：node scripts/probe-credits.mjs [cn|global]
 */

import { QoderUpstreamClient } from '../src/upstream.ts'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const regionArg = process.argv[2]
const region = regionArg === 'global' ? 'global' : 'cn'
const ENV_BY_REGION = { cn: 'QODERCN_PERSONAL_ACCESS_TOKEN', global: 'QODER_PERSONAL_ACCESS_TOKEN' }

function dshHome() {
  const home = process.env.DSH_HOME
  if (home && home.trim() !== '') return home
  const osHome = process.env.HOME ?? process.env.USERPROFILE ?? ''
  return resolve(osHome, '.dsh')
}

function mask(pat) {
  if (typeof pat !== 'string' || pat === '') return '(empty)'
  return pat.length <= 12 ? '*(short)' : pat.slice(0, 6) + '…(' + pat.length + ' chars)'
}

async function readJson(p) {
  try {
    return JSON.parse(await readFile(p, 'utf8'))
  } catch (error) {
    return { __error: error?.code === 'ENOENT' ? 'not present' : String(error?.message ?? error) }
  }
}

const vault = await readJson(resolve(dshHome(), '.qoder-accounts.' + region + '.json'))
const accounts = Array.isArray(vault.accounts) ? vault.accounts : []
const envPat = process.env[ENV_BY_REGION[region]]?.trim()

process.stdout.write('region: ' + region + '   vault accounts: ' + accounts.length + '\n')

const client = new QoderUpstreamClient(region)
const targets = accounts
  .map((entry, index) => ({ name: entry.name ?? entry.nick ?? ('account-' + index), pat: entry.pat }))
  .filter(entry => typeof entry.pat === 'string' && entry.pat !== '')
if (targets.length === 0 && envPat) targets.push({ name: '(env PAT)', pat: envPat })

for (const target of targets) {
  process.stdout.write('\n--- account: ' + target.name + '  pat: ' + mask(target.pat) + '\n')
  try {
    const usage = await client.fetchUsage(target.pat)
    if (!usage) {
      process.stdout.write('  usage: undefined（上游没给）\n')
      continue
    }
    process.stdout.write('  usage keys: ' + Object.keys(usage).join(', ') + '\n')
    process.stdout.write('  dedicatedResourcePackages: ' + JSON.stringify(usage.dedicatedResourcePackages ?? null, null, 2) + '\n')
  } catch (error) {
    process.stdout.write('  ERROR: ' + (error?.message ?? String(error)) + '\n')
  }
}
