/**
 * What one answer cost, in the unit of the daily token bar.
 *
 * The `usage` event the portal sends at the end of a run only carries the day's totals, with this run's spend already
 * folded in, so it has no per-run figure of its own. The figure the portal folds in comes from the runtime's
 * `agno_run_completed` event, which reaches the browser too and which react-ag-ui keeps on the answer as a `data`
 * part. The same weighting is applied here as in `effectiveTokensFromMetrics` (payload-agents-core): non-cached input
 * and output count in full, cached input at a quarter. A run without real metrics (the portal then estimates) and an
 * answer loaded from history have no such part, and give `null`.
 */
export function answerTokens(content: readonly { type: string; name?: string; data?: unknown }[]): number | null {
  const part = content.find(p => p.type === 'data' && p.name === 'agno_run_completed')
  const metrics = isRecord(part?.data) ? part.data.metrics : undefined
  if (!isRecord(metrics)) return null
  const input = numberOr0(metrics.input_tokens)
  const output = numberOr0(metrics.output_tokens)
  if (typeof metrics.input_tokens !== 'number' && typeof metrics.output_tokens !== 'number') return null
  const cacheRead = numberOr0(metrics.cache_read_tokens)
  return Math.ceil(Math.max(0, input - cacheRead) + cacheRead * 0.25 + output)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function numberOr0(value: unknown): number {
  return typeof value === 'number' ? value : 0
}
