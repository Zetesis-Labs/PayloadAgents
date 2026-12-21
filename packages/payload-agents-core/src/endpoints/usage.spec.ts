import { describe, expect, it } from 'vitest'
import { openAgent } from './usage'

describe('the agent whose chat asks for the usage bar', () => {
  it('is read from the query of the request, whatever the form of its address', () => {
    expect(openAgent('https://portal.test/api/chat/usage?agentSlug=oraculo-plus')).toBe('oraculo-plus')
    expect(openAgent('/api/chat/usage?agentSlug=or%C3%A1culo')).toBe('oráculo')
  })

  it('is none when the chat does not name it or names nothing usable', () => {
    expect(openAgent('/api/chat/usage')).toBeUndefined()
    expect(openAgent('/api/chat/usage?agentSlug=')).toBeUndefined()
    expect(openAgent('/api/chat/usage?agentSlug=%20')).toBeUndefined()
    expect(openAgent(`/api/chat/usage?agentSlug=${'a'.repeat(201)}`)).toBeUndefined()
    expect(openAgent(undefined)).toBeUndefined()
  })
})
