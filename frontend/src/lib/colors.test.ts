import { describe, expect, test } from 'vitest'
import icon from '../../public/icon.svg?raw'
import type { DiffOut, TreeOut } from '../api/schema.gen'
import { PALETTES, SIZE_COLORS, changeColor, sizeColor, tileText, type Theme } from './colors'
import { OTHER, changeBlocks, changeLines, parentPath, sizeBlocks } from './blocks'

const GB = 1e9
const THEMES: Theme[] = ['light', 'dark']

/** WCAG contrast ratio of two CSS colors (hex or hsl). */
function contrast(a: string, b: string): number {
  const luminance = (color: string) => {
    let rgb: number[]
    if (color.startsWith('#')) rgb = [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16) / 255)
    else {
      const [h, s, l] = color.match(/[\d.]+/g)!.map(Number)
      const sat = s / 100
      const light = l / 100
      const f = (n: number) => {
        const k = (n + h / 30) % 12
        return light - sat * Math.min(light, 1 - light) * Math.max(-1, Math.min(k - 3, 9 - k, 1))
      }
      rgb = [f(0), f(8), f(4)]
    }
    const [r, g, bl] = rgb.map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}

describe('treemap colors', () => {
  test.each(PALETTES)('the main Media folders stay distinct in both modes of %s', palette => {
    const logo = new DOMParser().parseFromString(icon, 'image/svg+xml')
    const fills = Array.from(logo.querySelectorAll('rect[fill]'), rect => rect.getAttribute('fill'))
    const folders = ['Series', 'Movies', 'Music', 'Kids', 'Concerts']
    for (const theme of THEMES) {
      const colors = folders.map(path => sizeColor(path, theme, palette))
      const small = ['#recycle', 'Downloads'].map(path => sizeColor(path, theme, palette))
      expect(new Set([...colors, ...small]).size).toBe(folders.length + small.length)
      if (palette === 'classic' && theme === 'light') expect(fills).toEqual(expect.arrayContaining(colors))
    }
  })

  test('changes: grey when unchanged, teal when space was freed, coral when it grew', () => {
    expect(changeColor(0, 100 * GB, 'dark')).toBe('#3a3a3a')
    expect(changeColor(-5 * GB, 100 * GB, 'dark')).not.toEqual(changeColor(5 * GB, 100 * GB, 'dark'))
    // Bigger changes are more intense: more saturated.
    const saturation = (color: string) => Number(color.match(/, ([\d.]+)%/)![1])
    expect(saturation(changeColor(50 * GB, 100 * GB, 'light'))).toBeGreaterThan(saturation(changeColor(1 * GB, 100 * GB, 'light')))
  })

  test('labels stay readable on every size color and across the changes scale', () => {
    for (const theme of THEMES) {
      for (const palette of PALETTES) {
        for (const color of SIZE_COLORS[palette][theme]) {
          expect(contrast(color, tileText(theme)), `${palette} ${theme} ${color}`).toBeGreaterThanOrEqual(4.5)
        }
      }
      for (const delta of [0, -1, 1, -1e9, 1e9, -2e9, 2e9, -1e13, 1e13]) {
        expect(contrast(changeColor(delta, 1e10, theme), tileText(theme))).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})

describe('treemap blocks', () => {
  const tree: TreeOut = {
    scan: {} as TreeOut['scan'], path: '', size: 1000, files: 10, dirs: 3, other_size: 4,
    children: [
      { name: 'b', path: 'b', size: 396, files: 2, dirs: 0, has_children: false },
      { name: 'a', path: 'a', size: 600, files: 8, dirs: 2, has_children: true },
    ],
  }

  test('"Size": largest first, «name / size (% of parent)», and the loose files from 0.5 %', () => {
    const blocks = sizeBlocks(tree, 'light', 'classic')
    expect(blocks.filter(block => block.value).map(block => block.name)).toEqual(['a', 'b'])
    expect(blocks.at(-1)?.after).toBe(tree.other_size)
    expect(blocks[0].lines).toEqual(['600\u00a0B', '60%'])
    expect(blocks[0].navigable).toBe(true)
    const withOther = sizeBlocks({ ...tree, other_size: 6 }, 'light', 'classic')
    expect(withOther.map(block => block.name)).toContain('Loose files and small folders')
  })

  test('changing palettes recolors folders, but a new size ranking does not, and loose files stay neutral', () => {
    const larger = { ...tree, size: 1600, children: [tree.children[1], { ...tree.children[0], size: 996 }] }
    for (const theme of THEMES) {
      const maps = PALETTES.map(palette => {
        const blocks = sizeBlocks(tree, theme, palette)
        const ranked = sizeBlocks(larger, theme, palette)
        expect(ranked[0].color).toBe(blocks[1].color)
        expect(ranked[1].color).toBe(blocks[0].color)
        return blocks
      })
      expect(new Set(maps.map(blocks => blocks[0].color)).size).toBe(PALETTES.length)
      const neutral = maps.map(blocks => blocks.find(item => item.key === OTHER)!.color)
      expect(new Set(neutral).size).toBe(1)
      expect(contrast(neutral[0], tileText(theme))).toBeGreaterThanOrEqual(4.5)
    }
  })

  test('"Changes": every folder of either scan, sized by max(before, after)', () => {
    const diff: DiffOut = {
      from_scan: {} as DiffOut['from_scan'], to_scan: {} as DiffOut['to_scan'], path: '', before: 300 * GB, after: 260 * GB,
      other_before: 0, other_after: 0, biggest: [],
      children: [
        { name: 'kept', path: 'kept', before: 100 * GB, after: 100.01 * GB, has_children: false },
        { name: 'gone', path: 'gone', before: 200 * GB, after: null, has_children: true },
        { name: 'new', path: 'new', before: null, after: 160 * GB, has_children: false },
      ],
    }
    const blocks = changeBlocks(diff, 'dark')
    expect(blocks.map(block => [block.name, block.value])).toEqual([['gone', 200 * GB], ['new', 160 * GB], ['kept', 100.01 * GB]])
    expect(blocks[0].lines).toEqual(['186\u00a0GiB → —', 'not in this scan'])
    expect(blocks[1].lines[1]).toBe('new')
    expect(blocks[2].lines[1]).toBe('+9.54\u00a0MiB')
  })

  test('change labels', () => {
    expect(changeLines(10 * GB, 12 * GB)).toEqual(['9.31\u00a0GiB → 11.2\u00a0GiB', '+1.86\u00a0GiB'])
    expect(changeLines(10 * GB, 10 * GB + 1e6)[1]).toBe('+977\u00a0KiB')
    expect(changeLines(10 * GB, 10 * GB)[1]).toBe('no change')
    expect(parentPath('a/b/c')).toBe('a/b')
    expect(parentPath('a')).toBe('')
  })
})
