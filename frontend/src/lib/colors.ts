/** Colors of the treemap, for each theme: text on every tile keeps a contrast of at least 4.5:1. */
export type Theme = 'light' | 'dark'

// The five tiles of public/icon.svg and related shades, paired across themes.
const PALETTE = [
  { light: '#ffad86', dark: '#95472b' },
  { light: '#a4b5ff', dark: '#1d3f91' },
  { light: '#88dbcf', dark: '#12676e' },
  { light: '#ec7462', dark: '#a13e35' },
  { light: '#72c1ee', dark: '#225e89' },
  { light: '#abe6bc', dark: '#35634a' },
  { light: '#f4b04f', dark: '#895406' },
  { light: '#6f9cf7', dark: '#1d3f7f' },
  { light: '#ab9bf1', dark: '#584087' },
  { light: '#ffdc83', dark: '#82621a' },
  { light: '#57c98f', dark: '#126b45' },
  { light: '#ffabb0', dark: '#8b3d52' },
  { light: '#d4dffb', dark: '#54658a' },
  { light: '#52c4c0', dark: '#075257' },
]

/** The path, not the rank, identifies a folder across scans and sort orders. */
export function sizeColor(path: string, theme: Theme): string {
  let index = 0
  for (let i = 0; i < path.length; i++) index = (index * 31 + path.charCodeAt(i)) >>> 0
  // Mix higher bits into the palette slot so similar paths don't all hit the same few colors.
  const slot = (index ^ (index >>> 12)) >>> 0
  return PALETTE[slot % PALETTE.length][theme]
}

/** Bytes a change needs for full intensity: a quarter of the folder, and at least 2 GB. */
function intensity(delta: number, before: number): number {
  return Math.min(1, Math.abs(delta) / Math.max(before * 0.25, 2e9))
}

/** "Changes" view: zero stays neutral, teal for decreases and coral for increases. */
export function changeColor(delta: number, before: number, theme: Theme): string {
  if (!delta) return theme === 'dark' ? '#3a3a3a' : '#e3e5e8'
  const f = intensity(delta, before)
  if (theme === 'dark') {
    return delta < 0 ? `hsl(168, ${20 + 45 * f}%, 23%)` : `hsl(13, ${20 + 40 * f}%, 28%)`
  }
  return delta < 0 ? `hsl(168, ${28 + 30 * f}%, ${89 - 22 * f}%)` : `hsl(13, ${42 + 36 * f}%, ${92 - 17 * f}%)`
}

/** Text color on any tile of a theme. */
export function tileText(theme: Theme): string {
  return theme === 'dark' ? '#f4f5f7' : '#14171c'
}

/** Bytes not assigned to subfolders get their own tile from this share of the parent. */
export const OTHER_SHARE = 0.005
