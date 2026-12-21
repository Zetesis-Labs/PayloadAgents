import type { Payload, PayloadRequest, TypedUser } from 'payload'
import type { ChatRefusal, RunQuota, RunQuotaState } from '../types'

/** Wire shape of a run quota, as `/usage` and the `CUSTOM usage` event carry it. */
export interface QuotaPayload {
  unit: string
  used: number
  limit: number
  remaining: number
  reset_at: string | null
}

export function quotaPayload(state: RunQuotaState): QuotaPayload {
  return {
    unit: state.unit,
    used: state.used,
    limit: state.limit,
    remaining: Math.max(0, state.limit - state.used),
    reset_at: state.resetAt ?? null
  }
}

export function runQuotaRefusalResponse(refusal: ChatRefusal, state?: RunQuotaState): Response {
  return Response.json(
    {
      error: 'Run quota reached',
      message: refusal.message,
      ...(refusal.action ? { action: refusal.action } : {}),
      ...(refusal.resetAt ? { reset_at: refusal.resetAt } : {}),
      ...(state ? { quota: quotaPayload(state) } : {})
    },
    { status: 429 }
  )
}

export type RunClaimResult =
  | { ok: true; state: RunQuotaState | null; release: () => Promise<void> }
  | { ok: false; response: Response }

const nothingToRelease = async (): Promise<void> => {}

/**
 * Claims one run against the consumer's quota. Without a quota, or for a person whose runs are not counted, the run
 * goes ahead. A quota that cannot be checked refuses the run: an unlimited fallback would let a broken counter
 * hand out free runs.
 */
export async function claimRun(
  runQuota: RunQuota | undefined,
  ctx: { user: TypedUser; payload: Payload; req: PayloadRequest; agentSlug: string }
): Promise<RunClaimResult> {
  if (!runQuota) return { ok: true, state: null, release: nothingToRelease }
  let claim: Awaited<ReturnType<RunQuota['claim']>>
  try {
    claim = await runQuota.claim(ctx)
  } catch (err) {
    ctx.payload.logger.error({ err, agentSlug: ctx.agentSlug }, '[agent-plugin] run quota could not be claimed')
    return { ok: false, response: Response.json({ error: 'AI service temporarily unavailable' }, { status: 503 }) }
  }
  if (!claim) return { ok: true, state: null, release: nothingToRelease }
  if (!claim.allowed) return { ok: false, response: runQuotaRefusalResponse(claim.refusal, claim.state) }
  const release = claim.release
  return {
    ok: true,
    state: claim.state,
    release: release
      ? async () => {
          try {
            await release()
          } catch (err) {
            ctx.payload.logger.error(
              { err, agentSlug: ctx.agentSlug },
              '[agent-plugin] run quota could not be released'
            )
          }
        }
      : nothingToRelease
  }
}

/** The person's quota for the usage bar; `null` when there is none or it cannot be read. */
export async function readRunQuota(
  runQuota: RunQuota | undefined,
  ctx: { user: TypedUser; payload: Payload; agentSlug?: string }
): Promise<QuotaPayload | null> {
  if (!runQuota) return null
  try {
    const state = await runQuota.read(ctx)
    return state ? quotaPayload(state) : null
  } catch (err) {
    ctx.payload.logger.error({ err }, '[agent-plugin] run quota could not be read')
    return null
  }
}
