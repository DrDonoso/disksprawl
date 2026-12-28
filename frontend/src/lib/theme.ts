import { useSyncExternalStore } from 'react'
import { PALETTES, type Palette, type Theme } from './colors'

/** The theme setting: light, dark, or `auto` (the system's, followed live). */
export type ThemePreference = Theme | 'auto'

export const THEME_PREFERENCES: readonly ThemePreference[] = ['light', 'dark', 'auto']
export const THEME_STORAGE_KEY = 'disksprawl_theme'
export const PALETTE_STORAGE_KEY = 'disksprawl_palette'
const DARK = '(prefers-color-scheme: dark)'

export function isThemePreference(value: unknown): value is ThemePreference {
  return THEME_PREFERENCES.some(id => id === value)
}

export function isPalette(value: unknown): value is Palette {
  return PALETTES.some(id => id === value)
}

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function storedThemePreference(): ThemePreference {
  const value = stored(THEME_STORAGE_KEY)
  return isThemePreference(value) ? value : 'auto'
}

function storedPalette(): Palette {
  const value = stored(PALETTE_STORAGE_KEY)
  return isPalette(value) ? value : 'classic'
}

function storedPreferences() {
  return { preference: storedThemePreference(), palette: storedPalette(), themeSaved: true, paletteSaved: true }
}

type Preferences = ReturnType<typeof storedPreferences>

function systemTheme(): Theme {
  return typeof window !== 'undefined' && window.matchMedia?.(DARK).matches ? 'dark' : 'light'
}

/**
 * The attributes pick the colors (src/styles/tokens.css) and the color scheme of native controls.
 * The meta tags also carry the background colors, available before the stylesheets load.
 * src/lib/theme-boot.js does the same before the first paint; a unit test keeps them in step.
 */
function applyTheme(settings: Preferences) {
  const { preference, palette } = settings
  const theme = preference === 'auto' ? systemTheme() : preference
  document.documentElement.dataset.theme = theme
  document.documentElement.dataset.palette = palette
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme)
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"][data-theme]')) {
    const color = meta.dataset[palette]
    if (color) meta.content = color
    meta.setAttribute('media', preference === 'auto'
      ? `(prefers-color-scheme: ${meta.dataset.theme})`
      : meta.dataset.theme === theme ? 'all' : 'not all')
  }
  return { ...settings, theme }
}

let state = applyTheme(storedPreferences())
const listeners = new Set<() => void>()

function update(changes: Partial<Preferences>) {
  state = applyTheme({ ...state, ...changes })
  for (const listener of listeners) listener()
}

if (typeof window !== 'undefined') {
  // `auto` follows the system as it changes, and every tab follows a change made in another one.
  window.matchMedia?.(DARK).addEventListener?.('change', () => {
    if (state.preference === 'auto') update({})
  })
  window.addEventListener('storage', event => {
    if (event.key === THEME_STORAGE_KEY) update({ preference: storedThemePreference(), themeSaved: true })
    if (event.key === PALETTE_STORAGE_KEY) update({ palette: storedPalette(), paletteSaved: true })
    if (event.key === null) resetTheme()
  })
}

function save(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    return true
  } catch {
    console.warn('The appearance preference could not be stored.')
    return false
  }
}

export function setThemePreference(preference: ThemePreference) {
  update({ preference, themeSaved: save(THEME_STORAGE_KEY, preference === 'auto' ? null : preference) })
}

export function setPalette(palette: Palette) {
  update({ palette, paletteSaved: save(PALETTE_STORAGE_KEY, palette === 'classic' ? null : palette) })
}

/** Reads both settings again, including when another tab clears storage. */
export function resetTheme(): ThemePreference {
  update(storedPreferences())
  return state.preference
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The chosen palette, mode and the resolved light or dark theme under `auto`. */
export function useAppearance() {
  return useSyncExternalStore(subscribe, () => state)
}
