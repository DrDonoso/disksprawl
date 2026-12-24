import { Link, NavLink } from 'react-router'
import { errorMessage } from '../api/client'
import type { DirectorySummaryOut, SettingsOut } from '../api/schema.gen'
import { useI18n } from '../i18n'
import type { VolumeSummary } from '../lib/dashboard'
import { formatBytes, formatPercent, formatRelative } from '../lib/format'
import { useNow } from '../lib/hooks'
import { Icon } from './Icon'
import { Bar, levelOf } from './ui'
import styles from './Sidebar.module.css'

function Status({ summary, now }: { summary: DirectorySummaryOut; now: number }) {
  const { t } = useI18n()
  const { progress, last_scan: last, last_attempt: attempt } = summary
  if (progress?.status === 'queued') return <span className={styles.status}>{t('sidebar.queued')}</span>
  if (progress) {
    const label = progress.percent !== null
      ? t('sidebar.scanningPercent', { percent: formatPercent(progress.percent) })
      : t('sidebar.scanning')
    return <span className={styles.progress}>
      <span className={styles.status}>{label}</span>
      <Bar value={progress.percent} label={label} level="progress" size="thin" />
    </span>
  }
  if (attempt) {
    return <span className={`${styles.status} ${styles.failed}`}>
      <Icon name="warning" size={14} />{t(`sidebar.attempt.${attempt.status as 'failed' | 'cancelled' | 'interrupted'}`)}
    </span>
  }
  if (!last?.finished_at) return <span className={styles.status}>{t('sidebar.never')}</span>
  if (last.error_count) return <span className={`${styles.status} ${styles.failed}`}>
    <Icon name="warning" size={14} />{t('cards.errors', { count: last.error_count })}
  </span>
  return <span className={styles.status}>
    {t('sidebar.updated', { time: formatRelative(last.finished_at, now, { style: 'short' }) })}
  </span>
}

export function Sidebar({ data, volumes, settings, error, onAdd, onSelect }: {
  data?: DirectorySummaryOut[]
  volumes: VolumeSummary[]
  settings?: SettingsOut
  error: unknown
  onAdd: () => void
  onSelect: () => void
}) {
  const { t } = useI18n()
  const now = useNow()
  const warn = settings?.warn_percent ?? 80
  const critical = settings?.critical_percent ?? 90
  return <nav className={styles.nav} aria-label={t('sidebar.label')}>
    {data && data.length > 0 && <NavLink to="/" end onClick={onSelect}
      className={({ isActive }) => `${styles.item} ${styles.home} ${isActive ? styles.active : ''}`}>
      <Icon name="home" size={18} />{t('sidebar.home')}
    </NavLink>}
    <div className={styles.row}>
      <h2 className={styles.title}>{t('sidebar.title')}</h2>
      <button type="button" className="icon-button" title={t('sidebar.add')} aria-label={t('sidebar.add')} onClick={onAdd}>
        <Icon name="plus" size={19} />
      </button>
    </div>
    {error ? <p className={styles.empty} role="alert">{errorMessage(error)}</p> : null}
    {data && data.length === 0 && <div className={styles.empty}>
      <p>{t('sidebar.empty')}</p>
    </div>}
    <ul className={styles.list}>
      {data?.map(summary => {
        const { directory, last_scan: last } = summary
        return <li key={directory.id}>
          <NavLink to={`/directories/${directory.id}`} onClick={onSelect} className={({ isActive }) => `${styles.item} ${isActive ? styles.active : ''}`}>
            <span className={styles.row}>
              <span className={styles.name}>{directory.name}</span>
              <span className={styles.size}>{last ? formatBytes(last.total_bytes) : ''}</span>
            </span>
            <Status summary={summary} now={now} />
          </NavLink>
        </li>
      })}
    </ul>
    {volumes.length > 0 && <section className={styles.volumes} aria-labelledby="volumes-title">
      <h2 className={styles.title} id="volumes-title">{t('sidebar.volumes')}</h2>
      {volumes.map(({ id, members, capacity, sourceId }) => {
        const names = members.map(item => item.directory.name)
        const share = capacity.percent / 100
        const percent = formatPercent(share)
        const level = levelOf(capacity.percent, warn, critical)
        return <Link key={id} to={`/directories/${sourceId}`} className={styles.item} onClick={onSelect}>
          <span className="visually-hidden">{t('cards.volume')}: </span>
          <span className={styles.row}>
            <span className={styles.name} title={names.join(', ')}>{names.join(' · ')}</span>
            <span className={styles.size}>{percent}</span>
          </span>
          <Bar value={share} level={level} size="thin" label={t('sidebar.volume', { percent })} />
          <span className={styles.usage} data-level={level}>
            {t(`cards.level.${level}`)} · {t('cards.volumeFree', { free: formatBytes(capacity.free) })}
          </span>
        </Link>
      })}
    </section>}
  </nav>
}
