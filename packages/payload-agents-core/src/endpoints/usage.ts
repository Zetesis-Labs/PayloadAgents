/**
 * GET {basePath}/usage[?agentSlug=…] — current daily token budget snapshot, plus
 * the consumer's run quota (`quota`) when there is one for this person, read for
 * the agent whose chat is open when the chat names it.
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

/** The agent whose chat asks for the bar (`?agentSlug=`), so a quota counted by agent shows that agent's own. */
export function openAgent(url: string | undefined): string | undefined {
  if (!url) return undefined
  const slug = new URL(url, 'http://localhost').searchParams.get('agentSlug')?.trim()
  return slug && slug.length <= 200 ? slug : undefined
}

export function createUsageHandler(config: ResolvedPluginConfig): PayloadHandler {
  return async req => {
    const { user, payload } = req
    if (!user) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const userId = getUserId(user)
    const usage = await getTokenUsage(payload, userId, config.getDailyLimit)
    const agentSlug = openAgent(req.url)
    const quota = await readRunQuota(config.runQuota, { user, payload, ...(agentSlug ? { agentSlug } : {}) })

    return Response.json({
      daily_limit: usage.limit,
      daily_used: usage.used,
      daily_remaining: usage.remaining,
      reset_at: usage.reset_at,
      ...(quota ? { quota } : {})
    })
  }
}
