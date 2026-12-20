// @vitest-environment jsdom
import { type AssistantClient, type ThreadMessageLike, useAui, useAuiState } from '@assistant-ui/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentThread } from '../components/AgentThread'
import { answerTokens } from '../lib/run-usage'
import { AgentChatProvider, type AgentChatProviderProps } from './AgentChatProvider'

const THREAD = 'escohotado-rag-model:2:c3c98567-bdd2-4b83-a777-99e4af3dfb54'

/**
 * The order the portal's `/api/chat` streams a run in, as Agno emits it: an empty assistant message whose id is the
 * parent of the tool calls, then the answer as a second assistant message.
 */
function productionRun(runId: string) {
  return [
    { type: 'RUN_STARTED', threadId: THREAD, runId },
    { type: 'RAW', event: { event: 'RunStarted', run_id: runId }, source: 'agno' },
    { type: 'TEXT_MESSAGE_START', messageId: `pm-${runId}`, role: 'assistant' },
    { type: 'TEXT_MESSAGE_END', messageId: `pm-${runId}` },
    {
      type: 'TOOL_CALL_START',
      toolCallId: `call-${runId}`,
      toolCallName: 'search_collections',
      parentMessageId: `pm-${runId}`
    },
    { type: 'TOOL_CALL_ARGS', toolCallId: `call-${runId}`, delta: '{"query":"religión"}' },
    { type: 'TOOL_CALL_END', toolCallId: `call-${runId}` },
    {
      type: 'TOOL_CALL_RESULT',
      messageId: `tool-${runId}`,
      toolCallId: `call-${runId}`,
      content: '{"sources":[]}',
      role: 'tool'
    },
    { type: 'TEXT_MESSAGE_START', messageId: `m-${runId}`, role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: `m-${runId}`, delta: 'Escohotado fue ' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: `m-${runId}`, delta: 'un **filósofo**.' },
    { type: 'TEXT_MESSAGE_END', messageId: `m-${runId}` },
    {
      type: 'CUSTOM',
      name: 'agno_run_completed',
      value: { run_id: runId, thread_id: THREAD, metrics: { input_tokens: 2000, output_tokens: 340 } }
    },
    { type: 'CUSTOM', name: 'usage', value: { daily_limit: 100, daily_used: 1, daily_remaining: 99 } },
    { type: 'RUN_FINISHED', threadId: THREAD, runId }
  ]
}

function sseResponse(events: unknown[]): Response {
  const body = events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('')
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function stubChatEndpoint(respond: (runNumber: number) => Response) {
  let runs = 0
  const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.endsWith('/usage')) return Response.json({ daily_limit: 100, daily_used: 0, daily_remaining: 100 })
    if (url.endsWith('/api/mcp-apps'))
      return Response.json({
        uri: 'ui://escohotado/book-passage.html',
        mimeType: 'text/html;profile=mcp-app',
        html: '<p>vista</p>'
      })
    runs++
    return respond(runs)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

let container: HTMLDivElement
let root: Root
let aui: AssistantClient | undefined

const Probe = () => {
  aui = useAui()
  return null
}

function client(): AssistantClient {
  if (!aui) throw new Error('the provider has not rendered yet')
  return aui
}

/** The `threadId` each run was sent with. */
function sentThreadIds(fetchMock: ReturnType<typeof stubChatEndpoint>): string[] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method === 'POST')
    .map(([, init]) => (JSON.parse(String(init?.body)) as { threadId: string }).threadId)
}

const PREVIOUS_THREAD = 'escohotado-rag-model:2:previous'
const previousMessages: ThreadMessageLike[] = [
  { id: 'old-user', role: 'user', content: [{ type: 'text', text: 'Pregunta anterior' }] },
  { id: 'old-answer', role: 'assistant', content: [{ type: 'text', text: 'Respuesta anterior' }] }
]

async function renderProvider(props: Partial<AgentChatProviderProps> = {}) {
  await act(async () => {
    root.render(
      <AgentChatProvider endpoint="/api/chat" agentSlug="escohotado-rag-model" {...props}>
        <Probe />
      </AgentChatProvider>
    )
  })
}

function messageTexts(): string[] {
  return client()
    .thread.getState()
    .messages.map(m => m.content.flatMap(p => (p.type === 'text' ? [p.text] : [])).join(''))
}

async function waitForIdle() {
  await vi.waitFor(() => {
    expect(client().thread.getState().isRunning).toBe(false)
  })
  await act(async () => {})
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  aui = undefined
  vi.unstubAllGlobals()
})

describe('AgentChatProvider', () => {
  it('shows a production-shaped run as one assistant message: tool call and answer together', async () => {
    stubChatEndpoint(n => sseResponse(productionRun(`run${n}`)))
    await renderProvider()

    await act(async () => {
      client().thread.append('¿Qué pensaba de la religión?')
    })
    await waitForIdle()
    await act(async () => {
      client().thread.append('¿Y de la ciencia?')
    })
    await waitForIdle()

    const messages = client().thread.getState().messages
    expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    for (const answer of messages.filter(m => m.role === 'assistant')) {
      const toolCalls = answer.content.filter(p => p.type === 'tool-call')
      const text = answer.content.flatMap(p => (p.type === 'text' ? [p.text] : [])).join('')
      expect(toolCalls).toHaveLength(1)
      expect(toolCalls[0]).toMatchObject({ toolName: 'search_collections', args: { query: 'religión' } })
      expect(text).toBe('Escohotado fue un **filósofo**.')
      expect(answerTokens(answer.content)).toBe(2340)
    }
  })

  it('adopts a conversation that loads after mount and keeps the draft being typed', async () => {
    const fetchMock = stubChatEndpoint(n => sseResponse(productionRun(`run${n}`)))
    await renderProvider()
    await act(async () => {
      client().composer.setText('Y de la cien')
    })

    await renderProvider({ initialThreadId: PREVIOUS_THREAD, initialMessages: previousMessages })
    await vi.waitFor(() => {
      expect(messageTexts()).toEqual(['Pregunta anterior', 'Respuesta anterior'])
    })
    expect(client().composer.getState().text).toBe('Y de la cien')

    await act(async () => {
      client().composer.setText('¿Y de la ciencia?')
      client().composer.send()
    })
    await waitForIdle()
    expect(sentThreadIds(fetchMock)).toEqual([PREVIOUS_THREAD])
    expect(messageTexts().slice(0, 3)).toEqual(['Pregunta anterior', 'Respuesta anterior', '¿Y de la ciencia?'])
  })

  it('keeps the new conversation when a message was sent before the old one loaded', async () => {
    const fetchMock = stubChatEndpoint(n => sseResponse(productionRun(`run${n}`)))
    await renderProvider()
    await act(async () => {
      client().thread.append('Hola')
    })
    await waitForIdle()

    await renderProvider({ initialThreadId: PREVIOUS_THREAD, initialMessages: previousMessages })
    await act(async () => {
      client().thread.append('¿Sigues ahí?')
    })
    await waitForIdle()

    expect(messageTexts()[0]).toBe('Hola')
    expect(messageTexts()).not.toContain('Pregunta anterior')
    expect(sentThreadIds(fetchMock)[1]).toBe(THREAD)
  })

  it('gives a refused message back to the composer, as if it had never been sent', async () => {
    stubChatEndpoint(() => Response.json({ message: 'Has llegado al límite de hoy.' }, { status: 429 }))
    await renderProvider()

    await act(async () => {
      client().composer.setText('¿Qué pensaba de la religión?')
      client().composer.send()
    })
    await waitForIdle()

    await vi.waitFor(() => {
      expect(client().composer.getState().text).toBe('¿Qué pensaba de la religión?')
    })
    expect(client().thread.getState().messages).toEqual([])
  })

  it('keeps a message the agent started on in the thread when the run fails', async () => {
    stubChatEndpoint(() =>
      sseResponse([
        { type: 'RUN_STARTED', threadId: THREAD, runId: 'r1' },
        { type: 'RUN_ERROR', message: 'boom' }
      ])
    )
    await renderProvider()

    await act(async () => {
      client().composer.setText('¿Qué pensaba de la religión?')
      client().composer.send()
    })
    await waitForIdle()
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
    })

    expect(client().composer.getState().text).toBe('')
    expect(messageTexts()[0]).toBe('¿Qué pensaba de la religión?')
  })
})

const PASSAGE_VIEW = 'ui://escohotado/book-passage.html'

/** A run that reads a passage, with the view the portal's chat guard adds after the tool's result. */
function passageRun(runId: string) {
  const call = `call-${runId}`
  const result = JSON.stringify({ collection: 'books_chunk', chunks: [{ id: '18_chunk_4', parent_doc_id: '18' }] })
  return [
    { type: 'RUN_STARTED', threadId: THREAD, runId },
    { type: 'TEXT_MESSAGE_START', messageId: `pm-${runId}`, role: 'assistant' },
    { type: 'TEXT_MESSAGE_END', messageId: `pm-${runId}` },
    { type: 'TOOL_CALL_START', toolCallId: call, toolCallName: 'get_chunks_by_parent', parentMessageId: `pm-${runId}` },
    { type: 'TOOL_CALL_ARGS', toolCallId: call, delta: '{"collection":"books_chunk","parent_doc_id":"18"}' },
    { type: 'TOOL_CALL_END', toolCallId: call },
    { type: 'TOOL_CALL_RESULT', messageId: `tool-${runId}`, toolCallId: call, content: result, role: 'tool' },
    {
      type: 'ACTIVITY_SNAPSHOT',
      messageId: `mcp-app:${call}`,
      activityType: 'mcp-apps',
      content: { toolCallId: call, resourceUri: PASSAGE_VIEW, result: { content: [{ type: 'text', text: result }] } },
      replace: true
    },
    { type: 'TEXT_MESSAGE_START', messageId: `m-${runId}`, role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: `m-${runId}`, delta: 'Dice esto.' },
    { type: 'TEXT_MESSAGE_END', messageId: `m-${runId}` },
    { type: 'RUN_FINISHED', threadId: THREAD, runId }
  ]
}

describe('AgentChatProvider with MCP Apps', () => {
  let rendersViews: boolean | undefined
  const ViewsProbe = () => {
    rendersViews = useAuiState(s => s.tools.mcpApp !== undefined)
    return null
  }

  async function renderThread(props: Partial<AgentChatProviderProps> = {}) {
    // jsdom measures nothing; the thread's viewport only needs to be able to watch.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    await act(async () => {
      root.render(
        <AgentChatProvider endpoint="/api/chat" agentSlug="escohotado-rag-model" {...props}>
          <Probe />
          <ViewsProbe />
          <AgentThread />
        </AgentChatProvider>
      )
    })
  }

  /** Requests the views made to the portal's MCP Apps route. */
  const viewRequests = (fetchMock: ReturnType<typeof stubChatEndpoint>) =>
    fetchMock.mock.calls
      .filter(([input]) => String(input) === '/api/mcp-apps')
      .map(([, init]) => JSON.parse(String(init?.body)) as { method: string; params: unknown })

  it('renders a tool call with a view by asking the portal route for it', async () => {
    const fetchMock = stubChatEndpoint(n => sseResponse(passageRun(`run${n}`)))
    await renderThread({ mcpApps: { url: '/api/mcp-apps' } })
    expect(rendersViews).toBe(true)

    await act(async () => {
      client().thread.append('¿Qué dice del opio?')
    })
    await waitForIdle()

    const answer = client().thread.getState().messages.at(-1)
    const call = answer?.content.find(part => part.type === 'tool-call')
    expect(call).toMatchObject({ toolName: 'get_chunks_by_parent', mcp: { app: { resourceUri: PASSAGE_VIEW } } })
    expect(call?.type === 'tool-call' && call.result).toEqual({
      content: [{ type: 'text', text: expect.stringContaining('18_chunk_4') }]
    })
    await vi.waitFor(() => {
      expect(viewRequests(fetchMock)).toContainEqual({
        method: 'mcp-apps/read-resource',
        params: { uri: PASSAGE_VIEW }
      })
    })
    // The view is not one more card in the folded list of queries.
    expect(container.textContent).not.toContain('get_chunks_by_parent')
  })

  it('leaves tool calls as cards and asks for no view without the option', async () => {
    const fetchMock = stubChatEndpoint(n => sseResponse(passageRun(`run${n}`)))
    await renderThread()
    expect(rendersViews).toBe(false)

    await act(async () => {
      client().thread.append('¿Qué dice del opio?')
    })
    await waitForIdle()

    expect(container.textContent).toContain('get_chunks_by_parent')
    expect(viewRequests(fetchMock)).toEqual([])
  })
})
