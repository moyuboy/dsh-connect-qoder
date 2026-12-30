import { describe, expect, it } from 'vitest'

describe('conversation credit public surface', () => {
  it('no longer exports the unused offline store merge API', async () => {
    // 正式恢复路径是 hydrateCreditState / hydrateConversationCreditStore 配合操作回放；
    // 旧的离线合并 API 没有生产调用，且其语义无法保证与回放一致，必须彻底移除，
    // 不能留下看似可用的坏接口。
    const surface = await import('../src/conversation-credit.ts') as unknown as Record<string, unknown>
    expect(Object.keys(surface)).not.toContain('mergeConversationCreditStores')
    expect(surface['mergeConversationCreditStores']).toBeUndefined()
  })

  it('keeps the production hydration and replay APIs exported', async () => {
    const surface = await import('../src/conversation-credit.ts') as unknown as Record<string, unknown>
    expect(surface['hydrateCreditState']).toBeTypeOf('function')
    expect(surface['hydrateConversationCreditStore']).toBeTypeOf('function')
    expect(surface['applyCreditStateBalanceSample']).toBeTypeOf('function')
  })
})
