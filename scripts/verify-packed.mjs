#!/usr/bin/env node
/**
 * 校验刚打出来的发布 tarball：**文件清单 = package.json files 的展开结果**，
 * 且每个文件的字节与仓库当前工作树一致。
 *
 * 为什么不能只信 `npm pack --dry-run` 的终端输出：那只是打印，不会失败；
 * 而隐私护栏（tests/privacy.spec.ts）扫的是 git 可见文件 + lib，不是 tarball。
 * 这里把 tarball 解开，逐文件与已经过隐私扫描的仓库文件比对，任何「清单里
 * 多塞了 tests/scripts/docs/audit/.env/旧备份，或被同名替换」的情况都会红。
 *
 * 用法：
 *   node scripts/verify-packed.mjs                 # 校验 dist/ 下最新的 tgz
 *   node scripts/verify-packed.mjs path/to/x.tgz
 * 退出码：0 = 通过；1 = 清单或内容不一致；2 = 用法/路径错。
 */

import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..')
const DIST = join(REPO_ROOT, 'dist')

async function listFiles(dir, prefix = '') {
  const out = []
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const rel = prefix === '' ? entry.name : `${prefix}${entry.name}`
    if (entry.isDirectory()) out.push(...await listFiles(join(dir, entry.name), `${rel}/`))
    else if (entry.isFile()) out.push(rel)
  }
  return out
}

async function newestTarball() {
  let names = []
  try {
    names = (await readdir(DIST)).filter(name => name.endsWith('.tgz')).sort()
  } catch {
    // 落到下面的统一提示
  }
  if (names.length === 0) return undefined
  return join(DIST, names[names.length - 1])
}

function toPosix(path) {
  return path.split(sep).join('/')
}

const allowedRootFiles = new Set([
  'package.json',
  'README.md',
  'README.en.md',
  'CHANGELOG.md',
  'THIRD_PARTY_NOTICES.md',
  'LICENSE',
  'screenshots.json',
  'cordis.patch.yml',
])

/** 不该出现在发布包里的路径段；即使 files 清单今后误加，也要在这里拦住。 */
function allowedPackedPath(rel) {
  if (allowedRootFiles.has(rel)) return true
  const parts = rel.split('/')
  if (parts[0] === 'docs') return parts[1] === 'assets' || (parts.length === 2 && parts[1].endsWith('.md'))
  return ['lib', 'locale', 'icons'].includes(parts[0] ?? '')
}

const arg = process.argv[2]
const tarball = arg !== undefined ? resolve(process.cwd(), arg) : await newestTarball()
if (tarball === undefined) {
  console.error('dist/ 下没有 .tgz。先跑 `pnpm pack --pack-destination dist`（或 `pnpm run pack:local`）。')
  process.exit(2)
}
try {
  await stat(tarball)
} catch {
  console.error(`找不到 tarball：${tarball}`)
  process.exit(2)
}

const tempDir = await mkdtemp(join(tmpdir(), 'dsh-connect-qoder-packed-'))
let problems = []
try {
  // Windows 10+ 自带 bsdtar，GitHub ubuntu 也有 tar；不引入 npm 依赖。
  execFileSync('tar', ['-xzf', tarball, '-C', tempDir], { stdio: 'inherit' })
  const pkgDir = join(tempDir, 'package')
  const pkg = JSON.parse(await readFile(join(pkgDir, 'package.json'), 'utf8'))
  const repoManifest = JSON.parse(await readFile(join(REPO_ROOT, 'package.json'), 'utf8'))
  if (pkg.name !== repoManifest.name || pkg.version !== repoManifest.version) {
    problems.push(`tarball 身份不符：${pkg.name}@${pkg.version} ≠ ${repoManifest.name}@${repoManifest.version}`)
  }

  const actual = await listFiles(pkgDir)
  const actualSet = new Set(actual.map(toPosix))

  const expected = new Set(['package.json'])
  for (const entry of Array.isArray(pkg.files) ? pkg.files : []) {
    const rel = String(entry).replace(/\\/g, '/')
    const abs = join(REPO_ROOT, ...rel.split('/'))
    let info
    try {
      info = await stat(abs)
    } catch {
      problems.push(`files 清单里的路径在仓库不存在：${rel}`)
      continue
    }
    if (info.isDirectory()) {
      for (const file of await listFiles(abs)) expected.add(toPosix(join(rel, file)))
    } else {
      expected.add(rel)
    }
  }

  for (const rel of [...actualSet].sort()) {
    if (!allowedPackedPath(rel)) problems.push(`tarball 里有不在允许清单内的路径：${rel}`)
    if (/(^|\/)(tests?|scripts?|src|node_modules|\.git|\.github)(\/|$)/u.test(rel) || /(^|\/)docs\/audit(\/|$)/u.test(rel)) {
      problems.push(`tarball 里有禁止发布的目录/文件：${rel}`)
    }
    if (!expected.has(rel) && allowedPackedPath(rel)) problems.push(`tarball 里有 files 清单之外的文件：${rel}`)
  }
  for (const rel of [...expected].sort()) {
    if (!actualSet.has(rel)) problems.push(`tarball 缺少 files 清单里的文件：${rel}`)
  }

  let matched = 0
  for (const rel of [...actualSet].sort()) {
    if (!allowedPackedPath(rel)) continue
    const repoPath = join(REPO_ROOT, ...rel.split('/'))
    let repoBytes
    let packedBytes
    try {
      ;[repoBytes, packedBytes] = await Promise.all([readFile(repoPath), readFile(join(pkgDir, ...rel.split('/')))])
    } catch {
      problems.push(`无法逐字节比对：${rel}`)
      continue
    }
    let equal = repoBytes.equals(packedBytes)
    if (!equal && rel === 'package.json') {
      // npm pack 会从发布包内的 package.json 删除生命周期脚本 `prepack`
      //（npm 自己会读它，但不会把它留给消费者）。除这一项外，身份、files、
      // exports、dependencies、peerDependencies、engines 等都必须逐项一致。
      try {
        const strip = (value) => {
          const copy = JSON.parse(JSON.stringify(value))
          if (copy.scripts && typeof copy.scripts === 'object') delete copy.scripts.prepack
          return copy
        }
        equal = isDeepStrictEqual(
          strip(JSON.parse(repoBytes.toString('utf8'))),
          strip(JSON.parse(packedBytes.toString('utf8'))),
        )
      } catch {
        equal = false
      }
    }
    if (!equal) problems.push(`tarball 里的文件与仓库字节不一致：${rel}`)
    else matched += 1
  }

  if (problems.length > 0) {
    console.error(`✗ ${basename(tarball)} 发布包校验未通过：`)
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exitCode = 1
  } else {
    console.log(`✓ ${basename(tarball)}：${actualSet.size} 个文件全部在 files 清单/允许目录内，且与仓库字节一致（${matched} 个文件逐字节比对通过；lib/ 哈希与仓库构建一致）。`)
  }
} finally {
  await rm(tempDir, { recursive: true, force: true })
}
