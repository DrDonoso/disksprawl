import type { ProgressOut } from '../api/schema.gen'
import { hasMessage, t } from '../i18n'
import { formatOrdinal } from './format'

/** The reason of a failed scan, translated when it starts with a known code (`engine_failed: …`). */
export function failureReason(message: string | null): string | null {
  if (!message) return null
  const [code, ...rest] = message.split(':')
  const key = `errors.codes.${code}`
  if (!hasMessage(key)) return message
  const detail = rest.join(':').trim()
  return detail ? `${t(key)} (${detail})` : t(key)
}

export function progressPhase(progress: ProgressOut): string {
  if (progress.status === 'queued') return progress.position === null
    ? t('sidebar.queued') : t('progress.queued', { position: formatOrdinal(progress.position) })
  if (progress.phase === 'saving') return t('progress.saving')
  if (progress.phase === 'finishing') return t('progress.finishing')
  return t('progress.scanning')
}
