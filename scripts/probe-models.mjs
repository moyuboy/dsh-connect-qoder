#!/usr/bin/env node
/**
 * 只读探测：拉一次上游 `model/list`，把每个模型的**关键字段**打成表。
 *
 * 用途：目录信息（有哪些模型、谁免费、倍率多少、思考档位）是插件的静态兜底与
 * 文案依据，上游一变就得同步。这个脚本让「同步」变成一条命令，而不是靠翻旧文档。
 *
 * 安全：只 GET；PAT 绝不打印（只报来源与掩码）。默认两个区域都跑，没有凭证的区域跳过。
 *
 * 用法：
 *   node scripts/probe-models.mjs            # cn + global
 *   node scripts/probe-models.mjs cn         # 只看国内版
 *   node scripts/probe-models.mjs --json     # 原样输出（排障用）
 */

// 与 probe-campaigns.mjs 同款：直接从源码导入，绝不 import lib/ 下的分块
// （tsdown 的 hash 随每次构建变，写死必然 ERR_MODULE_NOT_FOUND）。
import { QoderUpstreamClient } from '../src/upstream.ts'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const argv = process.argv.slice(2)
const wantJson = argv.includes('--json')
const regionArg = argv.find((arg) => arg === 'cn' || arg === 'global')
const regions = regionArg ? [regionArg] : ['cn', 'global']

const ENV_BY_REGION = { cn: 'QODERCN_PERSONAL_ACCESS_TOKEN', global: 'QODER_PERSONAL_ACCESS_TOKEN' }

function dshHome() {
  const home = process.env.DSH_HOME
  if (home && home.trim() !== '') return home
  return resolve(process.env.HOME ?? process.env.USERPROFILE ?? '', '.dsh')
}

function mask(pat) {
  if (typeof pat !== 'string' || pat === '') return '(empty)'
  return pat.length <= 12 ? '*(short)' : pat.slice(0, 6) + '…(' + pat.length + ' chars)'
}

async function resolvePat(region) {
  const fromEnv = process.env[ENV_BY_REGION[region]]?.trim()
  if (fromEnv) return { pat: fromEnv, source: 'env' }
  try {
    const vault = JSON.parse(await readFile(resolve(dshHome(), `.qoder-accounts.${region}.json`), 'utf8'))
    const list = Array.isArray(vault.accounts) ? vault.accounts : []
    const first = list[0]?.pat
    if (first) return { pat: first, source: `vault (${mask(first)})` }
    return { pat: undefined, source: list.length === 0 ? 'vault empty' : 'vault entry has no pat' }
  } catch (error) {
    return { pat: undefined, source: `vault unreadable: ${error?.code ?? error?.message ?? error}` }
  }
}

/** 思考档位：`thinking_config.enabled.efforts` 的键，按上游给的顺序原样列（排序是展示层的事）。 */
function effortsOf(model) {
  const config = model.thinking_config
  const enabled = config && typeof config === 'object' ? config.enabled : undefined
  const efforts = enabled && typeof enabled === 'object' ? enabled.efforts : undefined
  if (!efforts || typeof efforts !== 'object') return []
  return Object.keys(efforts)
}

for (const region of regions) {
  const { pat, source } = await resolvePat(region)
  console.log(`\n===== ${region} =====`)
  console.log(`pat source: ${source}`)
  if (!pat) {
    console.log('  SKIP (no credential)')
    continue
  }

  const client = new QoderUpstreamClient(region)
  let models
  try {
    models = await client.fetchModels(pat)
  } catch (error) {
    console.log(`  FAILED: ${error?.name ?? 'Error'}: ${error?.message ?? error}`)
    continue
  }

  if (wantJson) {
    console.log(JSON.stringify(models.map((model) => model.raw), null, 2))
    continue
  }

  console.log(`${models.length} 条`)
  const rows = models.map((model) => {
    const promotion = model.raw.promotion
    const promoText = promotion && typeof promotion === 'object'
      ? `promo=${String(promotion.type ?? promotion.kind ?? '?')}`
      : ''
    return {
      key: model.key,
      name: model.display_name,
      free: model.is_free ? 'FREE' : '',
      factor: model.price_factor ?? '-',
      reasoning: model.is_reasoning ? 'y' : 'n',
      vl: model.is_vl ? 'y' : 'n',
      efforts: effortsOf(model).join('/') || '-',
      promo: promoText,
    }
  })
  const header = ['key', 'name', 'free', 'factor', 'reasoning', 'vl', 'efforts', 'promo']
  const widths = header.map((head) => Math.max(head.length, ...rows.map((row) => String(row[head] ?? '').length)))
  const line = (cells) => cells.map((cell, index) => String(cell ?? '').padEnd(widths[index])).join('  ')
  console.log(line(header))
  for (const row of rows) console.log(line(header.map((head) => row[head])))
}
