import { describe, expect, it } from 'vitest'

import { exactVersionOf, installedVersionOf, versionDrift } from '../scripts/local-install-plan.mjs'

/**
 * 2026-12-04：本地构建的 1.27.5 被装进 profile 时连 package.json 的 version 一起换了，
 * 于是磁盘 version（1.27.5）≠ profile 声明的 spec（1.27.1）；下一次按 spec 的
 * `pnpm install` 把 npm 上的 1.27.1 拉回来，QBot 过滤与出站脱敏一起消失。
 * 这组用例把「装进去的 version 必须与精确 spec 相等」钉死。
 */
describe('覆盖安装的版本决策', () => {
  it('精确 spec 时，装进去的 version 对齐到 spec，而不是构建版本', () => {
    expect(installedVersionOf('1.27.1', '1.27.5')).toBe('1.27.1')
  })

  it('范围 / 标签 / 本地路径 spec 时退回构建版本（对齐没有意义）', () => {
    for (const spec of ['^1.27.0', '~1.27.0', 'latest', 'file:./vendor/x.tgz', 'github:me/repo']) {
      expect(exactVersionOf(spec)).toBeNull()
      expect(installedVersionOf(spec, '1.27.5')).toBe('1.27.5')
    }
  })

  it('预发布精确版本也算精确', () => {
    expect(installedVersionOf('1.28.0-rc.1', '1.27.5')).toBe('1.28.0-rc.1')
  })

  it('spec 缺失或不是字符串时退回构建版本', () => {
    expect(installedVersionOf(undefined, '1.27.5')).toBe('1.27.5')
    expect(installedVersionOf(null, '1.27.5')).toBe('1.27.5')
    expect(installedVersionOf(1.27, '1.27.5')).toBe('1.27.5')
  })

  it('versionDrift：磁盘与精确 spec 不等就是漂移，相等或无精确 spec 时无声', () => {
    expect(versionDrift('1.27.1', '1.27.5')).toEqual({ declaredSpec: '1.27.1', diskVersion: '1.27.5' })
    expect(versionDrift('1.27.1', '1.27.1')).toBeNull()
    expect(versionDrift('^1.27.0', '1.27.5')).toBeNull()
  })
})
