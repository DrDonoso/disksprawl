import type { DirectorySummaryOut, ScanOut, SettingsOut } from '../api/schema.gen'
import { useI18n } from '../i18n'
import { comparable } from '../lib/blocks'
import { formatBytes, formatDateTime, formatDelta, formatDuration, formatPercent, formatRelative } from '../lib/format'
import { presetOf, scheduleText } from '../lib/schedule'
import { InfoTip } from './InfoTip'
import { Bar, levelOf } from './ui'
import styles from './Cards.module.css'

/** These numbers describe the current directory even when the explorer shows an older scan. */
export function Cards({ summary, settings, now, previous }: {
  summary: DirectorySummaryOut; settings?: SettingsOut; now: number; previous?: ScanOut
}) {
  const { t, rich } = useI18n()
  const { capacity, last_scan: last, directory, next_run: next } = summary
  const warn = settings?.warn_percent ?? 80
  const critical = settings?.critical_percent ?? 90
  const level = capacity && levelOf(capacity.percent, warn, critical)
  const change = last?.total_bytes != null && previous?.total_bytes != null ? last.total_bytes - previous.total_bytes : null
  const changeColor = !change ? '' : change > 0 ? 'delta-up' : 'delta-down'
  const schedule = scheduleText(directory.cron)
  return <div className={`card ${styles.summary}`}>
    <div className={styles.grid}>
      <section className={styles.card} aria-labelledby="card-size">
        <h2 id="card-size" className={styles.title}>{last ? t(`form.measures.${last.options.measure}.name`) : t('cards.size')}</h2>
        <p className={styles.value}>{formatBytes(last?.total_bytes)}</p>
        {last && previous && change !== null && <p className={styles.detail}>
          {comparable(previous, last)
            ? <><strong className={changeColor}>{formatDelta(change)}</strong>{' '}
              <span className="muted">{t('cards.sincePrevious')}</span></>
            : <span className="muted">{t('cards.partial')}</span>}
        </p>}
      </section>
      <section className={styles.card} aria-labelledby="card-volume">
        <h2 id="card-volume" className={styles.title}>
          {t(capacity?.shared_with.length ? 'cards.sharedVolume' : 'cards.volume')}
          <InfoTip label={t('common.moreInfo')}>{rich('tips.volume', { code: chunks => <code>{chunks}</code> })}</InfoTip>
        </h2>
        {capacity && level ? <>
          <p className={styles.value}>{formatPercent(capacity.percent / 100)} <span className={styles.level} data-level={level}>
            {t(`cards.level.${level}`)}
          </span></p>
          <Bar value={capacity.percent / 100} level={level} size="thin"
            label={t('cards.volumeUsed', { percent: formatPercent(capacity.percent / 100) })} />
          <p className={styles.detail}>{t('cards.volumeFree', { free: formatBytes(capacity.free) })}</p>
        </> : <p className="muted">{t('cards.noVolume')}</p>}
      </section>
      <section className={`${styles.card} ${styles.next}`} aria-labelledby="card-next">
        <h2 id="card-next" className={styles.title}>{t('cards.nextScan')}</h2>
        {next && directory.enabled ? <>
          <p className={styles.value}>{formatRelative(next, now)}</p>
          <p className={styles.detail}>{formatDateTime(next, undefined, settings?.timezone)} {settings?.timezone}</p>
        </> : <p className={styles.value}>{directory.enabled ? t('cards.manual') : t('cards.paused')}</p>}
      </section>
    </div>
    <details className={styles.details}>
      <summary>{t('cards.details')}</summary>
      <div className={styles.grid}>
        {last && <p>
          <strong>{t('cards.lastScan')}</strong> · {formatDateTime(last.finished_at)} · {t('cards.took', { duration: formatDuration(last.duration_seconds) })}
          <br />{t(`engines.${last.engine}.name`)} · {t(`form.paces.${last.options.pace}.name`)}
          <br />{last.file_count === null ? t('cards.filesUnknown') : t('cards.files', { count: last.file_count })}
          {' · '}{t('cards.folders', { count: last.dir_count ?? 0 })}
        </p>}
        {capacity && <p>
          {t('cards.volumeUsage', { used: formatBytes(capacity.used), total: formatBytes(capacity.total) })}
          <br />{t('cards.measured', { time: formatRelative(capacity.measured_at, now) })}
          {capacity.shared_with.length > 0 && <><br />{t('cards.sharedWith', {
            names: capacity.shared_with.map(other => other.name).join(', '),
          })}</>}
        </p>}
        <p>
          {schedule} {presetOf(directory.cron) === 'custom' && <code>{directory.cron}</code>}
          <br />{t('cards.engine', { engine: t(`engines.${directory.engine}.name`), count: directory.threads })}
          {settings && <><br />{t('form.serverTime', { timezone: settings.timezone })}</>}
        </p>
      </div>
    </details>
  </div>
}
