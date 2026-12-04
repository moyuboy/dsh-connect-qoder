/**
 * 覆盖安装时的版本决策 —— 纯函数，供 `install-local.mjs` / `verify-installed.mjs`
 * 共用，也是这条不变量的唯一出处。
 *
 * 为什么需要它（2026-12-04 的事故）：profile 的 `package.json` 把本插件钉在精确版本
 * `"@dmh2002/dsh-connect-qoder": "1.27.1"`。我们本地构建的版本是 1.27.2 / 1.27.5，
 * 覆盖安装时连 `package.json` 一起换了，于是磁盘 version ≠ spec；插件管理器或
 * dshmarket 下一次按 spec 跑 `pnpm install` 时，就把 npm 上的 1.27.1 拉回来，
 * 脱敏（scrubOutgoingBody）与 QBot 过滤一起从磁盘上消失 —— 12/4 13:45 与 19:22
 * 两次静默回退都是这么发生的，表现是「每轮请求又被 10605 拒」和「QBot 列又回来了」。
 *
 * 结论：装进去的 version 必须**等于 profile 声明的精确 spec**，让「漂移」不存在，
 * 管理器没有理由重装。构建产物的真实版本写进包内 `.local-build.json`，由
 * `verify:installed` 判真伪。
 */

/**
 * 从依赖 spec 里取出精确版本；范围（`^1.27.0`、`~1.27.0`）、标签（`latest`）、
 * 本地路径（`file:...`）、URL 都返回 null —— 这些 spec 每次 install 都可能换成
 * 别的版本，对齐 version 没有意义。
 */
export function exactVersionOf(spec) {
  if (typeof spec !== 'string') return null
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(spec) ? spec : null
}

/** 装进去的 version：有精确 spec 就对齐到它，否则用本次构建的版本。 */
export function installedVersionOf(declaredSpec, builtVersion) {
  return exactVersionOf(declaredSpec) ?? builtVersion
}

/** 两边是否已经不漂移（verify:installed 的判据 1）。没有精确 spec 时不作判定。 */
export function versionDrift(declaredSpec, diskVersion) {
  const exact = exactVersionOf(declaredSpec)
  if (exact === null) return null
  return exact === diskVersion ? null : { declaredSpec: exact, diskVersion }
}
