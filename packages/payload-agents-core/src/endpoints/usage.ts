/**
 * GET {basePath}/usage — current daily token budget snapshot, plus the
 * consumer's run quota (`quota`) when there is one for this person.
 *
 * Lets the chat UI render the token-usage bar before the user has sent
 * any message. The same shape is later emitted as a `CUSTOM usage`
 * event at the start of every run, so the bar updates live during
 * streaming.
 */

import type { PayloadHandler } from 'payload'
import { readRunQuota } from '../lib/run-quota'
import { getTokenUsage } from '../lib/token-usage'
import { getUserId } from '../lib/user'
import type { ResolvedPluginConfig } from '../types'

export function createUsageHandler(config: ResolvedPluginConfig): PayloadHandler {
  return async req => {
    const { user, payload } = req
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const userId = getUserId(user)
    const usage = await getTokenUsage(payload, userId, config.getDailyLimit)
    const quota = await readRunQuota(config.runQuota, { user, payload })

    return Response.json({
      daily_limit: usage.limit,
      daily_used: usage.used,
      daily_remaining: usage.remaining,
      reset_at: usage.reset_at,
      ...(quota ? { quota } : {})
    })
  }
}
