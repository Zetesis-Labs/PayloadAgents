import type { McpAppHostContext } from '@assistant-ui/react'

export type McpAppTheme = 'light' | 'dark'

/** The chat's theme variables (shadcn names) each MCP Apps style variable is taken from. */
const FROM_CHAT = {
  '--color-background-primary': '--card',
  '--color-background-secondary': '--muted',
  '--color-background-warning': '--secondary',
  '--color-text-primary': '--card-foreground',
  '--color-text-secondary': '--muted-foreground',
  '--color-text-info': '--primary',
  '--color-border-primary': '--border'
} as const

/** Reads a value of the chat page: a custom property of the root, or the font of the body. */
export interface ChatLook {
  variable: (name: string) => string
  font: () => string
  isColor: (value: string) => boolean
}

/** A theme value as a colour: as it is, or wrapped in `hsl()` when it holds shadcn's bare HSL components. */
function asColour(value: string, look: ChatLook): string | undefined {
  if (!value) return undefined
  if (look.isColor(value)) return value
  const hsl = `hsl(${value})`
  return look.isColor(hsl) ? hsl : undefined
}

/**
 * What the chat tells its views about itself (MCP Apps `hostContext`): its theme, and its colours and font as the
 * spec's style variables, so a view looks like the card it sits in. The frame cannot read the page's custom
 * properties, so they go resolved; a value the browser would not take as a colour, even inside `hsl()`, is left
 * out and the view keeps its own.
 */
export function mcpAppHostContext(theme: McpAppTheme, look: ChatLook | undefined): McpAppHostContext {
  if (!look) return { theme }
  const variables: Record<string, string> = {}
  for (const [key, from] of Object.entries(FROM_CHAT)) {
    const colour = asColour(look.variable(from).trim(), look)
    if (colour) variables[key] = colour
  }
  const font = look.font().trim()
  if (font) variables['--font-sans'] = font
  return { theme, styles: { variables } }
}

/** The chat page's look, read from the document; nothing outside a browser. */
export function chatLookOfDocument(): ChatLook | undefined {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return undefined
  const root = getComputedStyle(document.documentElement)
  return {
    variable: name => root.getPropertyValue(name),
    font: () => getComputedStyle(document.body).fontFamily,
    isColor: value => typeof CSS === 'undefined' || CSS.supports('color', value)
  }
}
