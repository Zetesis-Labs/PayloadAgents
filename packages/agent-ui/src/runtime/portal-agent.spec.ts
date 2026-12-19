import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPortalAgent } from './portal-agent'

const THREAD = 'escohotado-rag-model:2:c3c98567-bdd2-4b83-a777-99e4af3dfb54'
const RUN = 'mFRCcuL'

/** The event shapes the portal's `/api/chat` streams, as captured from production. */
const productionShapedStream = [
  { type: 'RUN_STARTED', threadId: THREAD, runId: RUN },
  { type: 'RAW', event: { event: 'RunStarted', agent_id: 'escohotado-rag-model', run_id: RUN }, source: 'agno' },
  { type: 'TOOL_CALL_START', toolCallId: 'call-1', toolCallName: 'search_collections', parentMessageId: 'm-1' },
  { type: 'TOOL_CALL_ARGS', toolCallId: 'call-1', delta: '{"query":"religión"}' },
  { type: 'TOOL_CALL_END', toolCallId: 'call-1' },
  { type: 'TOOL_CALL_RESULT', messageId: 'tool-1', toolCallId: 'call-1', content: '{"results":[]}', role: 'tool' },
  { type: 'TEXT_MESSAGE_START', messageId: 'm-2', role: 'assistant' },
  { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-2', delta: 'Escohotado fue ' },
  { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-2', delta: 'un **filósofo**.' },
  { type: 'TEXT_MESSAGE_END', messageId: 'm-2' },
  { type: 'CUSTOM', name: 'agno_run_completed', value: { run_id: RUN } },
  {
    type: 'CUSTOM',
    timestamp: 1797717830000,
    name: 'usage',
    value: { used: 14726, limit: 10000000000, quota: null }
  },
  { type: 'RUN_FINISHED', threadId: THREAD, runId: RUN }
]

function sseResponse(events: unknown[]): Response {
  const body = events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('')
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createPortalAgent', () => {
  it('runs a production-shaped stream: thread id, usage, tool call and answer', async () => {
    const fetchMock = vi.fn(async () => sseResponse(productionShapedStream))
    vi.stubGlobal('fetch', fetchMock)

    const agent = createPortalAgent({ url: '/api/chat', agentSlug: 'escohotado-rag-model' })
    const seen = { threadId: '', custom: [] as string[], finished: 0, errors: 0 }
    agent.subscribe({
      onRunStartedEvent: ({ event }) => {
        seen.threadId = (event as { threadId: string }).threadId
      },
      onCustomEvent: ({ event }) => {
        seen.custom.push((event as { name: string }).name)
      },
      onRunFinishedEvent: () => {
        seen.finished++
      },
      onRunErrorEvent: () => {
        seen.errors++
      }
    })

    await agent.runAgent()

    expect(seen).toEqual({ threadId: THREAD, custom: ['agno_run_completed', 'usage'], finished: 1, errors: 0 })

    const answer = agent.messages.find(m => m.id === 'm-2')
    expect(answer?.content).toBe('Escohotado fue un **filósofo**.')
    const toolCall = agent.messages.flatMap(m => ('toolCalls' in m && m.toolCalls) || []).find(c => c.id === 'call-1')
    expect(toolCall?.function).toEqual({ name: 'search_collections', arguments: '{"query":"religión"}' })
  })

  it('sends the agent slug in forwardedProps', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => sseResponse(productionShapedStream))
    vi.stubGlobal('fetch', fetchMock)

    await createPortalAgent({ url: '/api/chat', agentSlug: 'escohotado-rag-model' }).runAgent()

    const init = fetchMock.mock.calls[0]?.[1]
    const body = JSON.parse(String(init?.body)) as { forwardedProps?: { agentSlug?: string } }
    expect(body.forwardedProps?.agentSlug).toBe('escohotado-rag-model')
  })

  it('keeps the forwardedProps a run already carries', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => sseResponse(productionShapedStream))
    vi.stubGlobal('fetch', fetchMock)

    await createPortalAgent({ url: '/api/chat', agentSlug: 'escohotado-rag-model' }).runAgent({
      forwardedProps: { locale: 'es' }
    })

    const init = fetchMock.mock.calls[0]?.[1]
    const body = JSON.parse(String(init?.body)) as { forwardedProps?: Record<string, unknown> }
    expect(body.forwardedProps).toEqual({ locale: 'es', agentSlug: 'escohotado-rag-model' })
  })
})
