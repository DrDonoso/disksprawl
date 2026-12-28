import type { DiffOut, ScanOut, TreeOut } from '../api/schema.gen'
import { t } from '../i18n'
import { OTHER_SHARE, changeColor, sizeColor, type Palette, type Theme } from './colors'
import { formatBytes, formatDelta, formatPercent } from './format'

/** One row and its matching tile. `value` is the area, not the final size. */
export interface Block {
  key: string
  name: string
  path: string | null
  value: number
  before?: number | null
  after: number | null
  color: string
  lines: string[]
  title: string
  navigable: boolean
}

export const OTHER = '\0other'

/** "Size" view: each folder by its size, colored by path; label «name / size (% of parent)». */
export function sizeBlocks(tree: TreeOut, theme: Theme, palette: Palette, diff?: DiffOut): Block[] {
  const parent = tree.size || 1
  const previous = new Map(diff?.children.map(child => [child.path, child.before]))
  const blocks: Block[] = tree.children.map(child => {
    const share = formatPercent(child.size / parent, undefined, 1)
    return {
      key: child.path,
      name: child.name,
      path: child.path,
      value: child.size,
      before: previous.get(child.path),
      after: child.size,
      color: sizeColor(child.path, theme, palette),
      lines: [formatBytes(child.size), share],
      title: `${child.name} — ${formatBytes(child.size)} (${share})`,
      navigable: child.has_children,
    }
  })
  if (tree.other_size > 0) {
    const share = formatPercent(tree.other_size / parent, undefined, 1)
    blocks.push({
      key: OTHER,
      name: t('treemap.otherFiles'),
      path: null,
      value: tree.other_size > OTHER_SHARE * parent ? tree.other_size : 0,
      before: diff?.other_before,
      after: tree.other_size,
      color: theme === 'dark' ? '#2b2f36' : '#d5d9de',
      lines: [formatBytes(tree.other_size), share],
      title: `${t('treemap.otherFiles')} — ${formatBytes(tree.other_size)} (${share})`,
      navigable: false,
    })
  }
  return blocks.sort((a, b) => b.value - a.value)
}

type ComparisonScan = Pick<ScanOut, 'options' | 'error_count'>

export function sameMeasurement(a: ScanOut['options'], b: ScanOut['options']): boolean {
  return a.measure === b.measure && a.one_filesystem === b.one_filesystem
    && a.excludes.length === b.excludes.length && a.excludes.every(pattern => b.excludes.includes(pattern))
}

export function comparable(before: ComparisonScan, after: ComparisonScan): boolean {
  return !before.error_count && !after.error_count && sameMeasurement(before.options, after.options)
}

/** Nearest scan within a day of the week mark. The list is newest first, including on ties. */
export function weekEarlier<T extends Pick<ScanOut, 'finished_at'>>(shown: T | undefined, earlier: T[]) {
  if (!shown?.finished_at) return
  const target = Date.parse(shown.finished_at) - 7 * 86_400_000
  const distance = (scan: T) => Math.abs(Date.parse(scan.finished_at ?? '') - target)
  const closest = earlier.reduce<T | undefined>((best, scan) => !best || distance(scan) < distance(best) ? scan : best, undefined)
  if (closest && distance(closest) <= 86_400_000) return closest
}

/** Missing detail is not proof a folder was deleted. */
export function changeLines(before: number | null, after: number | null): [string, string] {
  const delta = (after ?? 0) - (before ?? 0)
  const sizes = `${before === null ? t('treemap.absent') : formatBytes(before)} → ${after === null ? t('treemap.absent') : formatBytes(after)}`
  if (before === null) return [sizes, t('treemap.new')]
  if (after === null) return [sizes, t('treemap.notListed')]
  return [sizes, delta === 0 ? t('treemap.unchanged') : formatDelta(delta)]
}

/** Use the maximum for the map area only, so folders absent at the end remain visible. */
export function changeBlocks(diff: DiffOut, theme: Theme): Block[] {
  const parent = Math.max(diff.before ?? 0, diff.after ?? 0) || 1
  const blocks: Block[] = diff.children.map(child => {
    const lines = changeLines(child.before, child.after)
    return {
      key: child.path,
      name: child.name,
      path: child.path,
      value: Math.max(child.before ?? 0, child.after ?? 0),
      before: child.before,
      after: child.after,
      color: changeColor((child.after ?? 0) - (child.before ?? 0), child.before ?? 0, theme),
      lines,
      title: `${child.name} — ${lines.join(' · ')}`,
      navigable: child.has_children,
    }
  })
  const other = Math.max(diff.other_before, diff.other_after)
  if (other > 0) {
    const lines = changeLines(diff.other_before, diff.other_after)
    blocks.push({
      key: OTHER,
      name: t('treemap.otherFiles'),
      path: null,
      value: other > OTHER_SHARE * parent ? other : 0,
      before: diff.other_before,
      after: diff.other_after,
      color: changeColor(diff.other_after - diff.other_before, diff.other_before, theme),
      lines,
      title: `${t('treemap.otherFiles')} — ${lines.join(' · ')}`,
      navigable: false,
    })
  }
  return blocks.sort((a, b) => b.value - a.value)
}

/** The parent of a path below the directory (`a/b` → `a`, `a` → ''). */
export function parentPath(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? '' : path.slice(0, index)
}
