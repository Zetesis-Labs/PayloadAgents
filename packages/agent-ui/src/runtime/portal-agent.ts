import { HttpAgent } from '@ag-ui/client'

/** Minimal message shape the HttpAgent accepts at construction time. */
export interface AGUIMessage {
  id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
}

/**
 * `HttpAgent` subclass that injects portal-specific fields into every
 * `RunAgentInput` without breaking the AG-UI wire format.
 */
export class PortalAgent extends HttpAgent {
  readonly _portalAgentSlug: string

  constructor(config: {
    url: string
    headers?: Record<string, string>
    agentSlug: string
    threadId?: string
    initialMessages?: AGUIMessage[]
  }) {
    super({
      url: config.url,
      headers: config.headers,
      threadId: config.threadId,
      initialMessages: config.initialMessages as never
    })
    this._portalAgentSlug = config.agentSlug
  }

  protected override prepareRunAgentInput(
    parameters?: Parameters<HttpAgent['runAgent']>[0]
  ): ReturnType<HttpAgent['prepareRunAgentInput']> {
    const input = (
      HttpAgent.prototype as unknown as { prepareRunAgentInput: HttpAgent['prepareRunAgentInput'] }
    ).prepareRunAgentInput.call(this, parameters)
    const existing = (input as { forwardedProps?: Record<string, unknown> }).forwardedProps ?? {}
    return {
      ...input,
      forwardedProps: { ...existing, agentSlug: this._portalAgentSlug }
    }
  }
}
