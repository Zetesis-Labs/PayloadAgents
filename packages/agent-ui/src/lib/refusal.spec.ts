import { describe, expect, it } from 'vitest'
import { alertForRunError, RUN_FAILED_MESSAGE, refusalFromError } from './refusal'

function httpError(status: number, payload: unknown): Error {
  return Object.assign(new Error(`HTTP ${status}: ${JSON.stringify(payload)}`), { status, payload })
}

describe('refusalFromError', () => {
  it('reads the message, the action and the quota of a run quota refusal', () => {
    const error = httpError(429, {
      error: 'Run quota reached',
      message: 'Has hecho tus 30 preguntas de esta semana.',
      action: { label: 'Conecta el archivo a tu asistente', href: '/conectar-ia' },
      quota: { unit: 'preguntas', used: 30, limit: 30, remaining: 0, reset_at: '2026-12-10T09:00:00.000Z' }
    })
    expect(refusalFromError(error)).toEqual({
      message: 'Has hecho tus 30 preguntas de esta semana.',
      action: { label: 'Conecta el archivo a tu asistente', href: '/conectar-ia' },
      quota: { unit: 'preguntas', used: 30, limit: 30, remaining: 0, reset_at: '2026-12-10T09:00:00.000Z' }
    })
  })

  it('is not a refusal without a message of its own, as the token limit answer', () => {
    expect(refusalFromError(httpError(429, { error: 'Daily token limit reached', limit_info: {} }))).toBeNull()
    expect(refusalFromError(new Error('network down'))).toBeNull()
    expect(refusalFromError('boom')).toBeNull()
  })

  it('drops an action whose link could run code or leave to another origin implicitly', () => {
    for (const href of ['javascript:alert(1)', '//evil.example', 'data:text/html,hi']) {
      const refusal = refusalFromError(httpError(429, { message: 'No.', action: { label: 'Ir', href } }))
      expect(refusal?.action).toBeNull()
    }
    expect(
      refusalFromError(httpError(429, { message: 'No.', action: { label: 'Ir', href: 'https://example.com/x' } }))
        ?.action
    ).toEqual({ label: 'Ir', href: 'https://example.com/x' })
  })

  it('works out what is left when the quota omits it', () => {
    const refusal = refusalFromError(
      httpError(429, { message: 'No.', quota: { unit: 'preguntas', used: 28, limit: 30 } })
    )
    expect(refusal?.quota).toEqual({ unit: 'preguntas', used: 28, limit: 30, remaining: 2, reset_at: null })
  })
})

describe('alertForRunError', () => {
  it('is the refusal itself when the server wrote one for the person', () => {
    const alert = alertForRunError(
      httpError(429, { message: 'Has hecho tus 30 preguntas.', action: { label: 'Conectar', href: '/conectar-ia' } })
    )
    expect(alert).toMatchObject({ message: 'Has hecho tus 30 preguntas.', action: { href: '/conectar-ia' } })
  })

  it('keeps the daily token limit answer, which the alert reads to show when it resets', () => {
    const error = httpError(429, { error: 'Daily token limit reached', limit_info: {} })
    expect(alertForRunError(error)).toEqual({ message: error.message, action: null, quota: null })
  })

  it('says the assistant could not answer, without what went wrong inside, for any other failure', () => {
    for (const error of [
      httpError(503, { error: 'AI service temporarily unavailable' }),
      new Error('The agent could not answer'),
      new Error('Failed to fetch'),
      'boom'
    ]) {
      expect(alertForRunError(error)).toEqual({ message: RUN_FAILED_MESSAGE, action: null, quota: null })
    }
  })
})
