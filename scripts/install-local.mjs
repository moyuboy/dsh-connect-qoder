#!/usr/bin/env node
/**
 * 把**本仓库构建出来的 lib/**覆盖安装到本机 DSH 的 profile 插件目录。
 *
 * 上游仓库已于 2026-11-20 停止维护（issue #51），所以自用的修法就是「本地构建 +
 * 覆盖安装」。注意两点：
 *
 * 1. **覆盖后必须重启 DSH**。宿主在启动时把插件模块读进进程，文件换了但内存里
 *    还是旧模块 —— 只改文件不重启，症状会一模一样，很容易误判成「补丁没用」。
 * 2. 只覆盖 `lib/`，不碰 profile 里的数据文件（`.qoder-*.json` 在 DSH 家目录，
 *    与插件目录无关）和 `cordis.patch.yml`（那是用户的配置）。
 * 3. **装进去的 `package.json` version 会被改写成 profile 声明的 spec 版本**
 *    （2026-12-04 补）。原因：profile 的 `package.json` 把本插件钉在
 *    `"@dmh2002/dsh-connect-qoder": "1.27.1"`，插件管理器在启动或装卸别的插件时会
 *    按这条 spec 重新 `pnpm install`；一旦磁盘上的 version 与 spec 不一致（我们
 *    之前写成 1.27.2 / 1.27.5），那次 install 就会把 npm 上的 1.27.1 拉回来，脱敏与
 *    QBot 过滤一起消失 —— 19:22 QBot 列复活就是这么来的。让两边 version 相等，
 *    等于让「漂移」不存在，管理器也就没有理由重装。构建产物的真实版本记在包内的
 *    `.local-build.json` 里，供 `pnpm verify:installed` 判真伪。
 *
 * 用法：
 *   node scripts/install-local.mjs               # 默认 profile=desktop
 *   node scripts/install-local.mjs --profile x   # 指定 profile
 *   node scripts/install-local.mjs --dry-run     # 只打印目标路径
 */

import { cp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

import { installedVersionOf } from './local-install-plan.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..')
const PKG_NAME = '@moyuboy2026/dsh-connect-qoder'

const argv = process.argv.slice(2)
const dryRun = argv.includes('--dry-run')
const profileArgIndex = argv.indexOf('--profile')
const profile = profileArgIndex >= 0 ? argv[profileArgIndex + 1] : 'desktop'
if (!profile) {
  console.error('--profile 需要一个名字，例如 --profile desktop')
  process.exit(2)
}

const source = join(REPO_ROOT, 'lib')
const target = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'profiles', profile, 'node_modules', ...PKG_NAME.split('/'))

async function assertDirectory(path, what) {
  try {
    const info = await stat(path)
    if (!info.isDirectory()) throw new Error(`${what} 不是目录：${path}`)
    return info
  } catch (error) {
    throw new Error(`${what} 不存在：${path}（${error instanceof Error ? error.message : String(error)}）`)
  }
}

const sourceInfo = await assertDirectory(source, '构建产物 lib/（先跑 pnpm run build）')

let installedName = ''
try {
  const manifest = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'))
  installedName = `${manifest.name ?? '(未命名)'}@${manifest.version ?? '(无版本)'}`
} catch {
  throw new Error(`未在 profile 里找到已安装的插件：${target}`)
}

// 构建产物必须比源码新，否则装上去的还是旧逻辑 —— 这是最容易被忽略的一步。
const newestSource = await newestMtime(join(REPO_ROOT, 'src'))
if (newestSource > sourceInfo.mtimeMs + 1000) {
  console.error('lib/ 比 src/ 旧，先跑 `pnpm run build` 再安装。')
  process.exit(1)
}

async function newestMtime(directory) {
  let newest = 0
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) {
      newest = Math.max(newest, await newestMtime(full))
      continue
    }
    newest = Math.max(newest, (await stat(full)).mtimeMs)
  }
  return newest
}

console.log(`源     ${source}`)
console.log(`目标   ${target}`)
console.log(`目标现装 ${installedName}`)
if (dryRun) {
  console.log('--dry-run：不做任何改动。')
  process.exit(0)
}

await cp(source, join(target, 'lib'), { recursive: true, force: true })
// 构建产物的 chunk 名带内容哈希：名字一换，旧文件就留在目录里成了死文件。
// profile 的 lib/ 里只有插件代码，所以「源里没有的就删」是安全的。
const fresh = new Set((await readdir(source)).map(String))
let removed = 0
for (const name of await readdir(join(target, 'lib'))) {
  if (fresh.has(name)) continue
  const stale = join(target, 'lib', name)
  await rm(stale, { recursive: true, force: true })
  removed += 1
}
// `package.json` 也要更，否则心跳里上报的还是旧版本号，排障时会看错。但 version
// 必须与 profile 声明的 spec 相等，否则管理器下一次 install 就会把 npm 上的旧版
// 拉回来覆盖（见文件头第 3 条）。
const repoManifest = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8'))
const profileRoot = dirname(dirname(dirname(target)))
let declaredSpec
try {
  const profileManifest = JSON.parse(await readFile(join(profileRoot, 'package.json'), 'utf8'))
  declaredSpec = profileManifest.dependencies?.[PKG_NAME] ?? profileManifest.devDependencies?.[PKG_NAME]
} catch {
  // profile 清单读不到就退回仓库版本：宁可版本不一致（verify 会报出来），也不要写坏文件。
}
const installedVersion = installedVersionOf(declaredSpec, repoManifest.version)
await writeFile(
  join(target, 'package.json'),
  `${JSON.stringify({ ...repoManifest, version: installedVersion }, null, 2)}\n`,
)
// 构建产物的真实身份：verify:installed 靠它 + lib 文件名集合判「磁盘上是不是我这份」。
await writeFile(
  join(target, '.local-build.json'),
  `${JSON.stringify(
    {
      buildVersion: repoManifest.version,
      installedVersion,
      installedAt: new Date().toISOString(),
      libFiles: [...fresh].sort(),
    },
    null,
    2,
  )}\n`,
)
console.log(`已覆盖 lib/（清掉 ${removed} 个旧 chunk）。`)
if (installedVersion !== repoManifest.version) {
  console.log(
    `package.json 的 version 写成 profile 声明的 ${installedVersion}（构建版本 ${repoManifest.version} 记在 .local-build.json）：两边相等，管理器才不会按 spec 把 npm 上的旧版重装回来。`,
  )
} else {
  console.log(`package.json 更新到 ${installedVersion}。`)
}
console.log('**重启 DSH 才会生效**（宿主启动时把模块读进进程）。')
