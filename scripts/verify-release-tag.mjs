#!/usr/bin/env node
/**
 * 发布 tag 与 package.json 版本、HEAD 一致性校验。
 *
 * 用法：
 *   node scripts/verify-release-tag.mjs            # 默认读 GITHUB_REF_NAME（tag 工作流）
 *   node scripts/verify-release-tag.mjs v1.30.0    # 本地手工校验
 * 退出码：0 = 一致；1 = 不一致；2 = 用法/环境错。
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
const expectedTag = `v${pkg.version}`

const fromArg = process.argv[2]
const envTag = process.env.GITHUB_REF_NAME
let tag = fromArg ?? envTag
if (tag === undefined && envTag === undefined) {
  try {
    tag = execFileSync('git', ['describe', '--tags', '--exact-match', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    console.error(`无法读取当前 HEAD 的 tag；请显式传入 tag，例如 ${expectedTag}`)
    process.exit(2)
  }
}
if (tag === undefined) {
  console.error(`缺少 tag；期望 ${expectedTag}`)
  process.exit(2)
}

if (tag !== expectedTag) {
  console.error(`✗ tag ${tag} 与 package.json 版本不一致：期望 ${expectedTag}`)
  process.exit(1)
}

let taggedCommit
try {
  taggedCommit = execFileSync('git', ['rev-list', '-n', '1', tag], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  const head = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  if (head !== taggedCommit) {
    console.error(`✗ ${tag} 指向 ${taggedCommit.slice(0, 8)}，但当前 HEAD 是 ${head.slice(0, 8)}`)
    process.exit(1)
  }
} catch (error) {
  console.error(`✗ 无法读取 tag 的提交：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], {
  cwd: REPO_ROOT,
  encoding: 'utf8',
}).trim()
if (dirty !== '') {
  console.error('✗ 工作树有未提交的已跟踪改动：\n' + dirty)
  process.exit(1)
}

console.log(`✓ ${tag} = package.json ${pkg.version}，指向当前 HEAD ${taggedCommit.slice(0, 8)}，已跟踪工作树干净。`)
