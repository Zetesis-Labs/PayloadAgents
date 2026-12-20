import { describe, expect, it } from 'vitest'
import { type ChatLook, mcpAppHostContext } from './mcp-app-host-context'

const look = (variables: Record<string, string>, font = ''): ChatLook => ({
  variable: name => variables[name] ?? '',
  font: () => font,
  isColor: value => /^(#|oklch\(|hsl\(\d)/.test(value)
})

describe('mcpAppHostContext', () => {
  it("tells the view the chat's theme and its card's colours and font", () => {
    const context = mcpAppHostContext(
      'light',
      look({ '--card': '#ffffff', '--card-foreground': 'oklch(0.2 0 0)', '--border': ' #e2dbd0 ' }, 'Inter, sans-serif')
    )
    expect(context).toEqual({
      theme: 'light',
      styles: {
        variables: {
          '--color-background-primary': '#ffffff',
          '--color-text-primary': 'oklch(0.2 0 0)',
          '--color-border-primary': '#e2dbd0',
          '--font-sans': 'Inter, sans-serif'
        }
      }
    })
  })

  it("reads shadcn's bare HSL components as hsl() and leaves out what is no colour", () => {
    const context = mcpAppHostContext('light', look({ '--card': '0 0% 100%', '--border': 'none' }))
    expect(context.styles).toEqual({ variables: { '--color-background-primary': 'hsl(0 0% 100%)' } })
  })

  it('says only the theme outside a browser', () => {
    expect(mcpAppHostContext('dark', undefined)).toEqual({ theme: 'dark' })
  })
})
