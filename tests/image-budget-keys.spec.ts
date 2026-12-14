import { describe, expect, it } from 'vitest'
import { REQUEST_IMAGE_BUDGETS } from '../src/adapter.ts'

/**
 * `REQUEST_IMAGE_BUDGETS` 是**手写的** resolved profile 片段：插件不走宿主的
 * `resolveProfile`，所以宿主那边的默认值（`?? 50`、`?? 1 MiB`）永远不会替我们跑。
 * 少一个键不会抛错，只会静默地少一道上限 —— 这正是本文件要挡的东西。
 *
 * 0.3.0 线的两处改名（`dsh-llm-pi-ai/src/config.ts`）：
 * - `requestImageBudgetCount: number` 变成**必填**（`:236`）；
 * - resolved 类型里 `requestImageMaxBytes` 被 `maxImageBytes` 取代
 *   （`:220` 的 `Omit`、`:601` 的映射）。
 *
 * 两个名字都保留，是为了同一份代码在 0.2.x 与 0.3.x 的宿主上都能编译、且读到
 * 同一个上限值。变异检查：删掉 `maxImageBytes` → 本条红；把它的值改成别的 →
 * `maxImageBytes === requestImageMaxBytes` 那条红。
 */
describe('outgoing image budgets', () => {
  it('carries the count bound 0.3.0 requires', () => {
    expect(typeof REQUEST_IMAGE_BUDGETS.requestImageBudgetCount).toBe('number')
    expect(REQUEST_IMAGE_BUDGETS.requestImageBudgetCount).toBeGreaterThan(0)
  })

  it('declares the per-image cap under both host names', () => {
    expect(REQUEST_IMAGE_BUDGETS.maxImageBytes).toBe(REQUEST_IMAGE_BUDGETS.requestImageMaxBytes)
  })

  it('lets at least one image of the per-image cap fit the request budget', () => {
    expect(REQUEST_IMAGE_BUDGETS.maxRequestImageBytes).toBeGreaterThanOrEqual(REQUEST_IMAGE_BUDGETS.maxImageBytes)
  })

  it('counts at least one offload quantum', () => {
    expect(REQUEST_IMAGE_BUDGETS.imageOffloadCountQuantum).toBeGreaterThan(0)
    expect(REQUEST_IMAGE_BUDGETS.maxRequestImages).toBeGreaterThanOrEqual(REQUEST_IMAGE_BUDGETS.imageOffloadCountQuantum)
  })
})
