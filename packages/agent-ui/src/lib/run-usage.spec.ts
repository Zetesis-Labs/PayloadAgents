import { describe, expect, it } from 'vitest'
import { answerTokens } from './run-usage'

const completed = (metrics: unknown) => ({ type: 'data', name: 'agno_run_completed', data: { run_id: 'r1', metrics } })

describe('answerTokens', () => {
  it('weighs the run metrics the way the daily bar does', () => {
    expect(answerTokens([{ type: 'text' }, completed({ input_tokens: 2000, output_tokens: 340 })])).toBe(2340)
    expect(answerTokens([completed({ input_tokens: 2000, output_tokens: 340, cache_read_tokens: 1000 })])).toBe(1590)
  })

  it('gives nothing without real metrics', () => {
    expect(answerTokens([{ type: 'text' }])).toBeNull()
    expect(answerTokens([{ type: 'data', name: 'usage', data: { daily_used: 5 } }])).toBeNull()
    expect(answerTokens([completed(undefined)])).toBeNull()
    expect(answerTokens([completed({ duration: 3 })])).toBeNull()
  })
})
