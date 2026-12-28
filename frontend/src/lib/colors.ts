/** Colors of the treemap, for each theme: text on every tile keeps a contrast of at least 4.5:1. */
export type Theme = 'light' | 'dark'

export const PALETTES = ['classic', 'forest', 'lagoon', 'plum', 'terracotta'] as const
export type Palette = (typeof PALETTES)[number]

// Keep slots paired across modes. Classic keeps the five tiles of public/icon.svg and their shades.
export const SIZE_COLORS: Record<Palette, Record<Theme, readonly string[]>> = {
  classic: {
    light: [
      '#ffad86', '#a4b5ff', '#88dbcf', '#ec7462', '#72c1ee', '#abe6bc', '#f4b04f',
      '#6f9cf7', '#ab9bf1', '#ffdc83', '#57c98f', '#ffabb0', '#d4dffb', '#52c4c0',
    ],
    dark: [
      '#95472b', '#1d3f91', '#12676e', '#a13e35', '#225e89', '#35634a', '#895406',
      '#1d3f7f', '#584087', '#82621a', '#126b45', '#8b3d52', '#54658a', '#075257',
    ],
  },
  forest: {
    light: [
      '#ffc5a1', '#a995db', '#57c5b0', '#77afe6', '#afc36c', '#b5e6b8', '#edb648',
      '#65bc86', '#9fd8e2', '#bee984', '#c9aceb', '#eb8d6b', '#ffe2b9', '#ec94ad',
    ],
    dark: [
      '#703617', '#56437f', '#094b47', '#295887', '#455527', '#46754d', '#935004',
      '#1e6847', '#336774', '#537519', '#714592', '#923e2a', '#83673d', '#8f365b',
    ],
  },
  lagoon: {
    light: [
      '#9bbdf4', '#ffcab0', '#8de8db', '#b5a1f4', '#5caed1', '#ffc4ec', '#ff957f',
      '#48cacf', '#71d3a3', '#ffcd5c', '#789ef7', '#f380a2', '#b1efb5', '#86dcfc',
    ],
    dark: [
      '#484e79', '#844632', '#406d86', '#5f428b', '#163957', '#844774', '#a84338',
      '#01686e', '#0d674a', '#8d6203', '#27499d', '#9c3561', '#377947', '#006491',
    ],
  },
  plum: {
    light: [
      '#ffc49b', '#9992ce', '#f8cee4', '#efbb53', '#79c6de', '#b5ebce', '#f08fad',
      '#b092ed', '#f8dfa1', '#70b4f2', '#61ceba', '#d674bf', '#c6d8fd', '#ef935e',
    ],
    dark: [
      '#754130', '#3c368f', '#91557e', '#875c00', '#1d647e', '#43705d', '#9c3964',
      '#63429c', '#6e652b', '#355abb', '#086862', '#80307c', '#535c85', '#a4442a',
    ],
  },
  terracotta: {
    light: [
      '#f1a6b8', '#58bca7', '#dda648', '#99c27c', '#ffb573', '#91c2e3', '#64b4c3',
      '#f08c66', '#f5cdb5', '#9ee0d8', '#f6d28b', '#b291d7', '#c5b4ea', '#de7891',
    ],
    dark: [
      '#8f4c5f', '#115943', '#764708', '#466931', '#a9570b', '#3b6188', '#185b71',
      '#9d4429', '#835948', '#227574', '#80642e', '#704488', '#585184', '#9b3456',
    ],
  },
}

/** The path, not the rank, identifies a folder across scans and sort orders. */
export function sizeColor(path: string, theme: Theme, palette: Palette): string {
  let index = 0
  for (let i = 0; i < path.length; i++) index = (index * 31 + path.charCodeAt(i)) >>> 0
  // Mix higher bits into the palette slot so similar paths don't all hit the same few colors.
  const slot = (index ^ (index >>> 12)) >>> 0
  const colors = SIZE_COLORS[palette][theme]
  return colors[slot % colors.length]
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
