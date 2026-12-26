import { useMemo, useState, type RefObject } from 'react'
import type { DiffChangeOut } from '../api/schema.gen'
import { useI18n } from '../i18n'
import { changeLines, type Block } from '../lib/blocks'
import { formatBytes, formatDelta, formatPercent } from '../lib/format'
import { Icon } from './Icon'
import styles from './Explorer.module.css'

function delta(row: Block) {
  return row.before === undefined ? 0 : (row.after ?? 0) - (row.before ?? 0)
}

export function Delta({ before, after }: { before: number | null; after: number | null }) {
  const { t } = useI18n()
  const value = (after ?? 0) - (before ?? 0)
  const note = before === null ? t('treemap.new') : after === null ? t('treemap.notListed') : null
  return <span className={value > 0 ? 'delta-up' : value < 0 ? 'delta-down' : 'muted'}>
    {value ? formatDelta(value) : '0'}{note && <> · {note}</>}
  </span>
}

interface FolderActions {
  items: Block[]
  active: string | null
  highlight: (key: string | null) => void
  open: (item: Block) => void
  history: (item: Block) => void
  inspect?: (path: string) => void
}

/** The first-level changes are independent. The deeper "biggest changes" can overlap. */
export function ChangeBars({ items, active, highlight, open }: FolderActions) {
  const { t } = useI18n()
  const ranked = useMemo(() => items.filter(row => delta(row) !== 0).sort((a, b) => Math.abs(delta(b)) - Math.abs(delta(a))), [items])
  const maximum = ranked.length ? Math.abs(delta(ranked[0])) : 0
  return <div className={styles.bars} role="group" aria-label={t('treemap.impact')}>
    <div className={styles.barHead}>
      <h3>{t('treemap.impact')}</h3>
      <span className="small muted">{t('treemap.scale')}</span>
    </div>
    {!ranked.length && <p className="muted">{t('treemap.biggestEmpty')}</p>}
    {ranked.slice(0, 10).map(row => {
      const value = delta(row)
      return <button key={row.key} type="button" className={styles.barRow} data-active={active === row.key}
        title={row.title} onClick={() => open(row)}
        onMouseEnter={() => highlight(row.key)} onMouseLeave={() => highlight(null)}
        onFocus={() => highlight(row.key)} onBlur={() => highlight(null)}>
        <span className={styles.barName}>{row.name}{row.navigable && <Icon name="chevron" size={14} />}</span>
        <span className={styles.plot} aria-hidden="true">
          <span className={value > 0 ? styles.increase : styles.decrease} style={{ width: `${50 * Math.abs(value) / maximum}%` }} />
        </span>
        <strong><Delta before={row.before ?? null} after={row.after} /></strong>
      </button>
    })}
    {ranked.length > 10 && <p className="muted small">{t('treemap.topChanges', { count: ranked.length })}</p>}
  </div>
}

type Sort = 'size' | 'name' | 'change'

export function FolderList({ items, caption, total, changes, comparing, past, active, highlight, open, history, inspect, search,
  onSearch, target, targetRef }: FolderActions & {
  caption: string
  total: number | null
  changes: boolean
  comparing: boolean
  past: boolean
  search: string
  onSearch: (value: string) => void
  target: string | null
  targetRef: RefObject<HTMLTableRowElement | null>
}) {
  const { t, locale } = useI18n()
  const [sort, setSort] = useState<Sort>('size')
  const order = !comparing && sort === 'change' ? 'size' : sort
  const term = search.trim().toLocaleLowerCase(locale)
  const rows = useMemo(() => {
    const names = new Intl.Collator(locale, { numeric: true })
    return items.filter(row => !term || row.name.toLocaleLowerCase(locale).includes(term)).sort((a, b) => {
      if (order === 'change') return Math.abs(delta(b)) - Math.abs(delta(a))
      if (order === 'size') return (b.after ?? -1) - (a.after ?? -1)
      return names.compare(a.name, b.name)
    })
  }, [items, locale, order, term])
  return <div className={styles.folders}>
    <div className={styles.filters}>
      <input type="search" className="input" aria-label={t('treemap.filter')} placeholder={t('treemap.filter')}
        value={search} onChange={event => onSearch(event.target.value)} />
      <select className="input" aria-label={t('treemap.sort')} value={order}
        onChange={event => setSort(event.target.value as Sort)}>
        <option value="size">{t('treemap.sortSize')}</option>
        <option value="name">{t('treemap.sortName')}</option>
        {comparing && <option value="change">{t('treemap.sortChange')}</option>}
      </select>
    </div>
    <div className={styles.tableWrap} role="region" tabIndex={0} aria-label={caption}>
      <table>
        <caption className="visually-hidden">{caption}</caption>
        <thead><tr>
          <th scope="col">{t('treemap.columns.name')}</th>
          <th scope="col" className="number">{changes && !past ? t('treemap.columns.after') : t('treemap.columns.size')}</th>
          <th scope="col" className="number">{t(changes ? 'treemap.columns.finalShare' : 'treemap.columns.share')}</th>
          {comparing && <th scope="col" className="number">{t('treemap.columns.change')}</th>}
        </tr></thead>
        <tbody>
          {rows.map(row => <tr key={row.key} ref={target === row.key ? targetRef : undefined} tabIndex={-1}
            data-active={active === row.key} onMouseEnter={() => highlight(row.key)} onMouseLeave={() => highlight(null)}
            onFocus={() => highlight(row.key)} onBlur={() => highlight(null)}>
            <td><div className={styles.rowActions}>
              {row.navigable
                ? <button type="button" className={styles.rowLink} onClick={() => open(row)}>
                  <Icon name="folder" size={16} />{row.name}
                </button>
                : <span className={styles.rowName}>{row.path !== null && <Icon name="folder" size={16} />}{row.name}</span>}
              {inspect && row.path !== null && row.after !== null && <button type="button" className={styles.rowAction}
                onClick={() => inspect(row.key)} aria-label={t('inspection.openPath', { path: row.path })} title={t('inspection.open')}>
                <Icon name="inspect" size={17} />
              </button>}
              {row.path !== null && <button type="button" className={styles.rowAction} onClick={() => history(row)}
                aria-label={t('folderHistory.viewPath', { path: row.path })} title={t('folderHistory.view')}>
                <Icon name="history" size={17} />
              </button>}
            </div></td>
            <td className="number">{formatBytes(row.after)}</td>
            <td className="number">{total && row.after !== null ? formatPercent(row.after / total, undefined, 1) : '—'}</td>
            {comparing && <td className="number">{row.before === undefined ? '—' : <Delta before={row.before} after={row.after} />}</td>}
          </tr>)}
        </tbody>
      </table>
      {term && !rows.length && <p className="muted" role="status">{t('treemap.noResults')}</p>}
    </div>
  </div>
}

export function BiggestChanges({ changes, locate }: {
  changes: DiffChangeOut[]
  locate: (change: DiffChangeOut) => void
}) {
  const { t } = useI18n()
  return <div className={styles.biggest}>
    <h3 id="biggest-changes" tabIndex={-1}>{t('treemap.biggest')}</h3>
    {changes.length === 0
      ? <p className="muted">{t('treemap.biggestEmpty')}</p>
      : <ol>
        {changes.map(change => <li key={change.path}>
          <button type="button" className={styles.rowLink} onClick={() => locate(change)}
            title={t('treemap.locate')} aria-label={t('treemap.locatePath', { path: change.path })}>
            {change.path}
          </button>
          <span className="muted small"> {changeLines(change.before, change.after)[0]}</span>{' '}
          <strong><Delta before={change.before} after={change.after} /></strong>
        </li>)}
      </ol>}
  </div>
}
