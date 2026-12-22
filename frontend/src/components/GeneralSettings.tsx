import { useEffect, useId, useState } from 'react'
import { ApiError, errorMessage, fieldMessage } from '../api/client'
import { useSaveSettings, useSettings, useVersion } from '../api/hooks'
import type { SettingsIn } from '../api/schema.gen'
import { useI18n } from '../i18n'
import { InfoTip } from './InfoTip'
import { Notice } from './ui'
import styles from './DirectoryForm.module.css'

const FIELDS = [
  { key: 'capacity_interval_minutes', min: 1, max: 1440 },
  { key: 'keep_scans', min: 1, max: 1000 },
  { key: 'min_entry_mib', min: 1, max: 1024 },
  { key: 'warn_percent', min: 1, max: 99 },
  { key: 'critical_percent', min: 2, max: 100 },
  { key: 'scan_log_days', min: 1, max: 3650 },
] as const

/** Capacity sampling, history kept, the smallest folder stored, the thresholds and how long scan
 * logs are kept. */
export function GeneralSettings({ onDirty }: { onDirty?: (dirty: boolean) => void }) {
  const { t } = useI18n()
  const settings = useSettings()
  const version = useVersion()
  const save = useSaveSettings()
  const [values, setValues] = useState<SettingsIn | null>(null)
  const [saved, setSaved] = useState(false)
  const id = useId()

  useEffect(() => {
    if (settings.data && values === null) {
      const { timezone: _timezone, ...rest } = settings.data
      setValues(rest)
    }
  }, [settings.data, values])

  const dirty = Boolean(values && settings.data && FIELDS.some(({ key }) => values[key] !== settings.data?.[key]))
  useEffect(() => { onDirty?.(dirty) }, [dirty, onDirty])

  if (settings.error) return <Notice error>{errorMessage(settings.error)}</Notice>
  if (!values) return <p className="muted">{t('shell.loading')}</p>
  const form = values
  const fields = save.error instanceof ApiError ? save.error.fields : {}

  return <form className={styles.form} onSubmit={event => {
    event.preventDefault()
    setSaved(false)
    save.mutate(form, { onSuccess: () => setSaved(true) })
  }}>
    <fieldset className={styles.section}>
      <legend>{t('general.scans')}</legend>
      {FIELDS.map(field => <div className="field" key={field.key}>
        <span className="field-label">
          <label htmlFor={`${id}-${field.key}`}>{t(`general.fields.${field.key}.label`)}</label>
          <InfoTip label={t('form.moreAbout', { name: t(`general.fields.${field.key}.label`) })}>
            {t(`general.fields.${field.key}.tip`)}
          </InfoTip>
        </span>
        <input id={`${id}-${field.key}`} type="number" className={styles.number} min={field.min} max={field.max} step={1}
          value={form[field.key]} aria-invalid={Boolean(fields[field.key])}
          onChange={event => {
            setSaved(false)
            setValues({ ...form, [field.key]: Number(event.target.value) })
          }} />
        {fields[field.key] && <span className="field-error">{fieldMessage(fields[field.key])}</span>}
      </div>)}
      <p className="muted small">{t('general.timezone', { timezone: settings.data?.timezone ?? '' })}</p>
    </fieldset>
    {save.error && <Notice error>{errorMessage(save.error)}</Notice>}
    {saved && !dirty && <p role="status">{t('general.saved')}</p>}
    <div className={`${styles.actions} ${styles.footer}`}>
      {dirty && <span className="muted small">{t('settings.unsaved')}</span>}
      <button type="submit" className="button" disabled={save.isPending}>{save.isPending ? t('common.saving') : t('common.save')}</button>
    </div>
    {version.data && <p className="muted small">{t('general.version', { version: version.data.version })}</p>}
  </form>
}
