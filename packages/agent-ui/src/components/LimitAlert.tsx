'use client'

import { motion } from 'framer-motion'
import { AlertTriangle, Info, X } from 'lucide-react'
import type { FC } from 'react'
import { DefaultLink } from '../lib/types'
import { cn } from '../lib/utils'
import { useAgentChat } from '../runtime/AgentChatProvider'

export function shouldShowLimitReset(errorMessage: string): boolean {
  const normalized = errorMessage.toLowerCase()
  return normalized.includes('daily token limit reached') || normalized.includes('http 429')
}

export const LimitAlert: FC = () => {
  const { limitError, setLimitError, limitAction, usage, LinkComponent } = useAgentChat()
  if (!limitError) return null

  const resetTime = usage?.reset_at
    ? new Date(usage.reset_at).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
    : null
  const showResetTime = resetTime && shouldShowLimitReset(limitError)
  // A refusal that offers a way out is a notice, not a failure.
  const Icon = limitAction ? Info : AlertTriangle
  const Link = LinkComponent ?? DefaultLink

  return (
    <motion.div
      className={cn(
        'mx-4 mt-4 rounded-lg border p-4',
        limitAction ? 'border-primary/30 bg-primary/5' : 'border-destructive/30 bg-destructive/10'
      )}
      initial={{ opacity: 0, y: -10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
    >
      <div className="flex items-start gap-3">
        <Icon className={cn('h-5 w-5 shrink-0 mt-0.5', limitAction ? 'text-primary' : 'text-destructive')} />
        <div className="flex-1 space-y-2">
          <p className={cn('text-sm font-medium', limitAction ? 'text-foreground' : 'text-destructive')}>
            {limitError}
          </p>
          {showResetTime && (
            <p className="text-xs text-muted-foreground">Tu límite se restablecerá a las {resetTime}</p>
          )}
          {limitAction && (
            <Link
              href={limitAction.href}
              className="inline-flex items-center rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
            >
              {limitAction.label}
            </Link>
          )}
        </div>
        <button
          type="button"
          onClick={() => setLimitError(null)}
          className="text-muted-foreground hover:text-foreground transition-colors"
          aria-label="Cerrar alerta"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </motion.div>
  )
}
