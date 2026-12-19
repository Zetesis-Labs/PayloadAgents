import { describe, expect, it } from 'vitest'
import { runStatusLabel } from './run-status'

const search = (query: string, done = false) => ({
  toolName: 'search_collections',
  args: { query },
  ...(done ? { result: '[]' } : {})
})

describe('runStatusLabel', () => {
  it('says it is thinking before anything arrives', () => {
    expect(runStatusLabel({ isRunning: true, hasText: false, toolCalls: [] })).toBe('Pensando…')
  })

  it('names the search running now, or the tool when it has no query', () => {
    expect(
      runStatusLabel({ isRunning: true, hasText: false, toolCalls: [search('religión', true), search('Iglesia')] })
    ).toBe('Buscando "Iglesia"…')
    expect(runStatusLabel({ isRunning: true, hasText: false, toolCalls: [{ toolName: 'get_document' }] })).toBe(
      'Consultando get_document…'
    )
  })

  it('goes back to thinking between the searches and the answer', () => {
    expect(runStatusLabel({ isRunning: true, hasText: false, toolCalls: [search('religión', true)] })).toBe('Pensando…')
  })

  it('shows no line once the answer text is visible or the answer is finished', () => {
    expect(runStatusLabel({ isRunning: true, hasText: true, toolCalls: [search('religión', true)] })).toBeNull()
    expect(runStatusLabel({ isRunning: false, hasText: false, toolCalls: [search('religión')] })).toBeNull()
  })
})
