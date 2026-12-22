/**
 * Small keyboard helpers shared by the card/page dialogs and tablists.
 */
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'

const FOCUSABLE = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/** Keep Tab / Shift+Tab inside one dialog (the caller focuses its own first element). */
export function trapTabKey(event: ReactKeyboardEvent<HTMLElement>): void {
  if (event.key !== 'Tab') return
  const container = event.currentTarget
  const items = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE))
    .filter(item => item.tabIndex >= 0 && item.getAttribute('aria-hidden') !== 'true')
  if (items.length === 0) {
    event.preventDefault()
    container.focus()
    return
  }
  const index = items.indexOf(document.activeElement as HTMLElement)
  if (event.shiftKey) {
    if (index <= 0) {
      event.preventDefault()
      items[items.length - 1]?.focus()
    }
    return
  }
  if (index === -1 || index === items.length - 1) {
    event.preventDefault()
    items[0]?.focus()
  }
}

/** WAI-ARIA horizontal tablist keys: ←/→ wrap, Home/End jump to the ends. */
export function nextTabIndexForKey(key: string, index: number, count: number): number | undefined {
  if (count <= 0) return undefined
  if (key === 'ArrowRight') return (index + 1) % count
  if (key === 'ArrowLeft') return (index - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return undefined
}
