import { isToolCallRunning, toolCallQuery } from './ToolCallPart'

export interface RunStatusInput {
  /** The answer is still being produced. */
  isRunning: boolean
  /** Some answer text is already visible. */
  hasText: boolean
  toolCalls: readonly { toolName: string; args?: unknown; result?: unknown; isError?: boolean }[]
}

/**
 * The one line that says what an answer in progress is doing now: the search running, another tool being consulted,
 * or thinking before anything has arrived. Once answer text is visible the text speaks for itself, so there is no
 * line, and a finished answer has none either.
 */
export function runStatusLabel({ isRunning, hasText, toolCalls }: RunStatusInput): string | null {
  if (!isRunning) return null
  const current = toolCalls.filter(isToolCallRunning).at(-1)
  if (current) {
    const query = toolCallQuery(current.args)
    return query ? `Buscando "${query}"…` : `Consultando ${current.toolName}…`
  }
  return hasText ? null : 'Pensando…'
}
