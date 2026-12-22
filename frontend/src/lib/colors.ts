/** Colors of the treemap, for each theme: text on every tile keeps a contrast of at least 4.5:1. */
export type Theme = 'light' | 'dark'

const PALETTE = {
  light: ['#bfd6e6', '#ccd6fa', '#bbdfd7', '#d7d3ff', '#c1d5ff', '#c2ecf5', '#b4e6ed', '#e2d5f5', '#adc5f2'],
  dark: ['#305466', '#344677', '#25514a', '#423b76', '#26467e', '#20546b', '#18525f', '#513864', '#274470'],
}

/** The path, not the rank, identifies a folder across scans and sort orders. */
export function sizeColor(path: string, theme: Theme): string {
  let index = 0
  for (let i = 0; i < path.length; i++) index = (index * 31 + path.charCodeAt(i)) >>> 0
  const colors = PALETTE[theme]
  return colors[index % colors.length]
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
