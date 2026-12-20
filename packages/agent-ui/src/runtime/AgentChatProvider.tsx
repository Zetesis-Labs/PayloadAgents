'use client'

import type { ThreadHistoryAdapter } from '@assistant-ui/core'
import {
  type AssistantRuntime,
  AssistantRuntimeProvider,
  AuiConfig,
  ExportedMessageRepository,
  McpAppRenderer,
  type McpAppSandboxConfig,
  McpAppsRemoteHost,
  type ThreadMessageLike,
  type ThreadRuntime,
  Tools
} from '@assistant-ui/react'
import { useAgUiRuntime } from '@assistant-ui/react-ag-ui'
import {
  createContext,
  type FC,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { alertForRunError, RUN_FAILED_MESSAGE } from '../lib/refusal'
import type { LimitAction, LinkComponent, UsageSnapshot } from '../lib/types'
import { chatLookOfDocument, type McpAppTheme, mcpAppHostContext } from './mcp-app-host-context'
import { createPortalAgent } from './portal-agent'

/**
 * AgentChatProvider — wires an AG-UI compliant endpoint into an
 * assistant-ui 0.15 runtime via the official `@assistant-ui/react-ag-ui`
 * adapter. The transport is `@ag-ui/client`'s `HttpAgent` with a middleware
 * that adds `forwardedProps.agentSlug` to every run so the portal BFF can
 * route to the correct agent without leaking that field outside the AG-UI
 * `RunAgentInput` shape.
 *
 * Tool calls and their results travel through assistant-ui's native
 * tool-call message parts: register a part component via
 * `MessagePrimitive.Parts components.tools.Fallback` to render them.
 * Sources are parsed from the tool result inside the part renderer.
 *
 * Custom events:
 *   - `usage` (from BFF)              → setUsage, drives the budget bar.
 *   - `agno_run_completed` (from BFF) → forwarded for downstream
 *     telemetry; the canonical ledger is updated server-side, this is
 *     just for clients that want to react to it.
 */

export interface AgentChatContextValue {
  usage: UsageSnapshot | null
  limitError: string | null
  /** Clearing the error (`null`) clears its action too. */
  setLimitError: (msg: string | null) => void
  /** The way out the server offered with its refusal, if any. */
  limitAction: LimitAction | null
  threadId: string | null
  agentName?: string
  generateHref?: GenerateHref
  LinkComponent?: LinkComponent
  /** Increments after every completed run; consumers like the thread
   *  list use it to refetch when a new conversation has appeared. */
  runCount: number
}

const AgentChatContext = createContext<AgentChatContextValue | null>(null)

export function useAgentChat(): AgentChatContextValue {
  const ctx = useContext(AgentChatContext)
  if (!ctx) throw new Error('useAgentChat must be used inside <AgentChatProvider>')
  return ctx
}

export type GenerateHref = (props: { type: string; value: { id: number; slug?: string | null } }) => string

export interface AgentChatProviderProps {
  endpoint: string
  agentSlug: string
  agentName?: string
  generateHref?: GenerateHref
  LinkComponent?: LinkComponent
  /**
   * The conversation to continue. It may arrive after mount (the wrapper's autoload does that): while nothing has
   * been sent yet, the provider adopts it without remounting, so a draft in the composer stays where it is.
   */
  initialThreadId?: string
  /** The messages of `initialThreadId`, loaded into the thread through the history adapter. */
  initialMessages?: ThreadMessageLike[]
  /** Extra headers forwarded with every request (e.g. embed JWT). */
  headers?: Record<string, string>
  /**
   * MCP Apps: tool calls that carry a `ui://` view (an `mcp-apps` activity or `_meta.ui.resourceUri` on their result)
   * render it inside the answer, in a sandboxed frame. `url` is the portal route that answers the view's requests
   * (`McpAppsRemoteHost`): it must check who asks and which tools and views they may reach. Without it, tool calls
   * render as before.
   */
  mcpApps?: McpAppsOptions
  children: ReactNode
}

export interface McpAppsOptions {
  url: string
  /** Tallest a view grows inside the answer, in pixels. */
  maxHeight?: number
  /**
   * Where the views' frame is isolated. By default assistant-ui loads its Safe Content Frame shim from
   * `scf.auiusercontent.com`; `unsafeShimDomain` serves it from a domain the portal hosts instead, which must be on the
   * Public Suffix List for the isolation to hold.
   */
  sandbox?: McpAppSandboxConfig
  /**
   * The theme views are told to use, `light` by default. Views also get the chat card's colours and font, read from
   * the page when the chat mounts.
   */
  theme?: McpAppTheme
}

const MCP_APP_HOST_INFO = { name: '@zetesis/agent-ui', version: '0.1' }
const MCP_APP_LOADING = <p className="px-3 py-2 text-xs text-muted-foreground">Abriendo la vista…</p>
const MCP_APP_FAILED = (
  <p className="px-3 py-2 text-xs text-muted-foreground">No se pudo abrir la vista de esta consulta.</p>
)

/** The `tools` scope that renders MCP Apps, or nothing when the chat has none. */
function useMcpAppsConfig(mcpApps: McpAppsOptions | undefined) {
  const url = mcpApps?.url
  const maxHeight = mcpApps?.maxHeight ?? 640
  const sandbox = mcpApps?.sandbox
  const theme = mcpApps?.theme ?? 'light'
  return useMemo(
    () =>
      url
        ? AuiConfig({
            tools: Tools({
              mcpApp: McpAppRenderer({
                host: McpAppsRemoteHost({ url }),
                hostInfo: MCP_APP_HOST_INFO,
                maxHeight,
                sandbox,
                hostContext: mcpAppHostContext(theme, chatLookOfDocument()),
                loadingFallback: MCP_APP_LOADING,
                errorFallback: MCP_APP_FAILED
              })
            })
          })
        : undefined,
    [url, maxHeight, sandbox, theme]
  )
}

/**
 * Hands a message the server refused before running anything back to the composer, the way assistant-ui does for a
 * `MessageNotSentError` (which the AG-UI runtime never raises): the question and its empty answer leave the thread
 * and the text goes back into the composer, so it can be sent again. Nothing happens if the person is already
 * typing something else or the answer has any content.
 */
async function returnUnsentMessage(thread: ThreadRuntime): Promise<void> {
  const { messages, isRunning } = thread.getState()
  if (isRunning || thread.composer.getState().text.trim() !== '') return

  let userIndex = messages.length - 1
  while (userIndex >= 0 && messages[userIndex]?.role !== 'user') userIndex--
  const question = messages[userIndex]
  if (!question) return
  const answers = messages.slice(userIndex + 1)
  const answered = answers.some(
    m => m.role !== 'assistant' || m.content.some(part => part.type !== 'text' || part.text.trim() !== '')
  )
  if (answered) return
  const text = question.content.flatMap(part => (part.type === 'text' ? [part.text] : [])).join('')
  if (text.trim() === '') return

  try {
    for (const answer of answers.reverse()) await thread.deleteMessage(answer.id)
    await thread.deleteMessage(question.id)
  } catch (err) {
    console.error('[AgentChatProvider] could not take the unsent message out of the thread:', err)
  }
  thread.composer.setText(text)
}

export const AgentChatProvider: FC<AgentChatProviderProps> = ({
  endpoint,
  agentSlug,
  agentName,
  generateHref,
  LinkComponent,
  initialThreadId,
  initialMessages,
  headers,
  mcpApps,
  children
}) => {
  const [usage, setUsage] = useState<UsageSnapshot | null>(null)
  const [limitError, setLimitErrorState] = useState<string | null>(null)
  const [limitAction, setLimitAction] = useState<LimitAction | null>(null)
  const [threadId, setThreadId] = useState<string | null>(initialThreadId ?? null)

  const setLimitError = useCallback((msg: string | null) => {
    setLimitErrorState(msg)
    if (msg === null) setLimitAction(null)
  }, [])

  const usageUrl = endpoint.endsWith('/') ? `${endpoint}usage` : `${endpoint}/usage`

  const refreshUsage = useCallback(
    (isCurrent: () => boolean = () => true) => {
      fetch(usageUrl, headers ? { headers } : undefined)
        .then(r => (r.ok ? (r.json() as Promise<UsageSnapshot>) : null))
        .then(data => {
          if (isCurrent() && data) setUsage(data)
        })
        .catch(() => {})
    },
    [usageUrl, headers]
  )

  // A failed run may have been given back to the person's quota, so the bar is read again.
  const showRunError = useCallback(
    (err: unknown) => {
      const alert = alertForRunError(err)
      setLimitErrorState(alert.message)
      setLimitAction(alert.action)
      const quota = alert.quota
      if (quota) setUsage(current => (current ? { ...current, quota } : current))
      else refreshUsage()
    },
    [refreshUsage]
  )
  const [runCount, setRunCount] = useState(0)

  // The runtime sends the thread's own messages on every run, so the agent only needs the thread id. A thread id
  // that arrives later is adopted below instead of building a new agent.
  const threadIdAtMount = useRef(initialThreadId)
  const agent = useMemo(
    () => createPortalAgent({ url: endpoint, headers, agentSlug, threadId: threadIdAtMount.current }),
    [endpoint, headers, agentSlug]
  )

  // Eager-load the daily budget snapshot.
  useEffect(() => {
    let cancelled = false
    refreshUsage(() => !cancelled)
    return () => {
      cancelled = true
    }
  }, [refreshUsage])

  // Whether the current run got as far as the agent: a failure before
  // its RUN_STARTED means the server never took the message.
  const runReachedAgent = useRef(false)
  const runtimeRef = useRef<AssistantRuntime | null>(null)

  // Subscribe to portal-specific events. Standard AG-UI events
  // (text, tool calls, run lifecycle) are handled by the runtime
  // adapter — we only need RUN_STARTED for the threadId echo, our
  // own CUSTOM events for the usage bar, RUN_ERROR for the failure
  // alert, and the run lifecycle to give back a refused message.
  useEffect(() => {
    const sub = agent.subscribe({
      onRunInitialized: () => {
        runReachedAgent.current = false
      },
      onRunFailed: () => {
        if (runReachedAgent.current) return
        // The runtime settles the failed run after this callback returns.
        setTimeout(() => {
          const thread = runtimeRef.current?.thread
          if (thread) void returnUnsentMessage(thread)
        }, 0)
      },
      onRunStartedEvent: ({ event }) => {
        runReachedAgent.current = true
        const tid = (event as { threadId?: string }).threadId
        if (typeof tid !== 'string') return
        setThreadId(tid)
        // Sync the agent's own threadId to whatever the server issued
        // for this run. Without this, every subsequent run sends the
        // HttpAgent's original random uuid back to the BFF, which then
        // mints a fresh session id each time — fragmenting one logical
        // conversation across N persisted Agno sessions.
        if (agent.threadId !== tid) {
          agent.threadId = tid
        }
      },
      onCustomEvent: ({ event }) => {
        const e = event as { name?: string; value?: unknown }
        if (e.name === 'usage' && e.value && typeof e.value === 'object') {
          setUsage(e.value as UsageSnapshot)
        }
      },
      onRunErrorEvent: () => {
        setLimitError(RUN_FAILED_MESSAGE)
        refreshUsage()
      },
      onRunFinishedEvent: () => {
        setRunCount(c => c + 1)
      }
    })
    return () => sub.unsubscribe()
  }, [agent, setLimitError, refreshUsage])

  // Hydrate the runtime with the loaded thread's messages via the
  // official history adapter. The runtime loads it on mount, or when it
  // first appears on a later render while the thread is still empty.
  const historyAdapter = useMemo<ThreadHistoryAdapter | undefined>(() => {
    if (!initialMessages?.length) return undefined
    const repo = ExportedMessageRepository.fromArray(initialMessages)
    return {
      load: async () => repo,
      append: async () => {
        /* no-op: every run is persisted server-side by the runtime */
      }
    }
  }, [initialMessages])

  const mcpAppsConfig = useMcpAppsConfig(mcpApps)

  const runtime = useAgUiRuntime({
    agent,
    // Agno opens every run with an empty assistant message that carries the
    // tool calls and streams the answer as a second one. Joining a run's
    // messages keeps one bubble per answer: text, tool cards and sources.
    joinStrategy: 'concat-content',
    onError: showRunError,
    adapters: historyAdapter ? { history: historyAdapter } : undefined
  })

  useEffect(() => {
    runtimeRef.current = runtime
  }, [runtime])

  // A conversation that loads after mount continues on the server only if
  // nothing has been sent yet: the runtime skips a late history for a
  // thread that already has messages, and the thread id follows it.
  useEffect(() => {
    if (!initialThreadId || agent.threadId === initialThreadId) return
    if (runtime.thread.getState().messages.length > 0) return
    agent.threadId = initialThreadId
    setThreadId(initialThreadId)
  }, [agent, runtime, initialThreadId])

  const contextValue = useMemo<AgentChatContextValue>(
    () => ({
      usage,
      limitError,
      setLimitError,
      limitAction,
      threadId,
      agentName,
      generateHref,
      LinkComponent,
      runCount
    }),
    [usage, limitError, setLimitError, limitAction, threadId, agentName, generateHref, LinkComponent, runCount]
  )

  return (
    <AgentChatContext.Provider value={contextValue}>
      <AssistantRuntimeProvider runtime={runtime} config={mcpAppsConfig}>
        {children}
      </AssistantRuntimeProvider>
    </AgentChatContext.Provider>
  )
}
