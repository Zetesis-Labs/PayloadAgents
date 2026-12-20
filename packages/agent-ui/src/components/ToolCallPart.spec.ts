import { describe, expect, it } from 'vitest'
import { foldToolCalls, splitToolCalls, toolCallQuery } from './ToolCallPart'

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

describe('foldToolCalls', () => {
  const done = (id: string) => ({ id, result: '[]' })
  const running = (id: string) => ({ id })
  const failed = (id: string) => ({ id, isError: true })
  const ids = (calls: readonly { id: string }[]) => calls.map(c => c.id)

  it('shows a single call as it is, with nothing to unfold', () => {
    expect(foldToolCalls([running('a')], false)).toEqual({ visible: [running('a')], foldable: false })
    expect(foldToolCalls([], false)).toEqual({ visible: [], foldable: false })
  })

  it('shows only the call running now while folded', () => {
    const folded = foldToolCalls([done('a'), failed('b'), running('c')], false)
    expect(ids(folded.visible)).toEqual(['c'])
    expect(folded.foldable).toBe(true)
    expect(ids(foldToolCalls([done('a'), running('b'), done('c')], false).visible)).toEqual(['b'])
    expect(ids(foldToolCalls([running('a'), running('b'), done('c')], false).visible)).toEqual(['b'])
  })

  it('shows the last call once all have finished', () => {
    expect(ids(foldToolCalls([done('a'), done('b'), failed('c')], false).visible)).toEqual(['c'])
  })

  it('shows every call in order when expanded', () => {
    const expanded = foldToolCalls([done('a'), running('b'), done('c')], true)
    expect(ids(expanded.visible)).toEqual(['a', 'b', 'c'])
    expect(expanded.foldable).toBe(true)
  })
})

describe('splitToolCalls', () => {
  const search = { toolCallId: 'a', result: 'r' }
  const passage = { toolCallId: 'b', result: 'r', mcp: { app: { resourceUri: 'ui://escohotado/book-passage.html' } } }
  const notAView = { toolCallId: 'c', result: 'r', mcp: { app: { resourceUri: 'https://example.com/x.html' } } }

  it('shows views apart from the cards, which still fold among themselves', () => {
    const { views, cards } = splitToolCalls([search, passage, notAView], true)
    expect(views.map(call => call.toolCallId)).toEqual(['b'])
    expect(cards.map(call => call.toolCallId)).toEqual(['a', 'c'])
    expect(foldToolCalls(cards, false).visible.map(call => call.toolCallId)).toEqual(['c'])
  })

  it('leaves every call a card when the chat renders no views', () => {
    expect(splitToolCalls([search, passage], false)).toEqual({ views: [], cards: [search, passage] })
  })
})
