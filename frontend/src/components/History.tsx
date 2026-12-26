import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { ToggleButton, ToggleButtonGroup } from 'react-aria-components'
import { errorMessage } from '../api/client'
import { useCapacityHistory, useDownloadLog, useScans } from '../api/hooks'
import type { CapacityForecastOut, DirectorySummaryOut, ForecastTargetOut, RetainedScanOut, ScanOut, ScanReferenceOut, SettingsOut } from '../api/schema.gen'
import { useI18n } from '../i18n'
import { formatBytes, formatDateTime, formatDelta, formatDuration, formatPercent } from '../lib/format'
import { comparable } from '../lib/blocks'
import { useNow } from '../lib/hooks'
import { failureReason } from '../lib/messages'
import { Favorites, FolderHistory } from './FolderHistory'
import { Icon } from './Icon'
import { InfoTip } from './InfoTip'
import { ChartState, LineChart, type Point } from './LineChart'
import { PinDialog, PinList } from './ScanPins'
import { Notice } from './ui'
import styles from './History.module.css'

export const DEFAULT_HISTORY_DAYS = 90
const RANGES = [30, DEFAULT_HISTORY_DAYS, 365] as const
const PAGE_SIZE = 10
type Range = (typeof RANGES)[number]

export function historyDays(search: URLSearchParams): Range {
  return RANGES.find(range => String(range) === search.get('days')) ?? DEFAULT_HISTORY_DAYS
}

function StatusCell({ scan }: { scan: ScanOut }) {
  const { t } = useI18n()
  const label = t(`history.statuses.${scan.status}`)
  if (scan.status === 'completed' && scan.error_count) {
    return <details className={styles.issue}>
      <summary className={styles.warn}>{label} · {t('cards.errors', { count: scan.error_count })}</summary>
      {scan.error_sample.map((error, index) => <p key={index}><code>{error.path}</code> — {error.message}</p>)}
      <p>{t('directory.errorsHelp')}</p>
    </details>
  }
  if (scan.status === 'failed') {
    return <details className={styles.issue}>
      <summary className={styles.bad}>{label}</summary>
      <p>{failureReason(scan.message) ?? t('errors.codes.scan_failed')}</p>
    </details>
  }
  return <span className={scan.status === 'completed' ? '' : 'muted'}>{label}</span>
}

function RangePicker({ days, onChange }: { days: Range; onChange?: () => void }) {
  const { t } = useI18n()
  const [, setSearch] = useSearchParams()
  return <ToggleButtonGroup aria-label={t('history.range')} selectionMode="single" disallowEmptySelection
    selectedKeys={[String(days)]} className="segmented"
    onSelectionChange={keys => {
      const value = String([...keys][0])
      setSearch(previous => {
        const next = new URLSearchParams(previous)
        if (value === String(DEFAULT_HISTORY_DAYS)) next.delete('days')
        else next.set('days', value)
        return next
      }, { replace: true, preventScrollReset: true })
      onChange?.()
    }}>
    {RANGES.map(range => <ToggleButton key={range} id={String(range)}>
      {t('history.days', { count: range })}
    </ToggleButton>)}
  </ToggleButtonGroup>
}

function VolumeForecast({ forecast }: { forecast: CapacityForecastOut }) {
  const { t, locale } = useI18n()
  const now = useNow()
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' })
  const { observed_from: start, observed_until: end, growth_bytes_per_day: growth } = forecast
  const status = forecast.stale_at && Date.parse(forecast.stale_at) <= now ? 'stale' : forecast.status
  const levels = { warning: t('cards.level.warn'), critical: t('cards.level.critical'), full: t('history.forecast.full') }

  function prediction(target: ForecastTargetOut) {
    if (target.status === 'reached') return t('history.forecast.reached')
    if (status !== 'steady') return t('history.forecast.unavailable')
    if (target.status === 'too_far') return t('history.forecast.tooFar')
    const when = target.estimated_at
    if (!when || Date.parse(when) <= now) return t('history.forecast.awaiting')
    return <>
      <strong>{t('history.forecast.remaining', { duration: formatDuration((Date.parse(when) - now) / 1000) })}</strong>
      <time className="muted" dateTime={when}>{date.format(new Date(when))}</time>
    </>
  }

  return <section className={styles.forecast} aria-labelledby="volume-forecast">
    <div className={styles.head}>
      <div className={styles.forecastTitle}>
        <h3 id="volume-forecast">{t('history.forecast.title')}</h3>
        <InfoTip label={t('history.forecast.method')}>{t('history.forecast.help')}</InfoTip>
      </div>
      {growth !== null && <strong className="small">{t('history.forecast.growth', { value: formatDelta(growth) })}</strong>}
    </div>
    {start && end && <p className="small muted">{start === end
      ? t('history.forecast.last', { date: formatDateTime(end) })
      : t('history.forecast.observed', { period: date.formatRange(new Date(start), new Date(end)), count: forecast.daily_readings })}
    </p>}
    {(status === 'steady' || forecast.targets.some(target => target.status === 'reached')) && <dl>
      {forecast.targets.map(target => <div key={target.level}>
        <dt>{levels[target.level]} · {formatPercent(target.percent / 100)}</dt>
        <dd>{prediction(target)}</dd>
      </div>)}
    </dl>}
    <p className="small muted">{t(`history.forecast.status.${status}`)}</p>
  </section>
}

interface HistoryProps {
  summary: DirectorySummaryOut
  settings?: SettingsOut
  retained?: RetainedScanOut[]
  /** The scan chosen for the treemap; null when it shows the latest one. */
  shown: number | null
  onOpen: (scan: number | null, target?: { path: string }) => void
  onHistory: (directoryId: number, path: string) => void
}

export function History(props: HistoryProps) {
  const [search] = useSearchParams()
  const days = historyDays(search)
  const path = search.get('historyPath')
  if (path) return <FolderHistory key={path} summary={props.summary} path={path} days={days}
    range={<RangePicker days={days} />} shown={props.shown} onHistory={props.onHistory}
    onOpen={scan => props.onOpen(scan, { path })} />
  return <DirectoryHistory {...props} days={days} />
}

function DirectoryHistory({ summary, settings, retained, shown, onOpen, onHistory, days }: HistoryProps & { days: Range }) {
  const { t, locale } = useI18n()
  const directoryId = summary.directory.id
  const [showFavorites, setShowFavorites] = useState(false)
  const [showPins, setShowPins] = useState(false)
  const [editing, setEditing] = useState<ScanReferenceOut | null>(null)
  const maps = useMemo(() => new Map(retained?.map(scan => [scan.id, scan])), [retained])
  const pins = retained?.filter(scan => scan.pin_name) ?? []
  const unpinned = retained?.find(scan => !scan.pin_name)
  const [limit, setLimit] = useState(PAGE_SIZE)
  const [issuesOnly, setIssuesOnly] = useState(false)
  const [expanded, setExpanded] = useState<number | null>(null)
  const scans = useScans(directoryId, days)
  const capacity = useCapacityHistory(directoryId, days)
  const downloadLog = useDownloadLog()
  const items = scans.data?.items ?? []
  const completed = items.filter(scan => scan.status === 'completed' && scan.finished_at && scan.total_bytes !== null)
  // Choosing the latest scan with folders goes back to the default view, which follows new scans.
  const open = (id: number) => onOpen(id === summary.last_scan?.id ? null : id)
  const sizePoints: Point[] = completed.slice().reverse().map(scan => ({
    time: new Date(scan.finished_at as string).getTime(),
    value: scan.total_bytes as number,
    label: `${formatDateTime(scan.finished_at)}: ${formatBytes(scan.total_bytes)}`,
    id: scan.id,
    openable: retained ? maps.has(scan.id) : scan.has_detail,
  }))
  const volumePoints: Point[] = (capacity.data?.points ?? []).map(point => ({
    time: new Date(point.measured_at).getTime(),
    value: point.percent,
    label: `${formatDateTime(point.measured_at)}: ${formatPercent(point.percent / 100, undefined, 1)}`,
  }))
  const filtered = issuesOnly ? items.filter(scan => scan.error_count || scan.status === 'failed' || scan.status === 'interrupted') : items
  const recent = filtered.slice(0, limit)
  const sizeChange = sizePoints.length > 1 && completed.every(scan => comparable(scan, completed[0]))
    ? sizePoints[sizePoints.length - 1].value - sizePoints[0].value : null
  const usageChange = volumePoints.length > 1
    ? new Intl.NumberFormat(locale, { signDisplay: 'exceptZero', maximumFractionDigits: 1 })
      .format(volumePoints[volumePoints.length - 1].value - volumePoints[0].value)
    : null
  return <section className={`card ${styles.history}`} id="history" tabIndex={-1} aria-labelledby="history-title">
    <div className={styles.head}>
      <div className={styles.head}>
        <h2 id="history-title">{t('history.title')}</h2>
        <button type="button" className="button quiet small" aria-expanded={showFavorites}
          onClick={() => setShowFavorites(!showFavorites)}>
          <Icon name="star" size={16} />{t('folderHistory.favorites')}
          <Icon name={showFavorites ? 'up' : 'down'} size={14} />
        </button>
        {retained && <button type="button" className="button quiet small" aria-expanded={showPins}
          onClick={() => setShowPins(!showPins)}>
          <Icon name="pin" size={16} />{t('retention.pins')} ({pins.length})
          <Icon name={showPins ? 'up' : 'down'} size={14} />
        </button>}
      </div>
      <RangePicker days={days} onChange={() => { setLimit(PAGE_SIZE); setExpanded(null) }} />
    </div>
    {showFavorites && <Favorites days={days} onHistory={onHistory} />}
    {showPins && <section className={styles.pins} aria-labelledby="pinned-scans">
      <div className={styles.head}>
        <h3 id="pinned-scans">{t('retention.pins')}</h3>
        {unpinned && <button type="button" className="button secondary small" onClick={() => setEditing(unpinned)}>
          <Icon name="plus" size={16} />{t('retention.pin')}
        </button>}
      </div>
      <PinList items={pins} directories={[summary]} onEdit={setEditing} />
    </section>}
    {editing && retained && <PinDialog scan={editing} maps={retained} onClose={() => setEditing(null)} />}
    <div className={`${styles.body} ${items.length > 0 ? styles.split : ''}`}>
      <div className={styles.charts}>
        <figure>
          <figcaption>{t('history.size')}
            {sizeChange !== null && <span className={sizeChange > 0 ? 'delta-up' : sizeChange < 0 ? 'delta-down' : 'muted'}>
              {t('history.periodChange', { value: formatDelta(sizeChange) })}
            </span>}
          </figcaption>
          <ChartState query={scans} empty={sizePoints.length ? null : t('history.emptySize')}>
            <LineChart key={days} points={sizePoints} label={t('history.size')} format={value => formatBytes(value)}
              onOpen={point => { if (point.id !== undefined) open(point.id) }} current={shown} />
          </ChartState>
          {sizePoints.length > 1 && sizeChange === null && <p className="small muted">{t('treemap.caution')}</p>}
        </figure>
        <figure>
          <figcaption>{t('history.volume')}
            {usageChange !== null && <span className="muted">{t('history.points', { value: usageChange })}</span>}
          </figcaption>
          <ChartState query={capacity} empty={volumePoints.length ? null : t('history.emptyVolume')}>
            <LineChart key={days} points={volumePoints} label={t('history.volume')} min={0} max={100} color="var(--chart-volume)"
              format={value => formatPercent(value / 100)}
              thresholds={settings ? [
                { value: settings.warn_percent, color: 'var(--warn-fill)' },
                { value: settings.critical_percent, color: 'var(--danger-fill)' },
              ] : []} />
            {settings && <div className={`small ${styles.thresholds}`}>
              <span className={styles.warn}>{t('cards.level.warn')} {formatPercent(settings.warn_percent / 100)}</span>
              <span className={styles.bad}>{t('cards.level.critical')} {formatPercent(settings.critical_percent / 100)}</span>
            </div>}
          </ChartState>
        </figure>
        {capacity.data && !capacity.error && <VolumeForecast forecast={capacity.data.forecast} />}
      </div>
      {items.length > 0 && <div className={styles.tableWrap}>
        <div className={styles.head}>
          <h3 id="history-recent">{t('history.recent')}</h3>
          <label className={styles.filter}><input type="checkbox" checked={issuesOnly} onChange={event => {
            setIssuesOnly(event.target.checked)
            setLimit(PAGE_SIZE)
            setExpanded(null)
          }} />{t('history.issues')}</label>
        </div>
        <div className={styles.scroll} role="region" tabIndex={0} aria-labelledby="history-recent">
          {!recent.length ? <p className="muted" role="status">{t('history.noIssues')}</p> : <table>
            <thead><tr>
              <th scope="col">{t('history.columns.date')}</th>
              <th scope="col">{t('history.columns.status')}</th>
              <th scope="col">{t('history.columns.trigger')}</th>
              <th scope="col">{t('history.columns.engine')}</th>
              <th scope="col" className="number">{t('history.columns.duration')}</th>
              <th scope="col" className="number">{t('history.columns.size')}</th>
              <th scope="col" className={styles.logColumn}>{t('history.columns.log')}</th>
            </tr></thead>
            <tbody>
              {recent.map(scan => {
                const date = formatDateTime(scan.finished_at ?? scan.started_at ?? scan.queued_at)
                const current = scan.id === shown
                const map = maps.get(scan.id)
                const openable = retained ? Boolean(map) : scan.has_detail
                const pinLabel = map?.pin_name ? t('retention.editName', { name: map.pin_name }) : t('retention.pinDate', { date })
                return <tr key={scan.id} className={current ? styles.current : undefined} data-expanded={expanded === scan.id}>
                  <td className="nowrap">{scan.status === 'completed' && openable
                    ? <button type="button" className={styles.open} aria-current={current || undefined} onClick={() => open(scan.id)}>
                      {date} <span className="visually-hidden">({t('history.openHint')})</span>
                    </button>
                    : date}
                    {map && <>
                      <button type="button" className={styles.pin} aria-label={pinLabel} title={pinLabel}
                        onClick={() => setEditing(map)}>
                        <Icon name="pin" size={16} fill={map.pin_name ? 'currentColor' : 'none'} />
                      </button>
                      <span className={`muted ${styles.reasons}`}>
                        {map.pin_name && <strong>{map.pin_name} · </strong>}
                        {map.reasons.map(reason => t(`retention.reasons.${reason}`)).join(' · ') || t('retention.expiring')}
                      </span>
                    </>}
                    {scan.status === 'completed' && !openable && <span className={`small muted ${styles.summaryOnly}`}>{t('history.summaryOnly')}</span>}
                  </td>
                  <td><StatusCell scan={scan} /></td>
                  <td className={styles.extra}><span>{t('history.columns.trigger')}</span>{t(`history.triggers.${scan.trigger}`)}</td>
                  <td className={styles.extra}><span>{t('history.columns.engine')}</span>{t(`engines.${scan.engine}.name`)}</td>
                  <td className={`number ${styles.extra}`}><span>{t('history.columns.duration')}</span>{formatDuration(scan.duration_seconds)}</td>
                  <td className={`number ${styles.size}`}>{formatBytes(scan.total_bytes)}
                    <button type="button" className={styles.expand} aria-expanded={expanded === scan.id}
                      aria-label={t('history.details', { date })} onClick={() => setExpanded(expanded === scan.id ? null : scan.id)}>
                      <Icon name={expanded === scan.id ? 'up' : 'down'} size={16} />
                    </button>
                  </td>
                  <td className={`${styles.extra} ${styles.logColumn}`}><span>{t('history.columns.log')}</span>
                    {scan.has_log ? <button type="button" className={styles.log}
                    title={t('history.log')} aria-label={t('history.logOf', { date })}
                    disabled={downloadLog.isPending && downloadLog.variables === scan.id}
                    onClick={() => downloadLog.mutate(scan.id)}>
                    <Icon name="download" size={16} />
                  </button> : <small className="muted">{t('history.noLog')}</small>}</td>
                </tr>
              })}
            </tbody>
          </table>}
        </div>
        {filtered.length > limit && <button type="button" className={`button secondary small ${styles.more}`}
          onClick={() => setLimit(value => value + PAGE_SIZE)}>{t('history.more')}</button>}
        {downloadLog.error && <Notice error>{errorMessage(downloadLog.error)}</Notice>}
      </div>}
    </div>
    {completed.length > 0 && <p className="muted small">{t('history.help')}</p>}
  </section>
}
