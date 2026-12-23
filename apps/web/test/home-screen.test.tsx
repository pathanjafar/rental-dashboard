import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { HomeScreenButton } from '../src/components/HomeScreenButton'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
const chrome = safari.replace('Version/18.0', 'CriOS/132.0.0.0')

it.each([
  [safari, 'In Safari', 'page menu'],
  [chrome, 'In Chrome', 'right of the address bar'],
] as const)('guides installation without submitting the login form (%s)', (userAgent, browser, hint) => {
  vi.stubGlobal('navigator', { userAgent, standalone: false })
  const submit = vi.fn()
  render(<form onSubmit={submit}><HomeScreenButton /></form>)
  fireEvent.click(screen.getByRole('button', { name: 'Add to Home Screen' }))
  const dialog = screen.getByRole('dialog', { name: 'Add to Home Screen' })
  expect(dialog.textContent).toContain(browser)
  expect(dialog.textContent).toContain(hint)
  expect(dialog.textContent).toContain('Open as Web App')
  fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

it('supports the More menu on an iPad requesting desktop sites', () => {
  vi.stubGlobal('navigator', { userAgent: 'Safari', platform: 'MacIntel', maxTouchPoints: 5 })
  render(<HomeScreenButton menu />)
  fireEvent.click(screen.getByRole('button', { name: 'Add to Home Screen' }))
  expect(screen.getByRole('dialog')).toBeTruthy()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each([
  ['Macintosh Safari', false, false],
  ['Android Chrome', false, false],
  [safari, true, false],
  [chrome, false, true],
] as const)('hides the guide outside iOS browsers (%s, %s, %s)', (userAgent, standalone, displayMode) => {
  vi.stubGlobal('navigator', { userAgent, standalone })
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: displayMode && query === '(display-mode: standalone)' }))
  render(<HomeScreenButton />)
  expect(screen.queryByRole('button')).toBeNull()
})
