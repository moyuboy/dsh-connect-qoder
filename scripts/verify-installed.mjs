#!/usr/bin/env node
/**
 * 检查**本机 profile 里装着的插件**是不是本仓库的构建产物。
 *
 * 为什么需要这个脚本：`pnpm install:local` 装好的东西会被 DSH 的插件管理器
 * 在一次普通的「装/卸别的插件」里从 npm 重新拉回旧版本覆盖掉（2026-12-04 13:45
 * 就发生过一次：1.27.2 被换回 1.27.1，脱敏代码从磁盘上消失，于是下一次请求立刻
 * 又被上游 10605 内容准入拒掉）。覆盖是静默的：文件在、版本号变了但没人看，
 * 症状要等到下一个请求才暴露。所以给一条能在 0.2 秒里回答「现在磁盘上是不是
 * 我改的那份」的命令。
 *
 * 判据（四条都要满足）：
 * 1. profile 的 `package.json` 声明的 spec 与磁盘上的 version 相等 —— 两者一旦
 *    不等，管理器下一次 install 就会按 spec 把 npm 上的旧版拉回来（2026-12-04
 *    19:22 就是这样把 1.27.5 换回 1.27.1 的）；
 * 2. 包内 `.local-build.json` 记的构建版本与仓库一致（version 被对齐到 spec 之后，
 *    「装的是哪一次构建」只能靠这个文件回答）；
 * 3. 仓库 `lib/` 里的每个文件名都能在 profile 的 `lib/` 里找到（构建产物 chunk
 *    名带内容哈希，所以「文件名对得上」等价于「字节对得上」）；
 * 4. 关键实现标记在产物里（默认查 `scrubOutgoingBody`，可用 --expect 覆盖）。
 *
 * 用法：
 *   node scripts/verify-installed.mjs                 # 默认 profile=desktop
 *   node scripts/verify-installed.mjs --profile x     # 指定 profile
 *   node scripts/verify-installed.mjs --expect foo    # 换一个实现标记
 *
 * 退出码：0 = 磁盘上是本仓库的构建产物；1 = 不是（或被覆盖了）；2 = 用法/路径错。
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

import { versionDrift } from './local-install-plan.mjs'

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
  console.error(`profile 里没有 lib/：${targetLib}（先跑 pnpm run install:local）`)
  process.exit(1)
}

const problems = []

// 判据 1：spec 与磁盘 version 相等。这条不是形式主义 —— 不等的那一天，管理器
// 就会按 spec 重装，本地改动静默消失。
const profileRoot = dirname(dirname(dirname(target)))
let declaredSpec
try {
  const profileManifest = await readJson(join(profileRoot, 'package.json'), 'profile 的 package.json')
  declaredSpec = profileManifest.dependencies?.[PKG_NAME] ?? profileManifest.devDependencies?.[PKG_NAME]
} catch {
  // 读不到 profile 清单就不做这条判定，交给下面的构建身份检查。
}
const drift = versionDrift(declaredSpec, installedManifest.version)
if (drift !== null) {
  problems.push(
    `磁盘 version ${drift.diskVersion ?? '(无)'} ≠ profile 声明的 spec ${drift.declaredSpec}：管理器下一次 install 会按 spec 重装，本地改动会消失`,
  )
}

// 判据 2：构建产物的真实身份。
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

const missing = repoNames.filter((name) => !installedNames.includes(name))
if (missing.length > 0) {
  problems.push(`profile 的 lib/ 里缺 ${missing.length} 个本仓库的文件：${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ' …' : ''}`)
}

const markerHits = []
for (const name of installedNames) {
  if (!name.endsWith('.js')) continue
  try {
    if ((await readFile(join(targetLib, name), 'utf8')).includes(marker)) markerHits.push(name)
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
  console.error('处理：先 `pnpm run build`，再 `pnpm run install:local`，然后**重启 DSH**（进程里是启动时读入的模块）。')
  process.exit(1)
}

console.log(
  `✓ ${profile} 里是 ${installedManifest.name}@${installedManifest.version}（构建版本 ${buildInfo?.buildVersion ?? '(无记录)'}），与本仓库一致；标记 ${marker} 命中 ${markerHits.length} 个产物文件。`,
)
console.log('提示：磁盘一致不代表进程里已是这份 —— 装完之后没重启 DSH 的话，还得重启一次。')
