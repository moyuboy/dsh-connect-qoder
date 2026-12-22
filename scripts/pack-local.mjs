#!/usr/bin/env node
/**
 * 把本仓库打成 tarball，供 DSH 以 **`file:` spec** 安装 —— 这就是「把这个插件转成本地
 * 插件维护」的落地形态。
 *
 * 为什么不直接 `install_bundle` 传目录：DSH 会把目录安装成 `link:`（目录联接）。
 * 但本插件的 peer 依赖（`@deepseek-ai/dsh-llm` / `dsh-llm-pi-ai` 等）必须由 **profile**
 * 解析；联接到仓库时 Node 会从仓库自己的 `node_modules` 解析，于是拿到的是开发树里
 * 另一份 `@deepseek-ai/dsh-llm`，实测激活直接失败：
 * `failed to import: SyntaxError: The requested module '@deepseek-ai/dsh-llm' does not
 * provide an export named 'assertUsableApiKey'`（pnpm 装的时候也警告过：linked in
 * dependency will not resolve the peer dependencies from the target node_modules）。
 *
 * tarball 走的是「解包进 profile 的 store + 由 profile 解析 peer」这条路，与 npm 安装
 * 出来的布局一致，因此能正常激活；同时 profile 的 spec 变成
 * `"@dmh2002/dsh-connect-qoder": "file:D:/…/dmh2002-dsh-connect-qoder-1.27.5-<时间戳>.tgz"`，
 * 插件管理器再怎么按 spec 重装，装的也是**我们这份**，拉不回 npm 上的 1.27.1。
 *
 * 用法：
 *   node scripts/pack-local.mjs   # 校验 lib/ 是最新的 → pnpm pack（prepack 会再构建一次）
 *                                 # → 打上时间戳 → 清理旧包（profile 引用的那个不删）
 */

import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..')
const DIST = join(REPO_ROOT, 'dist')
const KEEP = 3

const manifest = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8'))
const { name, version } = manifest
if (typeof name !== 'string' || typeof version !== 'string') {
  console.error('package.json 缺 name/version，无法打包。')
  process.exit(2)
}

// lib/ 必须比 src/ 新，否则打进去的是旧逻辑 —— 与 install-local 同一条底线。
async function newestMtime(directory) {
  let newest = 0
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name)
    newest = Math.max(newest, entry.isDirectory() ? await newestMtime(full) : (await stat(full)).mtimeMs)
  }
  return newest
}
const newestSource = await newestMtime(join(REPO_ROOT, 'src'))
const libStat = await stat(join(REPO_ROOT, 'lib', 'index.js'))
if (newestSource > libStat.mtimeMs + 1000) {
  console.log('lib/ 比 src/ 旧，先构建（pnpm run build）再打包。')
  process.exit(1)
}

await mkdir(DIST, { recursive: true })
// Windows 上 pnpm 是 .cmd 垫片：Node 18.20 之后不允许直接 spawn .cmd/.bat（execFileSync
// 会抛一个只有 pid:0 的锯齿对象，看不出原因），而 execFileSync('cmd.exe', ['/c', …])
// 又会把命令串里的引号再转义一次，照样失败。所以这里用 execSync 走一层 shell。
const command = `pnpm pack --pack-destination "${DIST}"`
const packed = execSync(command, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  .trim()
  .split(/\r?\n/)
  .filter((line) => line.endsWith('.tgz'))
  .pop()
if (!packed) {
  console.error('pnpm pack 没有报告 tarball 路径，打包失败。')
  process.exit(1)
}

// 时间戳进文件名：内容一变路径就变，pnpm 的 lockfile 因此重新解析，不会拿旧完整性
// 哈希来对不上；同时固定路径会让「改了代码但文件名没变」变成一次难查的安装失败。
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
const bare = name.startsWith('@') ? name.split('/')[1] : name
const finalPath = join(DIST, `${bare}-${version}-${stamp}.tgz`)
await rm(finalPath, { force: true })
await rm(`${finalPath}.sha256`, { force: true })
await rename(packed, finalPath)
const tarballHash = createHash('sha256').update(await readFile(finalPath)).digest('hex')
const shaPath = `${finalPath}.sha256`
await writeFile(shaPath, `${tarballHash}  ${basename(finalPath)}\n`, 'utf8')

// 只留最近 KEEP 个，其余删掉。但**绝不动 profile 正在引用的那个**：profile 的
// package.json 里写着 `file:` 绝对路径，把那个文件删了，下一次 pnpm install 会直接
// 失败（解析不到 tarball），而症状要等到某次重装才出现。
const referenced = await referencedLocalTarballs()
const all = (await readdir(DIST))
  .filter((file) => file.startsWith(`${bare}-${version}-`) && file.endsWith('.tgz'))
  .sort()
  .reverse()
const stale = all.slice(KEEP).filter((file) => !referenced.has(join(DIST, file).replace(/\\/g, '/')))
for (const file of stale) {
  await rm(join(DIST, file), { force: true })
  await rm(join(DIST, `${file}.sha256`), { force: true })
}

/** 扫所有 profile 的 package.json，收集本包以 `file:` 引用的 tarball 绝对路径。 */
async function referencedLocalTarballs() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const found = new Set()
  let profiles = []
  try {
    profiles = await readdir(join(home, 'profiles'), { withFileTypes: true })
  } catch {
    return found
  }
  for (const entry of profiles) {
    if (!entry.isDirectory()) continue
    try {
      const manifest = JSON.parse(await readFile(join(home, 'profiles', entry.name, 'package.json'), 'utf8'))
      const spec = manifest.dependencies?.[name] ?? manifest.devDependencies?.[name]
      if (typeof spec === 'string' && spec.startsWith('file:')) found.add(spec.slice('file:'.length).replace(/\\/g, '/'))
    } catch {
      // profile 里没有 manifest 或没有本包，跳过。
    }
  }
  return found
}

console.log(`tarball  ${finalPath}`)
console.log(`sha256   ${tarballHash}  (${basename(shaPath)})`)
if (stale.length > 0) console.log(`已清理  ${stale.length} 个更早的 tarball（保留最近 ${KEEP} 个）`)
console.log('')
console.log('下一步：让 DSH 以 file: spec 安装它（plugin_manager，需 Full access）：')
console.log(`  action: install_bundle, target: file:${finalPath.replace(/\\/g, '/')}`)
console.log('安装后 `pnpm verify:installed` 应报「来源 file:」，构建版本与仓库一致。')
