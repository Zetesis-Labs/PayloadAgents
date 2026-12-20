'use client'

import type { ToolCallMessagePart } from '@assistant-ui/core'
import {
  ComposerPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  unstable_useComposerInputHistory,
  useAuiState
} from '@assistant-ui/react'
import { motion } from 'framer-motion'
import { ArrowRight, ArrowUpIcon, ChevronDown, ChevronRight, Sparkles, SquareIcon } from 'lucide-react'
import { type FC, useId, useMemo, useState } from 'react'
import { answerTokens } from '../lib/run-usage'
import { useAgentChat } from '../runtime/AgentChatProvider'
import { InlineThinking } from './InlineThinking'
import { LimitAlert } from './LimitAlert'
import { MarkdownText } from './MarkdownText'
import { MessageBubble } from './MessageBubble'
import { runStatusLabel } from './run-status'
import { Sources } from './Sources'
import { TokenUsageBar } from './TokenUsageBar'
import { buildToolCallPart, collectSources, foldToolCalls, isToolCallRunning, splitToolCalls } from './ToolCallPart'

export interface AgentThreadProps {
  welcomeTitle?: string
  welcomeSubtitle?: string
  suggestedQuestions?: Array<{
    prompt: string
    title: string
    description: string
  }>
}

export const AgentThread: FC<AgentThreadProps> = ({ welcomeTitle, welcomeSubtitle, suggestedQuestions }) => {
  return (
    <ThreadPrimitive.Root className="flex h-full flex-col bg-background">
      <LimitAlert />
      <ThreadPrimitive.Viewport className="flex-1 overflow-y-auto px-4 pt-4">
        <ThreadPrimitive.Empty>
          {welcomeTitle && welcomeSubtitle && (
            <ThreadWelcome title={welcomeTitle} subtitle={welcomeSubtitle} suggestedQuestions={suggestedQuestions} />
          )}
        </ThreadPrimitive.Empty>
        <ThreadPrimitive.Messages>
          {({ message }) =>
            message.role === 'user' ? <UserMessage /> : message.role === 'assistant' ? <AssistantMessage /> : null
          }
        </ThreadPrimitive.Messages>
      </ThreadPrimitive.Viewport>
      <div className="sticky bottom-0 border-t border-border bg-gradient-to-t from-background via-background to-background/80 backdrop-blur-sm">
        <TokenUsageBar />
        <div className="p-4 pt-2">
          <Composer />
        </div>
      </div>
    </ThreadPrimitive.Root>
  )
}

/* ── Welcome ─────────────────────────────────────────────────────────── */

const containerVariants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { staggerChildren: 0.1, delayChildren: 0.1 } }
} as const

const itemVariants = {
  hidden: { opacity: 0, y: 20 },
  visible: { opacity: 1, y: 0, transition: { type: 'spring' as const, stiffness: 300, damping: 24 } }
}

interface ThreadWelcomeProps {
  title: string
  subtitle: string
  suggestedQuestions?: Array<{ prompt: string; title: string; description: string }>
}

const ThreadWelcome: FC<ThreadWelcomeProps> = ({ title, subtitle, suggestedQuestions }) => (
  <motion.div
    className="flex h-full flex-col items-center justify-center p-4 max-w-2xl mx-auto"
    variants={containerVariants}
    initial="hidden"
    animate="visible"
  >
    <motion.div className="text-center mb-8 space-y-3" variants={itemVariants}>
      <motion.div
        className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-primary/10 mb-4"
        animate={{ rotate: [0, 5, -5, 0], scale: [1, 1.05, 1] }}
        transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut' }}
      >
        <Sparkles className="w-8 h-8 text-primary" />
      </motion.div>
      <h1 className="text-3xl font-semibold tracking-tight text-foreground">{title}</h1>
      <p className="text-lg text-muted-foreground">{subtitle}</p>
    </motion.div>
    {suggestedQuestions && suggestedQuestions.length > 0 && (
      <motion.div className="grid grid-cols-1 md:grid-cols-2 gap-3 w-full" variants={containerVariants}>
        {suggestedQuestions.map(q => (
          <motion.div key={q.prompt} variants={itemVariants}>
            <ThreadPrimitive.Suggestion
              prompt={q.prompt}
              className="group relative flex flex-col items-start gap-1 rounded-xl border border-border bg-card p-4 text-start cursor-pointer overflow-hidden transition-colors duration-200 hover:border-primary/30"
            >
              <div className="relative flex items-center justify-between w-full">
                <span className="font-medium text-sm text-foreground">{q.title}</span>
                <ArrowRight className="w-4 h-4 opacity-0 group-hover:opacity-100 transition-opacity text-primary" />
              </div>
              <span className="relative text-xs text-muted-foreground">{q.description}</span>
            </ThreadPrimitive.Suggestion>
          </motion.div>
        ))}
      </motion.div>
    )}
  </motion.div>
)

/* ── Composer ─────────────────────────────────────────────────────────── */

const Composer: FC = () => {
  // Up on an empty composer brings back earlier questions, down returns to the draft.
  const inputHistory = unstable_useComposerInputHistory()
  return (
    <ComposerPrimitive.Root className="flex w-full items-end max-w-4xl mx-auto">
      <div className="relative flex w-full flex-col rounded-3xl border border-input bg-background/50 px-4 py-2 shadow-sm transition-all focus-within:ring-2 focus-within:ring-primary/20 focus-within:border-primary/50">
        <ComposerPrimitive.Input
          {...inputHistory}
          placeholder="Escribe tu pregunta..."
          className="w-full resize-none border-none bg-transparent px-2 py-3 text-base text-foreground outline-none placeholder:text-muted-foreground focus:ring-0 max-h-[200px] min-h-[52px] pr-12"
          rows={1}
          autoFocus
        />
        <div className="absolute bottom-3 right-3 flex items-center justify-center p-1">
          <ComposerPrimitive.Send asChild>
            <button
              type="submit"
              className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md shadow-primary/25 transition-all disabled:opacity-50 disabled:shadow-none"
              aria-label="Enviar mensaje"
            >
              <ArrowUpIcon className="h-5 w-5" />
            </button>
          </ComposerPrimitive.Send>
          <ComposerPrimitive.Cancel asChild>
            <button
              type="button"
              className="hidden data-[running=true]:inline-flex h-9 w-9 items-center justify-center rounded-full bg-destructive text-destructive-foreground shadow-sm transition-all"
              aria-label="Cancelar"
            >
              <SquareIcon className="h-3 w-3 fill-current" />
            </button>
          </ComposerPrimitive.Cancel>
        </div>
      </div>
    </ComposerPrimitive.Root>
  )
}

/* ── Messages ─────────────────────────────────────────────────────────── */

const UserMessage: FC = () => (
  <MessagePrimitive.Root className="flex justify-end py-2 w-full">
    <MessageBubble variant="user" className="shadow-md shadow-primary/20 px-4 py-2.5">
      <MessagePrimitive.Parts
        components={{
          Text: ({ text }) => <span className="whitespace-pre-wrap font-medium">{text}</span>
        }}
      />
    </MessageBubble>
  </MessagePrimitive.Root>
)

const NOOP = () => {}
const NOOP_ASYNC = async () => {}

const AssistantMessage: FC = () => {
  const { generateHref, LinkComponent } = useAgentChat()
  const ToolCallPart = useMemo(() => buildToolCallPart(), [])
  const [toolsExpanded, setToolsExpanded] = useState(false)
  const toolListId = useId()

  // Read content + status manually so we can render text first and
  // tool-calls below — `MessagePrimitive.Parts` would render in the
  // order they arrived (tool calls usually come before the final
  // assistant text).
  const content = useAuiState(s => s.message.content)
  const isRunning = useAuiState(s => s.message.status?.type === 'running')
  // Set when the provider was given `mcpApps`: tool calls with a view render it.
  const McpApp = useAuiState(s => s.tools.mcpApp?.render)

  const textParts: { idx: number; text: string }[] = []
  const toolParts: ToolCallMessagePart[] = []
  content.forEach((part, idx) => {
    // The run's opening message is empty: it only carries the tool calls.
    if (part.type === 'text' && part.text.trim() !== '') textParts.push({ idx, text: part.text })
    else if (part.type === 'tool-call') toolParts.push(part)
  })

  const hasText = textParts.length > 0
  const status = runStatusLabel({ isRunning, hasText, toolCalls: toolParts })
  const tokens = isRunning ? null : answerTokens(content)

  // A run that was refused or failed leaves an empty answer behind: the alert above the thread says why.
  if (!isRunning && !hasText && toolParts.length === 0) return null

  // Aggregate every tool-call's sources into a single deduped block so
  // the user sees one "Fuentes" list per assistant message, not one
  // per tool call. Matches the pre-migration UX.
  const aggregatedSources = collectSources(undefined, toolParts)

  // Views are part of the answer and always show; several cards fold into one row so they do not push it down.
  const { views, cards } = splitToolCalls(toolParts, McpApp !== undefined)
  const tools = foldToolCalls(cards, toolsExpanded)

  return (
    <MessagePrimitive.Root className="flex justify-start py-4 w-full">
      <MessageBubble variant="assistant" className="bg-card/80 backdrop-blur-sm px-5 py-4">
        {textParts.map(({ idx, text }) => (
          <MarkdownText key={`text-${idx}`} text={text} />
        ))}

        {status && <InlineThinking label={status} />}

        {McpApp &&
          views.map(part => (
            <div key={`app-${part.toolCallId}`} className="mt-3 overflow-hidden rounded-lg border border-border/60">
              <McpApp
                {...part}
                status={isToolCallRunning(part) ? { type: 'running' as const } : { type: 'complete' as const }}
                addResult={NOOP}
                resume={NOOP}
                respondToApproval={NOOP_ASYNC}
              />
            </div>
          ))}

        {tools.foldable && (
          <button
            type="button"
            aria-expanded={toolsExpanded}
            aria-controls={toolListId}
            onClick={() => setToolsExpanded(v => !v)}
            className="mt-3 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            {toolsExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            Ver las {cards.length} consultas
          </button>
        )}

        <div id={toolListId}>
          {tools.visible.map(part => (
            <ToolCallPart
              key={`tool-${part.toolCallId}`}
              type="tool-call"
              toolCallId={part.toolCallId}
              toolName={part.toolName}
              args={part.args}
              argsText={part.argsText}
              result={part.result}
              isError={part.isError}
              artifact={part.artifact}
              interrupt={part.interrupt}
              status={isToolCallRunning(part) ? { type: 'running' as const } : { type: 'complete' as const }}
              addResult={NOOP}
              resume={NOOP}
              respondToApproval={NOOP_ASYNC}
            />
          ))}
        </div>

        {aggregatedSources.length > 0 && (
          <Sources sources={aggregatedSources} generateHref={generateHref} LinkComponent={LinkComponent} />
        )}

        {tokens !== null && (
          <p className="mt-3 text-right text-[11px] text-muted-foreground/70">{tokens.toLocaleString()} tokens</p>
        )}
      </MessageBubble>
    </MessagePrimitive.Root>
  )
}
