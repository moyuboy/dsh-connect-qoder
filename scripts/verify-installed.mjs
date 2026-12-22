#!/usr/bin/env node
/**
 * 检查**本机 profile 里装着的插件**是不是本仓库的构建产物。
 *
 * 为什么需要这个脚本：覆盖安装与本地 tarball 安装都可能被别的东西悄悄改掉 ——
 * 2026-12-04 13:45 与 19:22 两次，插件管理器按 profile 的 `"1.27.1"` spec 把 npm 上的
 * 旧版拉了回来，出站脱敏（`scrubOutgoingBody`）与 QBot 过滤从磁盘消失，症状要等到
 * 下一个请求才暴露。所以给一条能在 0.3 秒里回答「现在磁盘上是不是我改的那份」的命令。
 *
 * 现在 profile 有两种合法装法，脚本都认：
 *
 * - **本地 tarball 模式（推荐，spec 形如 `file:D:/…/xxx-1.27.5-<时间戳>.tgz`）**：
 *   由 `pnpm run pack:local` 打包、`plugin_manager install_bundle` 安装。判据是
 *   「装的版本 = 仓库版本」+「lib 文件名集合一致」+「逐文件 SHA-256 一致」+
 *   「实现标记在场」。哈希是 1.30.0 补上的：只比文件名与 marker 时，同名文件
 *   被换掉（仍有 marker）也能过。
 * - **覆盖模式（spec 是精确 npm 版本，如 `"1.27.1"`）**：由 `pnpm run install:local`
 *   把 `lib/` 覆盖进去，包内 `.local-build.json` 记着构建版本。判据多一条：
 *   磁盘 version 必须等于 spec（不等的下一刻，管理器就会按 spec 重装，本地改动静默消失）。
 *
 * 用法：
 *   node scripts/verify-installed.mjs                 # 默认 profile=desktop
 *   node scripts/verify-installed.mjs --profile x     # 指定 profile
 *   node scripts/verify-installed.mjs --expect foo    # 换一个实现标记
 *
 * 退出码：0 = 磁盘上是本仓库的构建产物；1 = 不是（或被覆盖了）；2 = 用法/路径错。
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

import { exactVersionOf, versionDrift } from './local-install-plan.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..')
const PKG_NAME = '@dmh2002/dsh-connect-qoder'

const argv = process.argv.slice(2)
const profileArgIndex = argv.indexOf('--profile')
const profile = profileArgIndex >= 0 ? argv[profileArgIndex + 1] : 'desktop'
if (!profile) {
  console.error('--profile 需要一个名字，例如 --profile desktop')
  process.exit(2)
}
const expectArgIndex = argv.indexOf('--expect')
const marker = expectArgIndex >= 0 ? argv[expectArgIndex + 1] : 'scrubOutgoingBody'
if (!marker) {
  console.error('--expect 需要一个实现标记，例如 --expect scrubOutgoingBody')
  process.exit(2)
}

const sourceLib = join(REPO_ROOT, 'lib')
const target = join(
  process.env.DSH_HOME ?? join(homedir(), '.dsh'),
  'profiles',
  profile,
  'node_modules',
  ...PKG_NAME.split('/'),
)
const targetLib = join(target, 'lib')

async function readJson(path, what) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    console.error(`读不到 ${what}：${path}（${error instanceof Error ? error.message : String(error)}）`)
    process.exit(2)
  }
}

const repoManifest = await readJson(join(REPO_ROOT, 'package.json'), '仓库 package.json')
const installedManifest = await readJson(join(target, 'package.json'), 'profile 里的 package.json')

let repoNames = []
try {
  repoNames = (await readdir(sourceLib)).sort()
  await stat(sourceLib)
} catch {
  console.error(`仓库没有构建产物：${sourceLib}（先跑 pnpm run build）`)
  process.exit(2)
}

let installedNames = []
try {
  installedNames = (await readdir(targetLib)).sort()
} catch {
  console.error(`profile 里没有 lib/：${targetLib}（先跑 pnpm run pack:local + 安装，或 pnpm run install:local）`)
  process.exit(1)
}

// 装法先分清：file: spec = 本地 tarball；精确 npm 版本 = 覆盖模式。
const profileRoot = dirname(dirname(dirname(target)))
let declaredSpec
try {
  const profileManifest = await readJson(join(profileRoot, 'package.json'), 'profile 的 package.json')
  declaredSpec = profileManifest.dependencies?.[PKG_NAME] ?? profileManifest.devDependencies?.[PKG_NAME]
} catch {
  // 读不到 profile 清单就不做装法判定，下面的构建身份检查仍然有效。
}
const localSpec = typeof declaredSpec === 'string' && declaredSpec.startsWith('file:')

const problems = []
if (localSpec) {
  if (installedManifest.version !== repoManifest.version) {
    problems.push(`装的版本 ${installedManifest.version ?? '(无)'} ≠ 仓库 ${repoManifest.version}：重新跑 pnpm run pack:local 并安装新 tarball`)
  }
} else {
  // 覆盖模式：磁盘 version 必须等于 profile 的精确 spec，否则管理器下一次 install 会重装。
  const drift = versionDrift(declaredSpec, installedManifest.version)
  if (drift !== null) {
    problems.push(
      `磁盘 version ${drift.diskVersion ?? '(无)'} ≠ profile 声明的 spec ${drift.declaredSpec}：管理器下一次 install 会按 spec 重装，本地改动会消失`,
    )
  }
  let buildInfo = null
  try {
    buildInfo = JSON.parse(await readFile(join(target, '.local-build.json'), 'utf8'))
  } catch {
    // 没有这个文件 = 装着的是 npm 原件（或旧脚本装的副本），下面报出来。
  }
  if (buildInfo === null) {
    problems.push('包内没有 .local-build.json：装着的是 npm 原件或旧脚本装的副本，不是本仓库这次构建')
  } else if (buildInfo.buildVersion !== repoManifest.version) {
    problems.push(`构建版本不一致：仓库 ${repoManifest.version} ≠ 装进去的 ${buildInfo.buildVersion}`)
  }
}

const missing = repoNames.filter((file) => !installedNames.includes(file))
if (missing.length > 0) {
  problems.push(`profile 的 lib/ 里缺 ${missing.length} 个本仓库的文件：${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ' …' : ''}`)
}

const extra = installedNames.filter((file) => !repoNames.includes(file))
if (extra.length > 0) {
  problems.push(`profile 的 lib/ 里多出 ${extra.length} 个本仓库没有的文件：${extra.slice(0, 4).join(', ')}${extra.length > 4 ? ' …' : ''}`)
}

async function hashOf(path) {
  try {
    return createHash('sha256').update(await readFile(path)).digest('hex')
  } catch {
    return undefined
  }
}

let hashMatches = 0
const differing = []
for (const file of repoNames.filter(name => installedNames.includes(name))) {
  const [sourceHash, targetHash] = await Promise.all([hashOf(join(sourceLib, file)), hashOf(join(targetLib, file))])
  if (sourceHash !== undefined && sourceHash === targetHash) {
    hashMatches += 1
  } else {
    differing.push(file)
  }
}
if (differing.length > 0) {
  problems.push(`profile 的 lib/ 有 ${differing.length} 个文件与仓库构建的 SHA-256 不一致：${differing.slice(0, 4).join(', ')}${differing.length > 4 ? ' …' : ''}（需要重新打包并安装当前构建）`)
}

const markerHits = []
for (const file of installedNames) {
  if (!file.endsWith('.js')) continue
  try {
    if ((await readFile(join(targetLib, file), 'utf8')).includes(marker)) markerHits.push(file)
  } catch {
    // 读不了就当作不含，交给下面的判定
  }
}
if (markerHits.length === 0) {
  problems.push(`profile 的 lib/ 里找不到实现标记 ${marker}（说明装着的是别人的构建，比如 npm 上的旧版）`)
}

if (problems.length > 0) {
  console.error(`✗ ${profile} 里的插件不是本仓库的构建产物：`)
  for (const problem of problems) console.error(`  - ${problem}`)
  console.error('处理：本地 tarball 模式先 `pnpm run pack:local` 再装新的 tarball；覆盖模式先 `pnpm run build` 再 `pnpm run install:local`；随后**重启 DSH**（进程里是启动时读入的模块）。')
  process.exit(1)
}

const source = localSpec ? `来源 file:（本地 tarball，${declaredSpec.replace(/^file:/, '')}）` : `来源 npm（spec ${exactVersionOf(declaredSpec) ?? '(范围)'}，覆盖安装）`
console.log(
  `✓ ${profile} 里是 ${installedManifest.name}@${installedManifest.version}，与本仓库 ${repoManifest.version} 一致；${source}；逐文件 SHA-256 ${hashMatches}/${repoNames.length} 一致；标记 ${marker} 命中 ${markerHits.length} 个产物文件。`,
)
console.log('提示：磁盘一致不代表进程里已是这份 —— 装完之后没重启 DSH 的话，还得重启一次。')
