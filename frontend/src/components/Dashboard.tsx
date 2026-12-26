import { useEffect, useRef } from 'react'
import { Link, useNavigationType } from 'react-router'
import { errorMessage, query } from '../api/client'
import { useDashboard, useFavorites } from '../api/hooks'
import type { CapacityForecastOut, DirectorySummaryOut, SettingsOut } from '../api/schema.gen'
import { useI18n } from '../i18n'
import { directoryChanges, type VolumeSummary } from '../lib/dashboard'
import { formatBytes, formatDateTime, formatDelta, formatPercent, formatRelative } from '../lib/format'
import { useNow } from '../lib/hooks'
import { progressPhase } from '../lib/messages'
import { Freshness } from './DirectoryPage'
import { FavoriteSummary } from './FolderHistory'
import { DEFAULT_HISTORY_DAYS } from './History'
import { Icon } from './Icon'
import { ChartState } from './LineChart'
import { Bar, levelOf, Notice, type Level } from './ui'
import styles from './Dashboard.module.css'

interface Reading extends VolumeSummary {
  level: Level | null
  stale: boolean
  forecast?: CapacityForecastOut
}

function Attention({ readings, items, now }: {
  readings: Reading[]; items: DirectorySummaryOut[]; now: number
}) {
  const { t } = useI18n()
  const critical = readings.filter(volume => volume.level === 'critical')
  const warnings = readings.filter(volume => volume.level === 'warn')
  function priority({ last_attempt: attempt, last_scan: last }: DirectorySummaryOut) {
    if (attempt?.status === 'failed' || attempt?.status === 'interrupted') return 0
    return last?.error_count ? 1 : 2
  }
  const scans = items.filter(item => item.last_attempt || item.last_scan?.error_count)
    .sort((a, b) => priority(a) - priority(b))
  const count = critical.length + scans.length + warnings.length

  function volumeIssue({ id, sourceId, members, capacity, level, stale }: Reading) {
    if (!level) return null
    return <li key={id}>
      <Link to={`/directories/${sourceId}#history`} className={styles.issue} data-level={level}>
        <strong>{members.map(item => item.directory.name).join(' · ')}</strong>
        <span className={styles.reason}>
          <Icon name="warning" size={16} />
          <span><b>{t(`cards.level.${level}`)}</b> · {t('cards.volumeUsed', { percent: formatPercent(capacity.percent / 100, undefined, 1) })}
            {' · '}{t('cards.volumeFree', { free: formatBytes(capacity.free) })}{stale && <> · {t('dashboard.stale')}</>}
          </span>
        </span>
        <span className={styles.action}>{t('history.title')}<Icon name="chevron" size={16} /></span>
      </Link>
    </li>
  }

  return <section className={`card ${styles.panel}`} aria-labelledby="attention-title">
    <h2 id="attention-title">{t('dashboard.attention')}</h2>
    {count === 0 ? <p className={styles.clear}><Icon name="check" size={17} />{t('dashboard.clear')}</p>
      : <ul className={styles.list}>
        {critical.map(volumeIssue)}
        {scans.map(item => {
          const { directory, last_scan: last, last_attempt: attempt } = item
          return <li key={directory.id}>
            <Link to={`/directories/${directory.id}`} className={styles.issue}>
              <strong>{directory.name}</strong>
              <div>
                {attempt && <Freshness summary={item} now={now} />}
                {last && last.error_count > 0 && <p className={styles.reason}>
                  <Icon name="warning" size={16} />
                  <span>{t('dashboard.partial', { count: last.error_count, date: formatDateTime(last.finished_at) })}</span>
                </p>}
              </div>
              <span className={styles.action}>{t('dashboard.review')}<Icon name="chevron" size={16} /></span>
            </Link>
          </li>
        })}
        {warnings.map(volumeIssue)}
      </ul>}
  </section>
}

function FavoriteCards({ items }: { items: DirectorySummaryOut[] }) {
  const { t } = useI18n()
  const favorites = useFavorites(DEFAULT_HISTORY_DAYS)
  if (favorites.isSuccess && !favorites.data.items.length) return null
  const lastScans = new Map(items.map(({ directory, last_scan }) => [directory.id, last_scan?.id]))
  return <section aria-labelledby="dashboard-favorites">
    <div className={styles.favoriteHeading}>
      <h2 id="dashboard-favorites"><Icon name="star" size={19} />{t('folderHistory.favorites')}</h2>
      {favorites.data?.items.some(item => item.change) &&
        <span className="muted small">{t('dashboard.favoritePeriod', { count: DEFAULT_HISTORY_DAYS })}</span>}
    </div>
    <ChartState query={favorites} empty={null}>
      <ul className={styles.favorites}>
        {favorites.data?.items.map(item => {
          const { path, latest, directory_id: id } = item
          const history = `/directories/${id}${query({ historyPath: path })}#history`
          const earlier = latest?.openable && latest.scan_id !== lastScans.get(id)
          const map = latest?.openable
            ? `/directories/${id}${query({ path, scan: earlier ? latest.scan_id : null })}#contents` : null
          return <li key={item.id} className={`card ${styles.favorite}`}>
            <Link className={styles.shortcut} to={map ?? history}>
              <FavoriteSummary item={item} card />
              {earlier && <span className={`small ${styles.warning}`}>{t('dashboard.earlierMap')}</span>}
              {!map && <span className={`small ${styles.action}`}>
                <Icon name="history" size={16} />{t('dashboard.historyOnly')}
              </span>}
            </Link>
            {map && <Link to={history} className={`icon-button ${styles.historyLink}`}
              aria-label={t('folderHistory.viewPath', { path: `${item.directory_name} › ${path}` })} title={t('folderHistory.view')}>
              <Icon name="history" />
            </Link>}
          </li>
        })}
      </ul>
    </ChartState>
  </section>
}

function DirectoryLinks({ items }: { items: DirectorySummaryOut[] }) {
  const { t } = useI18n()
  return <span className={styles.members}>
    {items.map(({ directory, last_scan, last_attempt, progress }) => <span key={directory.id}>
      <Link to={`/directories/${directory.id}`} title={directory.path}>{directory.name}</Link>
      {!last_scan && !last_attempt && !progress && <small className="muted"> ({t('sidebar.never')})</small>}
    </span>)}
  </span>
}

function VolumeCard({ reading, now }: { reading: Reading; now: number }) {
  const { t, locale } = useI18n()
  const { id, members, capacity, sourceId, level, stale, forecast } = reading
  const share = capacity.percent / 100
  const percent = formatPercent(share, undefined, 1)
  const history = `/directories/${sourceId}#history`
  const target = !stale && forecast?.status === 'steady' ? forecast.targets.find(item =>
    item.status === 'estimated' && item.estimated_at && Date.parse(item.estimated_at) > now) : undefined
  return <article className={`card ${styles.volume}`} aria-labelledby={`volume-${id}`}>
    <div className={styles.row}>
      <h3 id={`volume-${id}`}><DirectoryLinks items={members} /></h3>
      {level && <span className={styles.level} data-level={level}>{t(`cards.level.${level}`)}</span>}
    </div>
    {level ? <>
      <div className={styles.row}>
        <strong className={styles.percent}>{percent}</strong>
        <strong>{t('cards.volumeFree', { free: formatBytes(capacity.free) })}</strong>
      </div>
      <Bar value={share} level={level} label={t('cards.volumeUsed', { percent })} />
      <p>{t('cards.volumeUsage', { used: formatBytes(capacity.used), total: formatBytes(capacity.total) })}</p>
    </> : <p>{t('history.forecast.status.invalid')}</p>}
    <div className={`${styles.row} muted small`}>
      <time dateTime={capacity.measured_at} title={formatDateTime(capacity.measured_at)}>
        {stale && <strong className={styles.warning}>{t('dashboard.stale')} · </strong>}
        {t('cards.measured', { time: formatRelative(capacity.measured_at, now) })}
      </time>
      <Link to={history}>{t('history.title')}</Link>
    </div>
    {target?.estimated_at && <Link className={styles.forecast} to={history}>
      <Icon name="trending" size={16} />
      {t('dashboard.forecast', {
        level: target.level === 'full' ? t('history.forecast.full') : t(target.level === 'warning' ? 'cards.level.warn' : 'cards.level.critical'),
        percent: formatPercent(target.percent / 100),
        date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(target.estimated_at)),
      })}
    </Link>}
  </article>
}

function ChangeList({ direction, changes }: {
  direction: 'increases' | 'decreases'; changes: ReturnType<typeof directoryChanges>['increases']
}) {
  const { t } = useI18n()
  const up = direction === 'increases'
  return <section aria-labelledby={direction}>
    <h3 id={direction}><Icon name={up ? 'up' : 'down'} size={16} />{t(`dashboard.${direction}`)}</h3>
    {!changes.length ? <p className="muted small">{t(up ? 'dashboard.noIncreases' : 'dashboard.noDecreases')}</p>
      : <ol className={styles.list}>
        {changes.map(({ directory, before, after, attempt, delta }) => {
          const detailed = before.has_detail && after.has_detail
          const destination = detailed ? query({ view: 'changes', scan: after.id, from: before.id }) : '#history'
          return <li key={directory.id}>
            <Link className={styles.change} to={`/directories/${directory.id}${destination}`}>
              <span className={styles.row}>
                <strong>{directory.name}</strong>
                <strong className={up ? 'delta-up' : 'delta-down'}>{formatDelta(delta)}</strong>
              </span>
              <code>{directory.path}</code>
              <span className="small muted">{t('treemap.comparing', {
                from: formatDateTime(before.finished_at), to: formatDateTime(after.finished_at),
              })}</span>
              {attempt && (attempt.status === 'failed' || attempt.status === 'interrupted' || attempt.status === 'cancelled')
                && <span className={`small ${styles.warning}`}>{t(`sidebar.attempt.${attempt.status}`)}</span>}
              {detailed ? <span className="visually-hidden">{t('directory.viewChanges')}</span>
                : <span className="small">{t('history.summaryOnly')} · {t('history.title')}</span>}
            </Link>
          </li>
        })}
      </ol>}
  </section>
}

function Activity({ items, timezone, now }: { items: DirectorySummaryOut[]; timezone: string; now: number }) {
  const { t } = useI18n()
  const active = items.flatMap(({ directory, progress }) => progress ? [{ directory, progress }] : [])
    .sort((a, b) => a.progress.status === b.progress.status
      ? (a.progress.position ?? Infinity) - (b.progress.position ?? Infinity)
      : a.progress.status === 'running' ? -1 : 1)
  const upcoming = items.flatMap(({ directory, next_run }) =>
    directory.enabled && next_run && Date.parse(next_run) > now ? [{ directory, next_run }] : [])
    .sort((a, b) => Date.parse(a.next_run) - Date.parse(b.next_run))
  return <section className={`card ${styles.panel}`} aria-labelledby="activity-title">
    <h2 id="activity-title">{t('dashboard.activity')}</h2>
    {!active.length ? <p className="muted small">{t('dashboard.idle')}</p>
      : <ul className={styles.list}>
        {active.map(({ directory, progress }) => {
          const phase = progressPhase(progress)
          const percent = progress.phase === 'scanning' ? progress.percent : null
          return <li key={progress.scan_id} className={styles.progress}>
            <div className={styles.row}>
              <Link to={`/directories/${directory.id}`}>{directory.name}</Link>
              <span>{phase}{percent !== null && <> {formatPercent(percent)}</>}</span>
            </div>
            {progress.status === 'running' && <Bar value={percent} label={`${directory.name} · ${phase}`} size="thin" level="progress" />}
          </li>
        })}
      </ul>}
    <div className={styles.row}>
      <h3>{t('dashboard.upcoming')}</h3>
      {upcoming.length > 0 && <span className="muted small">{timezone}</span>}
    </div>
    {!upcoming.length ? <p className="muted small">{t('dashboard.noSchedule')}</p>
      : <ol className={styles.list}>
        {upcoming.map(({ directory, next_run }) => <li key={directory.id} className={styles.row}>
          <Link to={`/directories/${directory.id}`}>{directory.name}</Link>
          <time className="small" dateTime={next_run}>{formatDateTime(next_run, undefined, timezone)}</time>
        </li>)}
      </ol>}
  </section>
}

export function Dashboard({ items, volumes, settings }: {
  items: DirectorySummaryOut[]; volumes: VolumeSummary[]; settings: SettingsOut
}) {
  const { t } = useI18n()
  const now = useNow()
  const dashboard = useDashboard(items, settings)
  const title = useRef<HTMLHeadingElement>(null)
  const focusOnEntry = useRef(useNavigationType() !== 'POP')
  useEffect(() => {
    if (focusOnEntry.current) title.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    document.title = `${t('dashboard.title')} · DiskSprawl`
    return () => { document.title = 'DiskSprawl' }
  }, [t])

  const readings = volumes.map(volume => {
    const { capacity } = volume
    const result = dashboard.data?.forecasts[volume.id]
    const forecast = result?.observed_until === capacity.measured_at ? result : undefined
    const staleAt = forecast?.stale_at ? Date.parse(forecast.stale_at)
      : Date.parse(capacity.measured_at) + Math.max(60, settings.capacity_interval_minutes * 3) * 60_000
    const level = capacity.total > 0 && capacity.used >= 0 && capacity.used + capacity.free > 0
      ? levelOf(capacity.percent, settings.warn_percent, settings.critical_percent) : null
    return { ...volume, level, forecast, stale: forecast?.status === 'stale' || now >= staleAt }
  })
  const missing = items.filter(item => !item.capacity)
  const changes = dashboard.data && directoryChanges(items, dashboard.data.previous)
  return <div className={styles.page}>
    <header className={styles.heading}>
      <h1 ref={title} tabIndex={-1}>{t('dashboard.title')}</h1>
      <span className="muted">{t('dashboard.directoryCount', { count: items.length })}
        {volumes.length > 0 && <> · {t('dashboard.volumeCount', { count: volumes.length })}</>}
      </span>
      <Link className="button secondary small" to="?settings=new"><Icon name="plus" size={16} />{t('home.add')}</Link>
    </header>
    <Attention readings={readings} items={items} now={now} />
    <FavoriteCards items={items} />
    <section aria-labelledby="dashboard-volumes">
      <h2 id="dashboard-volumes">{t('sidebar.volumes')}</h2>
      <div className={styles.volumes}>
        {readings.map(reading => <VolumeCard key={reading.id} reading={reading} now={now} />)}
      </div>
      {missing.length > 0 && <div className={`card ${styles.missing}`}>
        <span className="muted">{t('dashboard.noCapacity')}</span><DirectoryLinks items={missing} />
      </div>}
    </section>
    <div className={styles.details}>
      <section className={`card ${styles.panel}`} aria-labelledby="changes-title">
        <h2 id="changes-title">{t('dashboard.changes')}</h2>
        {dashboard.error ? <Notice error>{t('dashboard.loadError')} {errorMessage(dashboard.error)} <button type="button"
          className="button small secondary" onClick={() => void dashboard.refetch()}>{t('common.retry')}</button></Notice>
          : !changes ? <p className="muted" role="status">{t('shell.loading')}</p>
            : !changes.comparable ? <p className="muted">{t('dashboard.noComparison')}</p>
              : <>
                <p className="muted small">{t('dashboard.comparisonHelp')}</p>
                <div className={styles.changes}>
                  <ChangeList direction="increases" changes={changes.increases} />
                  <ChangeList direction="decreases" changes={changes.decreases} />
                </div>
              </>}
      </section>
      <Activity items={items} timezone={settings.timezone} now={now} />
    </div>
  </div>
}
