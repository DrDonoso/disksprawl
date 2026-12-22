import { useMemo, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import type { Block } from '../lib/blocks'
import { useElementSize } from '../lib/hooks'
import { squarify } from '../lib/squarify'
import { tileText } from '../lib/colors'
import { useTheme } from '../lib/theme'
import { Icon } from './Icon'
import styles from './Treemap.module.css'

/** Smaller tiles are still drawn; their full names and actions are in the folder list. */
const MIN_INTERACTIVE = 40

/** A squarified treemap of `items` (largest first), filling its container. */
export function Treemap({ items, label, empty, changes, active, highlight, open }: {
  items: Block[]
  label: string
  empty: ReactNode
  changes: boolean
  active: string | null
  highlight: (key: string | null) => void
  open: (item: Block) => void
}) {
  const [ref, size] = useElementSize<HTMLDivElement>()
  const theme = useTheme()
  const { t } = useI18n()
  const tiles = useMemo(
    () => squarify(items.map(item => ({ item, value: item.value })), 0, 0, size.width, size.height),
    [items, size.width, size.height],
  )
  const color = tileText(theme)
  return <div ref={ref} className={styles.map} role="group" aria-label={label}>
    {tiles.map(tile => {
      const { item } = tile
      const style = { left: tile.x, top: tile.y, width: tile.w, height: tile.h, background: item.color, color }
      const roomy = tile.w >= 138 && tile.h >= 110
      const content = tile.w > 48 && tile.h > 30 ? <>
        <span className={styles.title}>
          <span className={styles.name}>{item.name}</span>
          {item.navigable && tile.w > 78 && <Icon name="chevron" size={15} />}
        </span>
        {tile.h > 50 && <span className={styles.values}>
          {item.lines.map((line, index) => <span key={index}
            className={(index === 0 && (tile.w < (changes ? 160 : 85) || tile.h < 68)) ? 'visually-hidden' : styles.line}
            data-emphasis={index === (changes ? 1 : 0)}> {line}</span>)}
        </span>}
      </> : null
      const className = `${styles.tile} ${roomy ? styles.roomy : ''} ${active === item.key ? styles.highlight : ''}`
      const title = item.navigable ? t('treemap.openTitle', { title: item.title }) : item.title
      return tile.w >= MIN_INTERACTIVE && tile.h >= MIN_INTERACTIVE
        ? <button key={item.key} type="button" className={className} style={style} title={title}
          aria-label={content ? undefined : title}
          onMouseEnter={() => highlight(item.key)} onMouseLeave={() => highlight(null)}
          onFocus={() => highlight(item.key)} onBlur={() => highlight(null)} onClick={() => open(item)}>
          {content}{content && <span className="visually-hidden"> ({t(item.navigable ? 'treemap.openHint' : 'treemap.locate')})</span>}
        </button>
        : <div key={item.key} className={className} style={style} title={title} aria-hidden="true">{content}</div>
    })}
    {tiles.length === 0 && size.width > 0 && <div className={styles.empty}>{empty}</div>}
  </div>
}
