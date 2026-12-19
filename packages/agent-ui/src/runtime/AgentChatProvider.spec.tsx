// @vitest-environment jsdom
import { type AssistantClient, type ThreadMessageLike, useAui } from '@assistant-ui/react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
