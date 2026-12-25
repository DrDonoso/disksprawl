import { useEffect, useId, useState } from 'react'
import { Switch } from 'react-aria-components'
import { ApiError, errorMessage, fieldMessage } from '../api/client'
import { useDirectories, usePins, useRetentionChange, useSettings, useVersion } from '../api/hooks'
import type { SettingsIn } from '../api/schema.gen'
import { useI18n } from '../i18n'
import { InfoTip } from './InfoTip'
import { PinList, RetentionWarning } from './ScanPins'
import { Notice } from './ui'
import styles from './DirectoryForm.module.css'
import layout from './GeneralSettings.module.css'

const RECENT = { key: 'keep_scans', min: 1, max: 1000 } as const
const WINDOWS = [
  { key: 'keep_weeks', unit: 'weeks', max: 520, initial: 13 },
  { key: 'keep_months', unit: 'months', max: 120, initial: 12 },
] as const
const FIELDS = [
  { key: 'capacity_interval_minutes', min: 1, max: 1440 },
  { key: 'min_entry_mib', min: 1, max: 1024 },
  { key: 'warn_percent', min: 1, max: 99 },
  { key: 'critical_percent', min: 2, max: 100 },
  { key: 'scan_log_days', min: 1, max: 3650 },
] as const

// A disabled window is distinct from an enabled field temporarily cleared for editing.
type Values = Omit<SettingsIn, 'keep_weeks' | 'keep_months'> & {
  keep_weeks: number | null; keep_months: number | null
}

/** Capacity sampling, history kept, the smallest folder stored, the thresholds and how long scan
 * logs are kept. */
export function GeneralSettings({ onDirty }: { onDirty?: (dirty: boolean) => void }) {
  const { t } = useI18n()
  const settings = useSettings()
  const pins = usePins()
  const directories = useDirectories()
  const version = useVersion()
  const [values, setValues] = useState<Values | null>(null)
  const [saved, setSaved] = useState(false)
  const save = useRetentionChange(() => setSaved(true))
  const id = useId()

  useEffect(() => {
    if (settings.data && values === null) {
      const { timezone: _timezone, ...rest } = settings.data
      setValues({ ...rest, keep_weeks: rest.keep_weeks || null, keep_months: rest.keep_months || null })
    }
  }, [settings.data, values])

  const dirty = Boolean(values && settings.data && [RECENT, ...WINDOWS, ...FIELDS].some(({ key }) =>
    (values[key] ?? 0) !== settings.data?.[key]))
  useEffect(() => { onDirty?.(dirty) }, [dirty, onDirty])

  if (settings.error) return <Notice error>{errorMessage(settings.error)}</Notice>
  if (!values) return <p className="muted">{t('shell.loading')}</p>
  const form = values
  const fields = save.error instanceof ApiError ? save.error.fields : {}

  function change(key: keyof Values, value: number | null) {
    setSaved(false)
    setValues({ ...form, [key]: value })
  }

  function numberField({ key, min, max }: typeof RECENT | (typeof FIELDS)[number]) {
    const label = t(`general.fields.${key}.label`)
    return <div className="field" key={key}>
      <span className="field-label">
        <label htmlFor={`${id}-${key}`}>{label}</label>
        <InfoTip label={t('form.moreAbout', { name: label })}>{t(`general.fields.${key}.tip`)}</InfoTip>
      </span>
      <input id={`${id}-${key}`} type="number" className={styles.number} min={min} max={max} step={1} required
        value={form[key]} aria-invalid={Boolean(fields[key])}
        onChange={event => change(key, Number(event.target.value))} />
      {fields[key] && <span className="field-error">{fieldMessage(fields[key])}</span>}
    </div>
  }

  return <form className={styles.form} onSubmit={event => {
    event.preventDefault()
    setSaved(false)
    save.mutate({ target: { ...form, keep_weeks: form.keep_weeks ?? 0, keep_months: form.keep_months ?? 0 } })
  }}>
    <div className={layout.retention}>
      <fieldset className={styles.section} disabled={save.isPending}>
        <legend>{t('retention.title')}</legend>
        {numberField(RECENT)}
        {WINDOWS.map(({ key, unit, max, initial }) => <div className={layout.window} key={key}>
          <Switch className={styles.switch} isSelected={form[key] !== null} isDisabled={save.isPending}
            onChange={enabled => change(key, enabled ? settings.data?.[key] || initial : null)}>
            <span className={styles.track} aria-hidden="true"><span className={styles.thumb} /></span>
            {t(`retention.${key}`)}
          </Switch>
          {form[key] !== null && <div className="field">
            <label htmlFor={`${id}-${key}`}>{t(`retention.${unit}`)}</label>
            <input id={`${id}-${key}`} type="number" required min={1} max={max} step={1}
              value={form[key] || ''} aria-invalid={Boolean(fields[key])}
              onChange={event => change(key, Number(event.target.value))} />
            {fields[key] && <span className="field-error">{fieldMessage(fields[key])}</span>}
          </div>}
        </div>)}
        <p className="muted small">{t('retention.explanation')} {t('general.timezone', { timezone: settings.data?.timezone ?? '' })}</p>
      </fieldset>
      <section className={`${styles.section} ${layout.pins}`} aria-labelledby={`${id}-pins`}>
        <h3 id={`${id}-pins`}>{t('retention.pins')}{pins.data && ` (${pins.data.items.length})`}</h3>
        <p className="muted small">{t('retention.pinnedHelp')}</p>
        {pins.error || directories.error ? <Notice error>{errorMessage(pins.error ?? directories.error)}</Notice>
          : pins.data && directories.data ? <PinList items={pins.data.items} directories={directories.data.items} />
            : <p role="status">{t('shell.loading')}</p>}
      </section>
    </div>
    <p className={layout.note}>{t('retention.storage')}</p>
    <fieldset className={`${styles.section} ${layout.storage}`} disabled={save.isPending}>
      <legend>{t('general.scans')}</legend>
      {FIELDS.map(numberField)}
    </fieldset>
    <RetentionWarning change={save} />
    {save.error && <Notice error>{errorMessage(save.error)}</Notice>}
    {saved && !dirty && <p role="status">{t('general.saved')}</p>}
    <div className={`${styles.actions} ${styles.footer}`}>
      {dirty && <span className="muted small">{t('settings.unsaved')}</span>}
      <button type="submit" className="button" disabled={save.isPending}>{save.isPending ? t('common.saving') : t('common.save')}</button>
    </div>
    {version.data && <p className="muted small">{t('general.version', { version: version.data.version })}</p>}
  </form>
}
