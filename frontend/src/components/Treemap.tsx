import { Fragment, useMemo, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import type { Block } from '../lib/blocks'
import { useElementSize } from '../lib/hooks'
import { squarify } from '../lib/squarify'
import { tileText } from '../lib/colors'
import { useAppearance } from '../lib/theme'
import { Icon } from './Icon'
import styles from './Treemap.module.css'

/** Smaller tiles are still drawn; their full names and actions are in the folder list. */
const MIN_INTERACTIVE = 40

/** A squarified treemap of `items` (largest first), filling its container. */
export function Treemap({ items, label, empty, changes, active, highlight, open, history, inspect }: {
  items: Block[]
  label: string
  empty: ReactNode
  changes: boolean
  active: string | null
  highlight: (key: string | null) => void
  open: (item: Block) => void
  history: (item: Block) => void
  inspect?: (path: string) => void
}) {
  const [ref, size] = useElementSize<HTMLDivElement>()
  const { theme } = useAppearance()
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
      const showHistory = item.path !== null && tile.w >= 96 && tile.h >= 72
      const showInspect = inspect && roomy && item.path !== null && item.after !== null
      const content = tile.w > 48 && tile.h > 30 ? <>
        <span className={styles.title} data-action={showHistory} data-inspect={showInspect}>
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
      if (tile.w < MIN_INTERACTIVE || tile.h < MIN_INTERACTIVE) {
        return <div key={item.key} className={className} style={style} title={title} aria-hidden="true">{content}</div>
      }
      return <Fragment key={item.key}>
        <button type="button" className={className} style={style} title={title}
          aria-label={content ? undefined : title}
          onMouseEnter={() => highlight(item.key)} onMouseLeave={() => highlight(null)}
          onFocus={() => highlight(item.key)} onBlur={() => highlight(null)} onClick={() => open(item)}>
          {content}{content && <span className="visually-hidden"> ({t(item.navigable ? 'treemap.openHint' : 'treemap.locate')})</span>}
        </button>
        {showInspect && item.path !== null && <button type="button" className={styles.action}
          style={{ left: tile.x + tile.w - 73, top: tile.y + 5 }}
          aria-label={t('inspection.openPath', { path: item.path })} title={t('inspection.open')}
          onFocus={() => highlight(item.key)} onBlur={() => highlight(null)} onClick={() => inspect(item.key)}>
          <Icon name="inspect" size={18} />
        </button>}
        {showHistory && item.path !== null && <button type="button" className={styles.action}
          style={{ left: tile.x + tile.w - 37, top: tile.y + 5 }}
          aria-label={t('folderHistory.viewPath', { path: item.path })} title={t('folderHistory.view')}
          onFocus={() => highlight(item.key)} onBlur={() => highlight(null)} onClick={() => history(item)}>
          <Icon name="history" size={18} />
        </button>}
      </Fragment>
    })}
    {tiles.length === 0 && size.width > 0 && <div className={styles.empty}>{empty}</div>}
  </div>
}
