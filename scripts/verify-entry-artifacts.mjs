#!/usr/bin/env node
/**
 * 构建产物入口自检：`tsdown` 跑完之后立刻回答「入口还在不在、还是不是这一版」。
 *
 * 为什么需要它（workbuddy 的 `verify-entry-artifacts.mjs` 解决同一个问题）：
 * `tsdown` 对**入口缺失**并不总是硬失败 —— 一次配置改动让 `client` 入口没进
 * `entries`、或 dts 插件静默跳过类型产物时，`pnpm run build` 仍然退出 0，
 * 坏的是 `files` 里的四个入口文件。等到装进 profile、DSH 起不来才暴露，
 * 排查成本从「一行日志」变成「重启 + 读 asar」。
 *
 * 判据只有三条，全部是确定性检查（不跑网络、不 import 产物）：
 *   1. `lib/` 下四个入口文件存在且非空（> 1 KiB）；
 *   2. 宿主产物里能找到实现标记 `scrubOutgoingBody`（出站脱敏在窗口里，
 *      这条同时兜住「构建用了旧缓存」）；
 *   3. 客户端产物里能找到类名前缀 `dsm-qoder-`（样式与组件确实打进去了）。
 *
 * 用法：`node scripts/verify-entry-artifacts.mjs`（`pnpm run verify:entries`）
 * 退出码：0 = 产物齐全；1 = 有问题（打印每一项）；2 = 用法/路径错。
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..')
const LIB = join(REPO_ROOT, 'lib')

/** 四个入口：宿主主入口、类型声明、客户端 bundle、bin。 */
const REQUIRED = ['index.js', 'index.d.ts', 'client.js', 'bin.js']
const MIN_BYTES = 1024
const HOST_MARKER = 'scrubOutgoingBody'
const CLIENT_MARKER = 'dsm-qoder-'

const failures = []

async function sizeOf(path) {
  try {
    return (await stat(path)).size
  } catch {
    return -1
  }
}

let entries
try {
  entries = await readdir(LIB)
} catch (error) {
  console.error(`读不到 ${LIB}：${error instanceof Error ? error.message : String(error)}`)
  console.error('先跑 `pnpm run build`。')
  process.exit(2)
}

for (const name of REQUIRED) {
  const path = join(LIB, name)
  const size = await sizeOf(path)
  if (size < 0) {
    failures.push(`缺入口：lib/${name}`)
    continue
  }
  if (size < MIN_BYTES) {
    failures.push(`入口过小：lib/${name} 只有 ${size} B（可能构建被截断）`)
  }
}

async function containsJavascript(marker) {
  for (const name of entries.filter(entry => entry.endsWith('.js'))) {
    const text = await readFile(join(LIB, name), 'utf8')
    if (text.includes(marker)) return name
  }
  return undefined
}

const hostHit = await containsJavascript(HOST_MARKER)
if (hostHit === undefined) failures.push(`宿主产物里找不到实现标记 ${HOST_MARKER}（构建可能用了旧缓存）`)

const clientPath = join(LIB, 'client.js')
if (await sizeOf(clientPath) >= 0) {
  const client = await readFile(clientPath, 'utf8')
  if (!client.includes(CLIENT_MARKER)) failures.push(`lib/client.js 里找不到类名前缀 ${CLIENT_MARKER}`)
}

// `.d.ts` 是合法的类型入口，不是中间产物；只拦源码 `.ts` 与 `.map`。
const stray = entries.filter(entry => entry.endsWith('.map') || (entry.endsWith('.ts') && !entry.endsWith('.d.ts')))
if (stray.length > 0) failures.push(`lib/ 里有不该发布的中间产物：${stray.join(', ')}`)

if (failures.length === 0) {
  console.log(`✓ 入口产物齐全（${REQUIRED.join(' / ')}），宿主标记在 ${hostHit}，客户端标记 ${CLIENT_MARKER} 在场`)
  process.exit(0)
}

console.error('✗ 入口产物自检未通过：')
for (const failure of failures) console.error(`  - ${failure}`)
process.exit(1)
