import { intlLocale, t } from '../i18n'

/** Schedule presets offered by the form; anything else is a custom cron expression. */
export const PRESETS = {
  manual: null,
  hourly: '0 * * * *',
  every6h: '0 */6 * * *',
  daily: '0 3 * * *',
  weekly: '0 3 * * 1',
} as const

export type Preset = keyof typeof PRESETS | 'custom'

export function presetOf(cron: string | null): Preset {
  for (const [name, expression] of Object.entries(PRESETS)) {
    if (expression === cron) return name as Preset
  }
  return 'custom'
}

/** Only describe expressions we can translate exactly; the server still interprets cron. */
export function scheduleText(cron: string | null): string {
  const preset = presetOf(cron)
  if (preset !== 'custom' || !cron) return t(`schedule.presets.${preset}`)
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7])$/.exec(cron)
  if (!match) return t('schedule.presets.custom')
  const [, minutes, hours, day] = match
  const time = `${hours.padStart(2, '0')}:${minutes.padStart(2, '0')}`
  if (day === '*') return t('schedule.dailyAt', { time })
  const weekday = new Intl.DateTimeFormat(intlLocale(), { weekday: 'long', timeZone: 'UTC' })
    .format(Date.UTC(2023, 0, 1 + Number(day)))
  return t('schedule.weeklyAt', { weekday, time })
}

/** Five fields of numbers, `*`, ranges, lists and steps (the server validates the details). */
export function looksLikeCron(expression: string): boolean {
  const fields = expression.trim().split(/\s+/)
  return fields.length === 5 && fields.every(field => /^[\d*,/\-A-Za-z]+$/.test(field))
}
