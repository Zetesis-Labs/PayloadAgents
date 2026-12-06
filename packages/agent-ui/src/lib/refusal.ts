import type { LimitAction, QuotaSnapshot } from './types'

/** A run the server refused with a message written for the person (`429` from a run quota). */
export interface ChatRefusal {
  message: string
  action: LimitAction | null
  quota: QuotaSnapshot | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Only links inside the portal or to a web page: the href is rendered as is. */
function isSafeHref(href: string): boolean {
  return (href.startsWith('/') && !href.startsWith('//')) || /^https?:\/\//i.test(href)
}

function actionFrom(value: unknown): LimitAction | null {
  if (!isRecord(value)) return null
  const { label, href } = value
  if (typeof label !== 'string' || !label || typeof href !== 'string' || !isSafeHref(href)) return null
  return { label, href }
}

function quotaFrom(value: unknown): QuotaSnapshot | null {
  if (!isRecord(value)) return null
  const { unit, used, limit, remaining, reset_at } = value
  if (typeof unit !== 'string' || typeof used !== 'number' || typeof limit !== 'number') return null
  return {
    unit,
    used,
    limit,
    remaining: typeof remaining === 'number' ? remaining : Math.max(0, limit - used),
    reset_at: typeof reset_at === 'string' ? reset_at : null
  }
}

/**
 * Reads a refusal out of the error `@ag-ui/client` throws for a non-OK response, which carries the parsed JSON body
 * as `payload`. Anything without a `message` of its own is not a refusal and keeps the generic alert.
 */
export function refusalFromError(error: unknown): ChatRefusal | null {
  if (!isRecord(error) || !isRecord(error.payload)) return null
  const { message, action, quota } = error.payload
  if (typeof message !== 'string' || !message.trim()) return null
  return { message, action: actionFrom(action), quota: quotaFrom(quota) }
}

export const RUN_FAILED_MESSAGE = 'El asistente no ha podido responder. Vuelve a intentarlo en un momento.'

/**
 * What the chat alert says when a run does not go through: the server's own refusal, the daily token limit answer
 * (`LimitAlert` reads it to show when the limit resets), or, for anything else, that the assistant could not answer.
 * Error texts from the server or the network are not written for the person and may say too much.
 */
export function alertForRunError(error: unknown): ChatRefusal {
  const refusal = refusalFromError(error)
  if (refusal) return refusal
  if (error instanceof Error && isRecord(error) && error.status === 429) {
    return { message: error.message, action: null, quota: null }
  }
  return { message: RUN_FAILED_MESSAGE, action: null, quota: null }
}
