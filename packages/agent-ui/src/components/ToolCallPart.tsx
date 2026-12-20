'use client'

import type { ToolCallMessagePartComponent } from '@assistant-ui/react'
import { decode as decodeToon } from '@toon-format/toon'
import { AnimatePresence, motion } from 'framer-motion'
import { Check, ChevronDown, ChevronRight, Loader2, Wrench } from 'lucide-react'
import { type FC, useState } from 'react'
import type { Source } from '../lib/types'

export interface ToolCallCardProps {
  toolName: string
  args?: unknown
  result?: unknown
  status?: { type: string }
  isError?: boolean
}

/**
 * Build a `MessagePrimitive.Parts` `tools.Fallback` component.
 *
 * The card shows the tool name and disclosure toggles for Input/Output.
 * Sources are NOT rendered inside the card — `AssistantMessage` collects
 * sources from every tool-call part of the message, dedups them, and
 * renders a single citations block at the bottom (matches the legacy
 * pre-AG-UI UX).
 */
export function buildToolCallPart(): ToolCallMessagePartComponent {
  const ToolCallPart: ToolCallMessagePartComponent = ({ toolName, args, result, status, isError }) => {
    return <ToolCallCard toolName={toolName} args={args} result={result} status={status} isError={isError} />
  }

  return ToolCallPart
}

export const ToolCallCard: FC<ToolCallCardProps> = ({ toolName, args, result, status, isError }) => {
  const [showInput, setShowInput] = useState(false)
  const [showOutput, setShowOutput] = useState(false)

  const isRunning = status?.type === 'running' || status?.type === 'requires-action'
  const argsText = formatArgs(args)
  const resultText = formatResult(result)

  return (
    <div className="mt-3 rounded-lg border border-border/60 bg-muted/30 text-xs">
      <div className="flex items-center gap-2 px-3 py-2">
        {isRunning ? (
          <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
        ) : isError ? (
          <Wrench className="h-3 w-3 text-destructive" />
        ) : (
          <Check className="h-3 w-3 text-green-500" />
        )}
        <Wrench className="h-3 w-3 text-muted-foreground" />
        <span className="font-mono font-semibold text-foreground">{toolName}</span>
      </div>

      <div className="flex gap-3 border-t border-border/40 px-3 py-1.5">
        {argsText && <DisclosureButton open={showInput} onClick={() => setShowInput(v => !v)} label="Input" />}
        {resultText && <DisclosureButton open={showOutput} onClick={() => setShowOutput(v => !v)} label="Output" />}
      </div>

      <AnimatePresence>
        {showInput && argsText && <CollapsiblePre>{argsText}</CollapsiblePre>}
        {showOutput && resultText && <CollapsiblePre>{resultText}</CollapsiblePre>}
      </AnimatePresence>
    </div>
  )
}

const DisclosureButton: FC<{ open: boolean; onClick: () => void; label: string }> = ({ open, onClick, label }) => (
  <button
    type="button"
    onClick={onClick}
    className="flex items-center gap-1 text-muted-foreground hover:text-foreground transition-colors"
  >
    {open ? <ChevronDown className="h-2.5 w-2.5" /> : <ChevronRight className="h-2.5 w-2.5" />}
    {label}
  </button>
)

const CollapsiblePre: FC<{ children: string }> = ({ children }) => (
  <motion.div initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }} className="overflow-hidden">
    <pre className="border-t border-border/40 bg-muted/50 px-3 py-2 overflow-x-auto max-h-64 text-[11px] leading-relaxed text-muted-foreground font-mono whitespace-pre-wrap break-words">
      {children}
    </pre>
  </motion.div>
)

/** A tool call is still running until it has a result or an error. */
export function isToolCallRunning(call: { result?: unknown; isError?: boolean }): boolean {
  return call.result === undefined && !call.isError
}

/** A tool call that carries an MCP App: a `ui://` view the chat renders instead of its card. */
export function hasMcpApp(call: { mcp?: { app?: { resourceUri?: unknown } } }): boolean {
  const uri = call.mcp?.app?.resourceUri
  return typeof uri === 'string' && uri.startsWith('ui://')
}

/**
 * Splits a message's tool calls into the views it shows and the cards it folds. A view is part of the answer, so it
 * is always shown; only the cards fold. Without a renderer for views, every call is a card, as before.
 */
export function splitToolCalls<T extends { mcp?: { app?: { resourceUri?: unknown } } }>(
  calls: readonly T[],
  rendersViews: boolean
): { views: T[]; cards: T[] } {
  if (!rendersViews) return { views: [], cards: [...calls] }
  return { views: calls.filter(hasMcpApp), cards: calls.filter(call => !hasMcpApp(call)) }
}

export interface FoldedToolCalls<T> {
  /** The calls to render: all of them when expanded, otherwise only the current one. */
  visible: T[]
  /** More than one call, so the message offers the row that unfolds them. */
  foldable: boolean
}

/**
 * Folds a message's tool calls so a long run does not push the answer down: folded, only the call running now is
 * shown (the newest one if several are), or the last one once all have finished.
 */
export function foldToolCalls<T extends { result?: unknown; isError?: boolean }>(
  calls: readonly T[],
  expanded: boolean
): FoldedToolCalls<T> {
  const foldable = calls.length > 1
  if (!foldable || expanded) return { visible: [...calls], foldable }
  const current = calls.filter(isToolCallRunning).at(-1) ?? calls.at(-1)
  return { visible: current ? [current] : [], foldable }
}

/**
 * What a running tool call is looking for, read from its `query` argument. The arguments stream in while the model
 * writes them, so this grows as the call is built; tools without a text `query` give `null`.
 */
export function toolCallQuery(args: unknown): string | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null
  const query = (args as Record<string, unknown>).query
  return typeof query === 'string' && query.trim() !== '' ? query.trim() : null
}

function formatArgs(args: unknown): string {
  if (!args) return ''
  if (typeof args === 'string') return args
  try {
    return JSON.stringify(args, null, 2)
  } catch {
    return ''
  }
}

function formatResult(result: unknown): string {
  if (result == null) return ''
  if (typeof result === 'string') return result
  try {
    return JSON.stringify(result, null, 2)
  } catch {
    return ''
  }
}

/**
 * Tool results from the Typesense RAG handler are encoded with TOON
 * (Token-Oriented Object Notation) — compact for LLM prompts but not
 * JSON. Try TOON first, fall back to JSON for tools that emit plain
 * JSON. Empty result (or unrecognised format) → no sources.
 */
export function extractSources(result: unknown): Source[] {
  if (!result) return []
  let parsed: unknown = result

  if (typeof result === 'string') {
    try {
      parsed = decodeToon(result)
    } catch {
      try {
        parsed = JSON.parse(result)
      } catch {
        return []
      }
    }
  }

  if (!parsed || typeof parsed !== 'object') return []

  // TOON shape: top-level array of chunk hits OR { hits: [...] }.
  // JSON shape: { sources: [...] }.
  const candidates = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { hits?: unknown }).hits)
      ? (parsed as { hits: unknown[] }).hits
      : Array.isArray((parsed as { sources?: unknown }).sources)
        ? (parsed as { sources: unknown[] }).sources
        : []

  return candidates
    .filter((s): s is Record<string, unknown> => typeof s === 'object' && s !== null)
    .map(toSource)
    .filter(s => s.id !== '')
}

function toSource(s: Record<string, unknown>): Source {
  const title = sourceTitle(s)
  return {
    id: String(s.chunk_id ?? s.id ?? ''),
    title,
    slug: String(s.parent_doc_id ?? s.document_slug ?? s.slug ?? ''),
    type: typeof s.collection === 'string' ? s.collection.replace(/_chunk$/, '') : String(s.type ?? 'document'),
    chunkIndex: numberValue(s.chunk_index) ?? numberValue(s.chunkIndex),
    content: stringValue(s.chunk_text) ?? stringValue(s.content),
    excerpt: stringValue(s.excerpt),
    relevanceScore: sourceRelevanceScore(s)
  }
}

function sourceTitle(s: Record<string, unknown>): string {
  const headers = Array.isArray(s.headers) ? s.headers : []
  const firstHeader = typeof headers[0] === 'string' ? headers[0] : undefined
  const rawTitle = String(s.document_title ?? s.title ?? '')
  return rawTitle.trim() || firstHeader || String(s.parent_doc_id ?? s.chunk_id ?? s.id ?? '')
}

function sourceRelevanceScore(s: Record<string, unknown>): number | undefined {
  if (typeof s.relevance_score === 'number') return s.relevance_score
  if (typeof s.relevanceScore === 'number') return s.relevanceScore
  // Search result `score` is similarity (higher is better); sources
  // use distance-like relevance (lower is better).
  return typeof s.score === 'number' ? 1 - Math.min(Math.max(s.score, 0), 1) : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/**
 * Unified source collector. Deduplicates sources from:
 *   1. Message-level `sources` (e.g. from backend history restoration).
 *   2. Per-tool-call `sources` arrays (pre-parsed by the backend).
 *   3. Tool-call results parsed via `extractSources` (TOON / JSON).
 *
 * Used by both the live `AgentThread` and the read-only `ReadOnlyThread`
 * so the citations block is identical regardless of context.
 */
export interface ToolCallSourceInput {
  result?: unknown
  sources?: readonly Source[]
}

export function collectSources(
  messageSources: readonly Source[] | undefined,
  toolParts: readonly ToolCallSourceInput[]
): Source[] {
  const out: Source[] = []
  const seen = new Set<string>()

  const add = (source: Source) => {
    const key = `${source.id}:${source.slug}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(source)
  }

  for (const source of messageSources ?? []) add(source)
  for (const part of toolParts) {
    for (const source of part.sources ?? []) add(source)
    for (const source of extractSources(part.result)) add(source)
  }

  return out
}
