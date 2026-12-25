import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useNavigationType, useParams, useSearchParams } from 'react-router'
import { ApiError, errorMessage } from '../api/client'
import { useDownloadLog, useOverview, useRefreshDirectory, useRetainedScans, useScanNow, useScans, useSettings } from '../api/hooks'
import type { DirectorySummaryOut, ScanOut } from '../api/schema.gen'
import { useI18n } from '../i18n'
import { failureReason } from '../lib/messages'
import { formatDateTime, formatDelta, formatDuration, formatRelative, formatShortDateTime } from '../lib/format'
import { comparable } from '../lib/blocks'
import { useNow } from '../lib/hooks'
import { Cards } from './Cards'
import { Explorer, scanParam } from './Explorer'
import { History } from './History'
import { Icon } from './Icon'
import { ScanProgress } from './ScanProgress'
import { useSettingsTarget } from './Shell'
import { Notice } from './ui'
import styles from './DirectoryPage.module.css'

export function ScanErrors({ scan }: { scan: ScanOut }) {
  const { t } = useI18n()
  const downloadLog = useDownloadLog()
  if (!scan.error_count) return null
  return <details className={styles.errors}>
    <summary>{t('directory.withErrors', { count: scan.error_count })}</summary>
    <p className="muted small">{t('directory.errorsHelp')}</p>
    <ul>
      {scan.error_sample.map((error, index) => <li key={index}>
        <code>{error.path || '/'}</code> — {error.message}
      </li>)}
    </ul>
    {scan.error_count > scan.error_sample.length && <p className="muted small">
      {t('directory.moreErrors', { count: scan.error_count - scan.error_sample.length })}
    </p>}
    {scan.has_log && <button type="button" className={`button secondary small ${styles.errorsLog}`}
      disabled={downloadLog.isPending} onClick={() => downloadLog.mutate(scan.id)}>
      <Icon name="download" size={16} />{t('directory.errorsLog')}
    </button>}
    {downloadLog.error && <Notice error>{errorMessage(downloadLog.error)}</Notice>}
  </details>
}

/** "Updated 3 hours ago", or why the data on screen is older than the last attempt. */
export function Freshness({ summary, now }: { summary: DirectorySummaryOut; now: number }) {
  const { t } = useI18n()
  const { last_scan: last, last_attempt: attempt } = summary
  if (attempt) {
    const status = attempt.status as 'failed' | 'cancelled' | 'interrupted'
    const time = formatRelative(attempt.finished_at, now)
    const reason = status === 'failed' ? failureReason(attempt.message) : null
    return <p className={`${styles.freshness} ${styles.warning}`} role="status">
      <Icon name="warning" size={16} />
      <span>
        {last?.finished_at
          ? t(`directory.attempt.${status}.withData`, { time, date: formatShortDateTime(last.finished_at) })
          : t(`directory.attempt.${status}.withoutData`, { time })}
        {reason && <> {t('directory.reason', { reason })}</>}
      </span>
    </p>
  }
  if (!last?.finished_at) return <p className={styles.freshness}>{t('directory.never')}</p>
  const details = t('directory.updatedDetails', {
    date: formatDateTime(last.finished_at),
    duration: formatDuration(last.duration_seconds),
    engine: t(`engines.${last.engine}.name`),
  })
  return <p className={styles.freshness}>
    <time dateTime={last.finished_at} title={details}>{t('directory.updated', { time: formatRelative(last.finished_at, now) })}</time>
    <span className="visually-hidden"> ({details})</span>
  </p>
}

export function DirectoryPage() {
  const { id } = useParams()
  return <Directory key={id} id={Number(id)} />
}

function Directory({ id }: { id: number }) {
  const { t } = useI18n()
  const overview = useOverview(id)
  const scans = useScans(id, 3650)
  const retained = useRetainedScans(id)
  const settings = useSettings()
  const scanNow = useScanNow()
  const download = useDownloadLog()
  const [, openSettings] = useSettingsTarget()
  const refresh = useRefreshDirectory()
  const now = useNow()
  const active = overview.data?.progress?.scan_id
  const [running, setRunning] = useState<number>()
  const [finished, setFinished] = useState<number>()
  const [search, setSearch] = useSearchParams()
  const contents = useRef<HTMLElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const navigate = useNavigate()
  const { hash, key } = useLocation()
  const focusOnEntry = useRef(useNavigationType() !== 'POP')
  const loaded = Boolean(overview.data)

  useEffect(() => {
    if (!loaded) return
    // The router can reach a fragment before the directory and its sections have loaded.
    const section = hash === '#history' ? document.getElementById('history')
      : hash === '#contents' ? contents.current : null
    const initial = focusOnEntry.current
    focusOnEntry.current = false
    if (!section) {
      if (initial) title.current?.focus({ preventScroll: true })
      return
    }
    section.focus({ preventScroll: true })
    section.scrollIntoView?.({ block: 'start' })
    if (hash !== '#history') return
    // The treemap above History and the charts themselves fill in independently.
    const observer = new ResizeObserver(() => {
      if (document.activeElement === section) section.scrollIntoView?.({ block: 'start' })
      else observer.disconnect()
    })
    if (contents.current) observer.observe(contents.current)
    observer.observe(section)
    return () => observer.disconnect()
  }, [loaded, hash, key])

  // Viewing a folder's history does not move the map or replace its comparison.
  function openHistory(directoryId: number, path: string) {
    const next = new URLSearchParams(directoryId === id ? search : undefined)
    const days = search.get('days')
    if (days) next.set('days', days)
    if (path) next.set('historyPath', path)
    else next.delete('historyPath')
    void navigate({ pathname: `/directories/${directoryId}`, search: next.toString(), hash: '#history' })
  }

  // A scan chosen in the history (null: the latest) goes to the treemap, and so do the page and
  // the keyboard: the treemap is above the history.
  function openScan(scan: number | null, target?: 'changes' | { path: string }) {
    const next = new URLSearchParams(search)
    if (scan === null) next.delete('scan')
    else next.set('scan', String(scan))
    next.delete('from')
    if (target === 'changes') {
      next.set('view', 'changes')
      next.delete('path')
      next.delete('folder')
    } else if (target) {
      next.delete('view')
      next.delete('folder')
      next.set('path', target.path)
      void navigate({ search: next.toString(), hash: '#contents' })
      return
    }
    setSearch(next, { preventScrollReset: true })
    const section = contents.current
    if (!section) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    section.scrollIntoView?.({ block: 'start', behavior: still ? 'auto' : 'smooth' })
    section.focus({ preventScroll: true })
  }

  // When a scan ends, everything on screen reloads with the new data.
  useEffect(() => {
    if (active) setRunning(active)
    else if (running && loaded) {
      setRunning(undefined)
      setFinished(running)
      void refresh(id)
    }
  }, [active, id, refresh, running, loaded])

  useEffect(() => {
    if (overview.data) document.title = `${overview.data.directory.name} · DiskSprawl`
    return () => { document.title = 'DiskSprawl' }
  }, [overview.data])

  if (overview.isPending) return <p className="muted">{t('shell.loading')}</p>
  if (overview.error) {
    const missing = overview.error instanceof ApiError && overview.error.status === 404
    return <Notice error>{missing ? t('directory.notFound') : errorMessage(overview.error)}</Notice>
  }
  const summary = overview.data
  const { directory, progress, last_scan: last, last_attempt: attempt } = summary
  const busy = Boolean(progress) || scanNow.isPending
  const scanLabel = progress?.status === 'queued' ? t('directory.queued') : progress ? t('directory.scanning') : t('directory.scanNow')
  const completed = scans.data?.items.filter(item => item.status === 'completed') ?? []
  const previous = completed[0]?.id === last?.id ? completed[1] : undefined
  const chosen = scanParam(search, 'scan')
  const historical = chosen !== null && chosen !== last?.id
  const justFinished = last && !busy && !attempt && (finished === last.id || scanNow.data?.scan_id === last.id)
  return <div className={styles.page}>
    <header className={styles.header}>
      <div className={styles.titles}>
        <div className={styles.name}>
          <h1 ref={title} tabIndex={-1}>{directory.name}</h1>
          <button type="button" className="icon-button" aria-label={t('settings.editName', { name: directory.name })}
            title={t('common.edit')} onClick={() => openSettings(id)}><Icon name="edit" size={17} /></button>
        </div>
        <p className={`mono ${styles.path}`}>{directory.path}</p>
        {!attempt && <Freshness summary={summary} now={now} />}
      </div>
      {last && <nav className={`${styles.links} ${styles.jumps}`} aria-label={t('directory.jump')}>
        <a href="#contents">{t('treemap.title')}</a>
        <a href="#history">{t('history.title')}</a>
      </nav>}
      <button type="button" className="button" disabled={busy} onClick={() => scanNow.mutate(id)}>
        <Icon name="scan" size={18} />{scanLabel}
      </button>
    </header>
    {attempt && <div className={`notice ${styles.incident}`}>
      <Freshness summary={summary} now={now} />
      <div className={styles.links}>
        <button className="button secondary small" type="button" onClick={() => openSettings(id)}>{t('directory.review')}</button>
        {attempt.has_log && <button className="button secondary small" type="button" disabled={download.isPending}
          onClick={() => download.mutate(attempt.id)}>{t('history.log')}</button>}
        <button className="button small" type="button" disabled={busy} onClick={() => scanNow.mutate(id)}>{t('common.retry')}</button>
      </div>
      {download.error && <Notice error>{errorMessage(download.error)}</Notice>}
    </div>}
    {last && <ScanErrors scan={last} />}
    {scanNow.error && <Notice error>{errorMessage(scanNow.error)}</Notice>}
    {progress && <ScanProgress progress={progress} />}
    {progress && last && <p className="muted small">{t('directory.previousResults')}</p>}
    {justFinished && <div className={styles.result} data-partial={last.error_count > 0} role="status">
      <Icon name={last.error_count ? 'warning' : 'check'} size={18} />
      <span>{t('directory.finished', { duration: formatDuration(last.duration_seconds) })}
        {last.error_count > 0 && <> · {t('cards.errors', { count: last.error_count })}</>}
        {previous && comparable(previous, last) && last.total_bytes !== null && previous.total_bytes !== null
          && <> · {formatDelta(last.total_bytes - previous.total_bytes)}</>}
      </span>
      {previous?.has_detail && <button type="button" className="button secondary small"
        onClick={() => openScan(null, 'changes')}>{t('directory.viewChanges')}</button>}
    </div>}
    {historical && <strong className="small">{t('cards.current')}</strong>}
    <Cards summary={summary} settings={settings.data} now={now} previous={previous} />
    {last
      ? <Explorer summary={summary} scans={retained} ref={contents} onHistory={path => openHistory(id, path)} />
      : !progress && <section className={`card ${styles.empty}`}>
        <h2>{t('directory.emptyTitle')}</h2>
        <p className="muted">{t('directory.emptyText')}</p>
      </section>}
    <History summary={summary} settings={settings.data} retained={retained.data?.items}
      shown={chosen} onOpen={openScan} onHistory={openHistory} />
  </div>
}
