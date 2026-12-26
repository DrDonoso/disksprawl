import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { errorMessage } from '../api/client'
import { useChangeFavorite, useFavorites, useFolderHistory } from '../api/hooks'
import type { DirectorySummaryOut, FavoriteSummaryOut, FolderChangeOut, FolderHistoryOut, FolderPointOut } from '../api/schema.gen'
import { useI18n } from '../i18n'
import { parentPath } from '../lib/blocks'
import { formatBytes, formatDateTime, formatDelta } from '../lib/format'
import { Icon } from './Icon'
import { ChartState, LineChart, type Point } from './LineChart'
import { Notice } from './ui'
import historyStyles from './History.module.css'
import styles from './FolderHistory.module.css'

type SelectHistory = (directoryId: number, path: string) => void

function nameOf(path: string) {
  return path.slice(path.lastIndexOf('/') + 1)
}

function Recorded({ point }: { point: FolderPointOut }) {
  const { t } = useI18n()
  return <span className={styles.recorded}>
    <strong>{formatBytes(point.size)}</strong>
    {(point.status === 'incomplete' || point.status === 'incompatible') &&
      <span className={styles.warning}>{t(`folderHistory.quality.${point.status}`)}</span>}
    <time dateTime={point.finished_at} className="muted">{formatDateTime(point.finished_at)}</time>
  </span>
}

function Change({ change }: { change: FolderChangeOut }) {
  const { locale, t } = useI18n()
  const start = new Date(change.from_finished_at)
  const end = new Date(change.to_finished_at)
  const sameDay = start.toDateString() === end.toDateString()
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: sameDay ? 'medium' : undefined })
  return <span className={styles.change}>
    <strong className={change.delta > 0 ? 'delta-up' : change.delta < 0 ? 'delta-down' : 'muted'}>
      <span className="visually-hidden">{t('treemap.net')} </span>{formatDelta(change.delta)}
    </strong>
    <span className="muted">{dates.formatRange(start, end)}</span>
  </span>
}

function Sparkline({ values, shrinking }: { values: (number | null)[]; shrinking: boolean }) {
  const sizes = values.filter(value => value !== null)
  if (sizes.length < 2) return null
  const low = Math.min(...sizes)
  const span = Math.max(...sizes) - low
  const line = values.map((value, i) => {
    if (value === null) return ''
    const x = 2 + 80 * i / (values.length - 1)
    const y = span ? 26 - 24 * (value - low) / span : 14
    return `${i === 0 || values[i - 1] === null ? 'M' : 'L'}${x},${y}`
  }).join(' ')
  return <svg className={styles.sparkline} viewBox="0 0 84 28" aria-hidden="true">
    <path d={line} fill="none" stroke={shrinking ? 'var(--reduction)' : 'var(--chart-line)'} strokeWidth={2} strokeLinejoin="round" />
  </svg>
}

export function FavoriteSummary({ item, card = false }: { item: FavoriteSummaryOut; card?: boolean }) {
  const parent = parentPath(item.path)
  return <span className={card ? styles.cardSummary : styles.summary}>
    <span className={styles.identity}>
      <strong>{nameOf(item.path)}{card && item.latest?.openable && <Icon name="chevron" size={16} />}</strong>
      <span className="muted">{item.directory_name}{parent && <> › {parent}</>}</span>
    </span>
    {item.latest && <Recorded point={item.latest} />}
    {item.change && <>
      <Sparkline values={item.sparkline} shrinking={item.change.delta < 0} />
      <Change change={item.change} />
    </>}
  </span>
}

export function Favorites({ days, current, onHistory }: {
  days: number; current?: number | null; onHistory: SelectHistory
}) {
  const { t } = useI18n()
  const favorites = useFavorites(days)
  const items = favorites.data?.items ?? []
  return <section className={styles.favorites} aria-labelledby="followed-folders">
    <h3 id="followed-folders">{t('folderHistory.favorites')}</h3>
    <ChartState query={favorites} empty={items.length ? null : t('folderHistory.emptyFavorites')}>
      <ul>
        {items.map(item => <li key={item.id}>
          <button type="button" className={styles.favorite} aria-current={item.id === current || undefined}
            onClick={() => onHistory(item.directory_id, item.path)}>
            <FavoriteSummary item={item} />
          </button>
        </li>)}
      </ul>
    </ChartState>
  </section>
}

function FolderChart({ data, shown, onOpen }: {
  data: FolderHistoryOut; shown: number | null; onOpen: (scan: number) => void
}) {
  const { t, locale } = useI18n()
  const points = useMemo(() => {
    const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
    const series: Point[] = []
    let gap = false
    for (const point of data.points) {
      const { status } = point
      const flagged = status === 'incomplete' || status === 'incompatible'
      if (point.size !== null) {
        const time = Date.parse(point.finished_at)
        const note = flagged ? ` · ${t(`folderHistory.quality.${status}`)}` : ''
        series.push({
          time, value: point.size, id: point.scan_id, openable: point.openable,
          label: `${dates.format(time)}: ${formatBytes(point.size)}${note}`,
          breakBefore: gap || flagged, flagged,
        })
      }
      gap = point.status !== 'ok'
    }
    return series
  }, [data.points, locale, t])
  const latest = data.points.findLast(point => point.size !== null)
  const statuses = new Set(data.points.map(point => point.status))
  return <>
    {latest ? <>
      <div className={styles.totals}>
        <Recorded point={latest} />
        {data.change && <Change change={data.change} />}
      </div>
      <LineChart points={points} label={t('folderHistory.size')} format={value => formatBytes(value)}
        onOpen={point => { if (point.id !== undefined) onOpen(point.id) }} current={shown} showReading />
      {points.length === 1 && <p className="muted small">{t('folderHistory.single')}</p>}
    </> : <p className={`muted ${historyStyles.placeholder}`} role="status">{t('folderHistory.empty')}</p>}
    {(['incomplete', 'incompatible', 'missing_folder', 'missing_detail'] as const).map(status =>
      statuses.has(status) && <p key={status} className="muted small">{t(`folderHistory.notes.${status}`)}</p>)}
  </>
}

export function FollowFolder({ directoryId, path, favorite, disabled, iconOnly = false }: {
  directoryId: number; path: string; favorite: number | null; disabled: boolean; iconOnly?: boolean
}) {
  const { t } = useI18n()
  const { change, busy } = useChangeFavorite({ directory_id: directoryId, path })
  const messageId = useId()
  const [confirming, setConfirming] = useState<number | null>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const { data: followed, reset } = change
  useEffect(() => {
    if (!followed) return
    const timer = window.setTimeout(reset, 4000)
    return () => window.clearTimeout(timer)
  }, [followed, reset])
  useEffect(() => {
    if (confirming !== null) cancelButton.current?.focus()
    else if ((change.isSuccess || change.isError) && document.activeElement === document.body) toggle.current?.focus({ preventScroll: true })
  }, [confirming, change.isSuccess, change.isError])
  const cancel = () => {
    setConfirming(null)
    toggle.current?.focus()
  }
  return <>
    <button type="button" ref={toggle} className={iconOnly ? `icon-button ${styles.star}` : 'button secondary small'}
      aria-pressed={favorite !== null} disabled={disabled || busy}
      aria-label={iconOnly ? t('folderHistory.followPath', { path }) : undefined}
      title={t(favorite !== null ? 'folderHistory.unfollow' : 'folderHistory.follow')}
      onClick={() => {
        if (favorite === null) change.mutate(null)
        else {
          reset()
          setConfirming(confirming === favorite ? null : favorite)
        }
      }}>
      <Icon name="star" size={iconOnly ? 26 : 17} fill={favorite !== null ? 'currentColor' : 'none'} />
      {!iconOnly && t(favorite !== null ? 'folderHistory.following' : 'folderHistory.follow')}
    </button>
    {favorite !== null && confirming === favorite && <div className={`notice ${styles.confirm}`} role="group"
      aria-labelledby={messageId} onKeyDown={event => { if (event.key === 'Escape') cancel() }}>
      <p id={messageId} role="alert">{t('folderHistory.confirm', { path })}</p>
      <button type="button" className="button danger small" disabled={disabled || busy}
        onClick={() => change.mutate(favorite, { onSuccess: cancel })}>{t('folderHistory.unfollow')}</button>
      <button type="button" ref={cancelButton} className="button quiet small" disabled={busy} onClick={cancel}>{t('common.cancel')}</button>
    </div>}
    {change.error && <div className={styles.failure}><Notice error>{errorMessage(change.error)}</Notice></div>}
    {followed && followed.id === favorite && createPortal(
      <div className={styles.toast} role="status">
        <Icon name="check" size={30} />
        {t('folderHistory.followed', { name: nameOf(followed.path) })}
      </div>, document.body,
    )}
  </>
}

export function FolderHistory({ summary, path, days, range, shown, onOpen, onHistory }: {
  summary: DirectorySummaryOut; path: string; days: number; range: ReactNode; shown: number | null
  onOpen: (scan: number) => void; onHistory: SelectHistory
}) {
  const { t } = useI18n()
  const { directory } = summary
  const history = useFolderHistory(summary, path, days)
  const favorite = history.data?.favorite_id ?? null
  return <section className={`card ${historyStyles.history}`} id="history" tabIndex={-1}
    aria-labelledby="history-title" aria-describedby="history-path">
    <div className={historyStyles.head}>
      <div className={styles.title}>
        <h2 id="history-title">{t('folderHistory.title', { name: nameOf(path) })}</h2>
        <p id="history-path" className="muted">{directory.name} › {path}</p>
      </div>
      <button type="button" className="button quiet small" onClick={() => onHistory(directory.id, '')}>
        <Icon name="back" size={17} />{t('folderHistory.back')}
      </button>
      <FollowFolder directoryId={directory.id} path={path} favorite={favorite} disabled={!history.data || Boolean(history.error)} />
    </div>
    <div className={styles.layout}>
      <div className={styles.chart}>
        <div className={historyStyles.head}>
          <h3>{t('folderHistory.size')}</h3>
          {range}
        </div>
        <ChartState query={history} empty={null}>
          {history.data && <FolderChart key={days} data={history.data} shown={shown} onOpen={onOpen} />}
        </ChartState>
      </div>
      <Favorites days={days} current={favorite} onHistory={onHistory} />
    </div>
    <p className={`${styles.help} small`}>
      <Icon name="history" size={18} />{t('folderHistory.retention')}
    </p>
  </section>
}
