'use client'

import { HttpAgent } from '@ag-ui/client'
import type { ThreadHistoryAdapter } from '@assistant-ui/core'
import { AssistantRuntimeProvider, ExportedMessageRepository, type ThreadMessageLike } from '@assistant-ui/react'
import { useAgUiRuntime } from '@assistant-ui/react-ag-ui'
import { createContext, type FC, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { alertForRunError, RUN_FAILED_MESSAGE } from '../lib/refusal'
import type { LimitAction, LinkComponent, UsageSnapshot } from '../lib/types'

/**
 * AgentChatProvider — wires an AG-UI compliant endpoint into an
 * assistant-ui v0.12 runtime via the official `@assistant-ui/react-ag-ui`
 * adapter. The transport is `@ag-ui/client`'s `HttpAgent`, subclassed to
 * inject `forwardedProps.agentSlug` on every run so the portal BFF can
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
  initialThreadId?: string
  initialMessages?: ThreadMessageLike[]
  /** Extra headers forwarded with every request (e.g. embed JWT). */
  headers?: Record<string, string>
  children: ReactNode
}

/** Minimal message shape the HttpAgent accepts at construction time. */
interface AGUIMessage {
  id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
}

function toAGUIMessages(messages: ThreadMessageLike[] | undefined): AGUIMessage[] | undefined {
  if (!messages?.length) return undefined
  let i = 0
  return messages.map(m => {
    const text = Array.isArray(m.content)
      ? m.content
          .map(c => (typeof c === 'object' && c && 'text' in c ? String((c as { text: unknown }).text ?? '') : ''))
          .join('')
      : typeof m.content === 'string'
        ? m.content
        : ''
    return {
      id: m.id ?? `loaded-${++i}`,
      role: (m.role === 'user' ? 'user' : 'assistant') as AGUIMessage['role'],
      content: text
    }
  })
}

/**
 * `HttpAgent` subclass that injects portal-specific fields into every
 * `RunAgentInput` without breaking the AG-UI wire format.
 */
class PortalAgent extends HttpAgent {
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

export const AgentChatProvider: FC<AgentChatProviderProps> = ({
  endpoint,
  agentSlug,
  agentName,
  generateHref,
  LinkComponent,
  initialThreadId,
  initialMessages,
  headers,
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

  const agent = useMemo(
    () =>
      new PortalAgent({
        url: endpoint,
        headers,
        agentSlug,
        threadId: initialThreadId,
        initialMessages: toAGUIMessages(initialMessages)
      }),
    [endpoint, headers, agentSlug, initialThreadId, initialMessages]
  )

  // Eager-load the daily budget snapshot.
  useEffect(() => {
    let cancelled = false
    refreshUsage(() => !cancelled)
    return () => {
      cancelled = true
    }
  }, [refreshUsage])

  // Subscribe to portal-specific events. Standard AG-UI events
  // (text, tool calls, run lifecycle) are handled by the runtime
  // adapter — we only need RUN_STARTED for the threadId echo, our
  // own CUSTOM events for the usage bar, and RUN_ERROR for the
  // failure alert.
  useEffect(() => {
    const sub = agent.subscribe({
      onRunStartedEvent: ({ event }) => {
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
  // official history adapter; the runtime calls `load()` once on mount
  // and seeds its message store with whatever we return. Without this
  // adapter, `initialMessages` passed to HttpAgent at construction
  // never reach the assistant-ui store.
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

  const runtime = useAgUiRuntime({
    agent,
    onError: showRunError,
    adapters: historyAdapter ? { history: historyAdapter } : undefined
  })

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
      <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>
    </AgentChatContext.Provider>
  )
}
