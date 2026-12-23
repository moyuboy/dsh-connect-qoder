#!/usr/bin/env node
/**
 * 检查**本机 profile 里装着的插件**是不是本仓库的构建产物。
 *
 * 为什么需要这个脚本：覆盖安装与本地 tarball 安装都可能被别的东西悄悄改掉 ——
 * 2026-12-04 13:45 与 19:22 两次，插件管理器按 profile 的 `"1.27.1"` spec 把 npm 上的
 * 旧版拉了回来，出站脱敏（`scrubOutgoingBody`）与 QBot 过滤从磁盘消失，症状要等到
 * 下一个请求才暴露。所以给一条能在 0.3 秒里回答「现在磁盘上是不是我改的那份」的命令。
 *
 * 现在 profile 的合法装法，脚本都认：
 *
 * - **npm registry 模式（主路径，spec 形如 `^1.30.1` 或精确 `1.30.1`）**：由 DSH
 *   插件管理器从 `@moyuboy2026/dsh-connect-qoder` 安装。DSH 的自动更新只认这种来源或
 *   固定在 commit 上的 Git 安装。
 * - **本地 tarball 模式（开发，spec 形如 `file:D:/…/xxx-1.30.1-<时间戳>.tgz`）**：
 *   由 `pnpm run pack:local` 打包、`plugin_manager install_bundle` 安装。两种方式的
 *   判据都是「装的包名/版本 = 仓库」+「lib 文件名集合一致」+「逐文件 SHA-256 一致」+
 *   「实现标记在场」。哈希是 1.30.0 补上的：只比文件名与 marker 时，同名文件被换掉
 *   （仍有 marker）也能过。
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

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..')
const PKG_NAME = '@moyuboy2026/dsh-connect-qoder'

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

// 装法先分清：file: spec = 本地 tarball；其余以仓库版本为基准核对。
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
if (installedManifest.name !== repoManifest.name) {
  problems.push(`装的包名 ${installedManifest.name ?? '(无)'} ≠ 仓库 ${repoManifest.name}`)
}
if (installedManifest.version !== repoManifest.version) {
  problems.push(
    `装的版本 ${installedManifest.version ?? '(无)'} ≠ 仓库 ${repoManifest.version}：` +
    (localSpec ? '重新跑 pnpm run pack:local 并安装新 tarball' : '等 DSH 更新到该版本，或先发布并更新到本仓库版本'),
  )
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
  console.error('处理：本地 tarball 模式先 `pnpm run pack:local` 再装新的 tarball；registry 模式用 DSH 的更新入口升级到对应版本；随后确认 DSH 已加载新版本。')
  process.exit(1)
}

const source = localSpec
  ? `来源 file:（本地 tarball，${declaredSpec.replace(/^file:/, '')}）`
  : `来源 registry（spec ${typeof declaredSpec === 'string' ? declaredSpec : '(未知)'}）`
console.log(
  `✓ ${profile} 里是 ${installedManifest.name}@${installedManifest.version}，与本仓库 ${repoManifest.version} 一致；${source}；逐文件 SHA-256 ${hashMatches}/${repoNames.length} 一致；标记 ${marker} 命中 ${markerHits.length} 个产物文件。`,
)
console.log('提示：磁盘一致不代表进程里已是这份 —— 装完之后没重启 DSH 的话，还得重启一次。')
