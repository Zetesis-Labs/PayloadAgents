import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { calculateLlmCost } from './cost-calculator'

const tokens = { input: 1000, output: 500 }

describe('calculateLlmCost inherited Object property names', () => {
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
  })

  it('returns 0 and warns once for constructor', () => {
    expect(calculateLlmCost('openai', 'constructor', tokens)).toBe(0)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('returns 0 and warns once for openai/toString', () => {
    expect(calculateLlmCost('openai', 'openai/toString', tokens)).toBe(0)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('treats inherited names as unknown when extraPricing is supplied', () => {
    const extra = { 'custom-model': { input: 1, output: 1 } }
    expect(calculateLlmCost('openai', 'constructor', tokens, extra)).toBe(0)
    expect(calculateLlmCost('openai', 'openai/toString', tokens, extra)).toBe(0)
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('keeps known, prefixed and overridden model costs', () => {
    const expected = 1000 * (2.5 / 1_000_000) + 500 * (10 / 1_000_000)
    expect(calculateLlmCost('openai', 'gpt-4o', tokens)).toBeCloseTo(expected)
    expect(calculateLlmCost('openai', 'openai/gpt-4o', tokens)).toBeCloseTo(expected)
    expect(calculateLlmCost('openai', 'gpt-4o', tokens, { 'gpt-4o': { input: 1, output: 2 } })).toBe(1000 * 1 + 500 * 2)
    expect(warn).not.toHaveBeenCalled()
  })
})
