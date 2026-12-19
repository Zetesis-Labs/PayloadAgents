'use client'

import type { FC } from 'react'

export interface InlineThinkingProps {
  agentName?: string
  /** What the answer is doing now; replaces «<agentName> está pensando...». */
  label?: string
}

/**
 * Typing-dots status line shown while the assistant is producing an
 * answer. Screen readers hear each new label as it changes.
 */
export const InlineThinking: FC<InlineThinkingProps> = ({ agentName = 'El asistente', label }) => (
  <output aria-live="polite" className="flex items-center gap-3 text-muted-foreground">
    <span className="flex items-center gap-1">
      <span className="typing-dot w-2 h-2 rounded-full bg-primary/60" />
      <span className="typing-dot w-2 h-2 rounded-full bg-primary/60" />
      <span className="typing-dot w-2 h-2 rounded-full bg-primary/60" />
    </span>
    <span className="min-w-0 truncate text-sm">{label ?? `${agentName} está pensando...`}</span>
  </output>
)
