import { HttpAgent, type MiddlewareFunction } from '@ag-ui/client'

/**
 * Adds the portal's agent slug to the `forwardedProps` of every run, where the BFF reads it to route the run to the
 * right agent. It changes the outgoing `RunAgentInput` before `HttpAgent` sends it, so the AG-UI wire format stays as
 * it is and nothing else in the input is touched.
 */
export function forwardAgentSlug(agentSlug: string): MiddlewareFunction {
  return (input, next) => next.run({ ...input, forwardedProps: { ...input.forwardedProps, agentSlug } })
}

export interface PortalAgentConfig {
  url: string
  headers?: Record<string, string>
  agentSlug: string
  threadId?: string
}

/** A plain `HttpAgent` for the portal's chat endpoint, with the agent slug added to every run. */
export function createPortalAgent({ url, headers, agentSlug, threadId }: PortalAgentConfig): HttpAgent {
  return new HttpAgent({ url, headers, threadId }).use(forwardAgentSlug(agentSlug))
}
