import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import html from '../../index.html?raw'
import { prefersDark } from '../test/media'
import { PALETTES } from './colors'
import bootScript from './theme-boot.js?raw'
import { PALETTE_STORAGE_KEY, THEME_STORAGE_KEY, resetTheme, setPalette, setThemePreference, storedThemePreference } from './theme'

/** The meta tags of index.html, which the theme updates, in the test's document. */
function loadHead() {
  document.head.innerHTML = new DOMParser().parseFromString(html, 'text/html').head.innerHTML
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.palette
}

/** What the theme changes on the page. */
function page() {
  return {
    theme: document.documentElement.dataset.theme,
    palette: document.documentElement.dataset.palette,
    colorScheme: document.querySelector('meta[name="color-scheme"]')?.getAttribute('content'),
    themeColors: [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].map(meta => `${meta.content} ${meta.getAttribute('media')}`),
  }
}

beforeEach(loadHead)
afterEach(() => { document.head.innerHTML = ''; vi.restoreAllMocks() })

describe('the theme', () => {
  test('follows the system until one is chosen, and the choice is kept in this browser', () => {
    expect(resetTheme()).toBe('auto')
    expect(page()).toEqual({
      theme: 'light', palette: 'classic', colorScheme: 'light',
      themeColors: ['#f5f6f8 (prefers-color-scheme: light)', '#14171c (prefers-color-scheme: dark)'],
    })
    prefersDark(true)
    expect(page().theme).toBe('dark')

    setThemePreference('light')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light')
    expect(page()).toEqual({ theme: 'light', palette: 'classic', colorScheme: 'light', themeColors: ['#f5f6f8 all', '#14171c not all'] })
    prefersDark(false)
    prefersDark(true)
    expect(page().theme).toBe('light')

    setThemePreference('auto')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
    expect(page().theme).toBe('dark')

    // Another tab chose the light theme.
    localStorage.setItem(THEME_STORAGE_KEY, 'light')
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'light' }))
    expect(storedThemePreference()).toBe('light')
    expect(page().theme).toBe('light')
  })

  test('the palette follows other tabs independently of the chosen mode and the system', () => {
    setThemePreference('dark')
    setPalette('forest')
    expect(localStorage.getItem(PALETTE_STORAGE_KEY)).toBe('forest')
    expect(page()).toMatchObject({ theme: 'dark', palette: 'forest' })

    localStorage.setItem(PALETTE_STORAGE_KEY, 'lagoon')
    window.dispatchEvent(new StorageEvent('storage', { key: PALETTE_STORAGE_KEY }))
    expect(page()).toMatchObject({ theme: 'dark', palette: 'lagoon' })
    setThemePreference('auto')
    expect(page()).toMatchObject({ theme: 'light', palette: 'lagoon' })
    prefersDark(true)
    expect(page()).toMatchObject({ theme: 'dark', palette: 'lagoon' })
    setPalette('classic')
    expect(localStorage.getItem(PALETTE_STORAGE_KEY)).toBeNull()
    expect(page().themeColors[1]).toBe('#14171c (prefers-color-scheme: dark)')
  })

  test('blocked reads start in the classic palette with the system theme', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError') })
    prefersDark(true, { notify: false })
    new Function(bootScript)()
    expect(page()).toMatchObject({ theme: 'dark', palette: 'classic' })
    resetTheme()
    expect(page()).toMatchObject({ theme: 'dark', palette: 'classic' })
  })

  test.each([null, ...PALETTES, 'constructor'])('the first paint matches the app with palette %s', palette => {
    if (palette !== null) localStorage.setItem(PALETTE_STORAGE_KEY, palette)
    for (const stored of [null, 'light', 'dark', 'auto', 'purple']) {
      for (const dark of [false, true]) {
        prefersDark(dark, { notify: false })
        if (stored === null) localStorage.removeItem(THEME_STORAGE_KEY)
        else localStorage.setItem(THEME_STORAGE_KEY, stored)
        loadHead()
        new Function(bootScript)()
        const booted = page()
        loadHead()
        resetTheme()
        expect(booted, `${stored} with a ${dark ? 'dark' : 'light'} system`).toEqual(page())
        expect(booted.theme).toBe(stored === 'light' || stored === 'dark' ? stored : dark ? 'dark' : 'light')
        expect(booted.palette).toBe(!palette || palette === 'constructor' ? 'classic' : palette)
      }
    }
  })
})
