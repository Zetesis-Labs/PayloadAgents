import type { Payload, PayloadRequest, TypedUser } from 'payload'
import { describe, expect, it, vi } from 'vitest'
import type { RunQuota, RunQuotaClaim } from '../types'
import { usagePayload } from './agui-passthrough'
import { claimRun, readRunQuota } from './run-quota'

function fakeContext() {
  const error = vi.fn()
  const payload = { logger: { error } } as unknown as Payload
  return {
    error,
    ctx: { user: { id: 7 } as unknown as TypedUser, payload, req: {} as PayloadRequest, agentSlug: 'oraculo' }
  }
}

function quotaClaiming(claim: RunQuota['claim']): RunQuota {
  return { read: async () => null, claim }
}

const state = { unit: 'preguntas', used: 3, limit: 30 }

describe('claimRun', () => {
  it('lets the run through when the consumer has no run quota', async () => {
    const result = await claimRun(undefined, fakeContext().ctx)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.state).toBeNull()
  })

  it('lets the run through for a person whose runs are not counted', async () => {
    const result = await claimRun(
      quotaClaiming(async () => null),
      fakeContext().ctx
    )
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.state).toBeNull()
  })

  it('passes the claimed state on and gives the run back on release', async () => {
    const release = vi.fn(async () => {})
    const result = await claimRun(
      quotaClaiming(async () => ({ allowed: true, state, release })),
      fakeContext().ctx
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.state).toEqual(state)
    await result.release()
    expect(release).toHaveBeenCalledOnce()
  })

  it('answers 429 with the refusal written by the consumer', async () => {
    const refused: RunQuotaClaim = {
      allowed: false,
      refusal: {
        message: 'Has hecho tus 30 preguntas de esta semana.',
        action: { label: 'Conecta el archivo', href: '/conectar-ia' },
        resetAt: '2026-12-10T09:00:00.000Z'
      },
      state: { ...state, used: 30, resetAt: '2026-12-10T09:00:00.000Z' }
    }
    const result = await claimRun(
      quotaClaiming(async () => refused),
      fakeContext().ctx
    )
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.response.status).toBe(429)
    expect(await result.response.json()).toEqual({
      error: 'Run quota reached',
      message: 'Has hecho tus 30 preguntas de esta semana.',
      action: { label: 'Conecta el archivo', href: '/conectar-ia' },
      reset_at: '2026-12-10T09:00:00.000Z',
      quota: { unit: 'preguntas', used: 30, limit: 30, remaining: 0, reset_at: '2026-12-10T09:00:00.000Z' }
    })
  })

  it('refuses with 503 and logs when the quota cannot be checked', async () => {
    const { ctx, error } = fakeContext()
    const result = await claimRun(
      quotaClaiming(async () => {
        throw new Error('db down')
      }),
      ctx
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.response.status).toBe(503)
    expect(error).toHaveBeenCalledOnce()
  })

  it('logs a failed release instead of throwing', async () => {
    const { ctx, error } = fakeContext()
    const result = await claimRun(
      quotaClaiming(async () => ({
        allowed: true,
        state,
        release: async () => {
          throw new Error('db down')
        }
      })),
      ctx
    )
    if (!result.ok) throw new Error('expected the run to be allowed')
    await expect(result.release()).resolves.toBeUndefined()
    expect(error).toHaveBeenCalledOnce()
  })
})

describe('readRunQuota', () => {
  it('tells the consumer which agent is open, so it can show that agent\'s own quota', async () => {
    const read = vi.fn(async () => ({ unit: 'preguntas', used: 2, limit: 5 }))
    const { ctx } = fakeContext()
    const quota = await readRunQuota({ read, claim: async () => null }, { ...ctx, agentSlug: 'oraculo-plus' })
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ agentSlug: 'oraculo-plus' }))
    expect(quota).toMatchObject({ used: 2, limit: 5 })
  })

  it('returns the wire shape with what is left', async () => {
    const quota: RunQuota = { read: async () => state, claim: async () => null }
    expect(await readRunQuota(quota, fakeContext().ctx)).toEqual({
      unit: 'preguntas',
      used: 3,
      limit: 30,
      remaining: 27,
      reset_at: null
    })
  })

  it('returns null and logs when the quota cannot be read', async () => {
    const { ctx, error } = fakeContext()
    const quota: RunQuota = {
      read: async () => {
        throw new Error('db down')
      },
      claim: async () => null
    }
    expect(await readRunQuota(quota, ctx)).toBeNull()
    expect(error).toHaveBeenCalledOnce()
  })
})

describe('usagePayload', () => {
  const usage = { limit: 1000, used: 100, remaining: 900, reset_at: '2026-12-07T00:00:00.000Z' }

  it('leaves the token snapshot as it was without a quota', () => {
    expect(usagePayload(usage, 50)).toEqual({
      daily_limit: 1000,
      daily_used: 150,
      daily_remaining: 850,
      reset_at: '2026-12-07T00:00:00.000Z'
    })
  })

  it('adds the claimed quota so the bar moves after each run', () => {
    expect(usagePayload(usage, 0, { ...state, used: 4 }).quota).toEqual({
      unit: 'preguntas',
      used: 4,
      limit: 30,
      remaining: 26,
      reset_at: null
    })
  })
})
