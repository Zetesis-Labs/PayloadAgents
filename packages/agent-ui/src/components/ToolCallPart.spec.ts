import { describe, expect, it } from 'vitest'
import { toolCallQuery } from './ToolCallPart'

describe('toolCallQuery', () => {
  it('reads the query a search tool is running with, partial or complete', () => {
    expect(toolCallQuery({ query: 'relig' })).toBe('relig')
    expect(toolCallQuery({ query: '  religión ', limit: 5 })).toBe('religión')
  })

  it('shows nothing for tools without a text query', () => {
    expect(toolCallQuery(undefined)).toBeNull()
    expect(toolCallQuery({})).toBeNull()
    expect(toolCallQuery({ query: '' })).toBeNull()
    expect(toolCallQuery({ query: 3 })).toBeNull()
    expect(toolCallQuery(['query'])).toBeNull()
    expect(toolCallQuery('{"query":"religión"}')).toBeNull()
  })
})
