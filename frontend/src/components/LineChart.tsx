import { useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { errorMessage } from '../api/client'
import { useI18n } from '../i18n'
import { formatDate } from '../lib/format'
import { useElementSize } from '../lib/hooks'
import { Notice } from './ui'
import styles from './History.module.css'

export interface Point {
  time: number
  value: number
  label: string
  /** In charts with `onOpen`: what the point stands for (a scan), and whether it can be opened. */
  id?: number
  openable?: boolean
  breakBefore?: boolean
  flagged?: boolean
}

export function ChartState({ query, empty, children }: {
  query: { isPending: boolean; error: Error | null; refetch: () => Promise<unknown> }
  empty: string | null
  children: ReactNode
}) {
  const { t } = useI18n()
  if (query.error) return <Notice error>
    {errorMessage(query.error)} <button type="button" className="button secondary small"
      onClick={() => void query.refetch()}>{t('common.retry')}</button>
  </Notice>
  if (query.isPending || empty) return <p className={`muted ${styles.placeholder}`} role="status">
    {query.isPending ? t('shell.loading') : empty}
  </p>
  return children
}

/** A standalone folder chart has room to be taller than the two directory charts. */
function chartHeight(width: number, standalone = false): number {
  if (standalone) return Math.round(Math.min(300, Math.max(170, width * 0.4)))
  return Math.round(Math.min(280, Math.max(170, width / 6)))
}

const PAD = { top: 10, right: 12, bottom: 24, left: 64 }

/**
 * The charts expose each sample by pointer or a keyboard/touch slider. Only scan points with
 * retained folders can open the explorer.
 */
export function LineChart({ points, label, format, min, max, thresholds = [], color = 'var(--chart-line)', onOpen, current = null, showReading }: {
  points: Point[]
  label: string
  format: (value: number) => string
  min?: number
  max?: number
  thresholds?: { value: number; color: string }[]
  color?: string
  onOpen?: (point: Point) => void
  current?: number | null
  showReading?: boolean
}) {
  const { t } = useI18n()
  const [ref, size] = useElementSize<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const [cursor, setCursor] = useState<number | null>(null)
  const width = Math.max(size.width, 200)
  const height = chartHeight(width, showReading)
  if (points.length === 0) return <div ref={ref} className={styles.chart}><p className="muted">{t('history.empty')}</p></div>
  const first = points[0]
  const last = points[points.length - 1]
  const segments: Point[][] = []
  let low = first.value
  let high = first.value
  let start = first.time
  let end = first.time
  for (const point of points) {
    low = Math.min(low, point.value)
    high = Math.max(high, point.value)
    start = Math.min(start, point.time)
    end = Math.max(end, point.time)
    if (!segments.length || point.breakBefore) segments.push([])
    segments[segments.length - 1].push(point)
  }
  low = min ?? low
  high = max ?? high
  if (high === low) {
    low = min ?? low * 0.95
    high = max ?? (high * 1.05 || 1)
  }
  const x = (time: number) => PAD.left + (end === start ? (width - PAD.left - PAD.right) / 2 : ((time - start) / (end - start)) * (width - PAD.left - PAD.right))
  const y = (value: number) => PAD.top + (1 - (value - low) / (high - low)) * (height - PAD.top - PAD.bottom)
  const ticks = [low, (low + high) / 2, high]
  const description = points.length === 1 ? `${label}: ${first.label}` : t('history.chartSummary', {
    label, first: format(first.value), firstDate: formatDate(new Date(first.time).toISOString()),
    last: format(last.value), lastDate: formatDate(new Date(last.time).toISOString()),
  })

  /** The point nearest to the pointer along the time axis: dense charts have no room to aim. */
  function nearest(event: MouseEvent<SVGSVGElement>): number {
    const pointer = event.clientX - event.currentTarget.getBoundingClientRect().left
    let best = 0
    for (let index = 1; index < points.length; index += 1) {
      if (Math.abs(x(points[index].time) - pointer) < Math.abs(x(points[best].time) - pointer)) best = index
    }
    return best
  }

  const index = Math.min(cursor ?? points.length - 1, points.length - 1)
  const selected = points[index]
  const active = hover !== null ? points[hover] : cursor === null ? undefined : selected
  const shown = current === null ? undefined : points.find(point => point.id === current)
  // The tooltip goes on the side of the guide with more room.
  const tip: CSSProperties | undefined = active && (x(active.time) > width / 2
    ? { right: size.width - x(active.time) + 10 }
    : { left: x(active.time) + 10 })
  return <div ref={ref} className={styles.chart}>
    <svg width={width} height={height} role="img" aria-label={description}
      className={active?.openable ? styles.openable : undefined}
      onPointerMove={event => setHover(nearest(event))}
      onPointerDown={event => { if (event.pointerType === 'touch') setCursor(nearest(event)) }}
      onPointerLeave={() => setHover(null)}
      onClick={onOpen ? event => {
        const target = nearest(event)
        const point = points[target]
        if (showReading) setCursor(target)
        if (point.openable) onOpen(point)
      } : undefined}>
      {ticks.map((tick, index) => <g key={index}>
        <line x1={PAD.left} x2={width - PAD.right} y1={y(tick)} y2={y(tick)} className={styles.grid} />
        <text x={PAD.left - 6} y={y(tick) + 4} textAnchor="end" className={styles.axis}>{format(tick)}</text>
      </g>)}
      {thresholds.filter(threshold => threshold.value > low && threshold.value < high).map(threshold =>
        <line key={threshold.value} x1={PAD.left} x2={width - PAD.right} y1={y(threshold.value)} y2={y(threshold.value)}
          stroke={threshold.color} strokeDasharray="4 4" />)}
      {segments.map((segment, index) => {
        const line = segment.map(point => `${x(point.time).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ')
        const area = `${x(segment[0].time)},${y(low)} ${line} ${x(segment[segment.length - 1].time)},${y(low)}`
        return <g key={index}>
          {segment.length > 1 && <>
            <polygon points={area} fill="var(--chart-area)" />
            <polyline points={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
          </>}
          {(points.length <= 120 || segment.length === 1) && segment.map((point, i) => {
            const ink = point.flagged ? 'var(--warn)' : color
            return <circle key={i} cx={x(point.time)} cy={y(point.value)} r={point.flagged ? 3.5 : 2.5}
              fill={onOpen && !point.openable ? 'var(--surface)' : ink} stroke={ink} strokeWidth={1.5}>
              {!onOpen && <title>{point.label}</title>}
            </circle>
          })}
        </g>
      })}
      {shown && <circle cx={x(shown.time)} cy={y(shown.value)} r={7} fill="none" stroke={color} strokeWidth={2} />}
      {active && <>
        <line x1={x(active.time)} x2={x(active.time)} y1={PAD.top} y2={height - PAD.bottom} className={styles.guide} />
        <circle cx={x(active.time)} cy={y(active.value)} r={5} fill={!onOpen || active.openable ? color : 'var(--surface)'}
          stroke={color} strokeWidth={2} />
      </>}
      <text x={PAD.left} y={height - 6} className={styles.axis}>{formatDate(new Date(start).toISOString())}</text>
      <text x={width - PAD.right} y={height - 6} textAnchor="end" className={styles.axis}>{formatDate(new Date(end).toISOString())}</text>
    </svg>
    {active && (!showReading || hover !== null) && <div className={styles.tip} style={tip} aria-hidden="true">
      <span>{active.label}</span>
      {onOpen && <span className="muted">{active.openable ? t('history.pointOpen') : t('history.pointGone')}</span>}
    </div>}
    <input className={styles.scrubber} type="range" min={0} max={points.length - 1} value={index}
      aria-label={t('history.inspect', { label })}
      aria-valuetext={onOpen && !selected.openable ? `${selected.label}. ${t('history.pointGone')}` : selected.label}
      onFocus={() => setCursor(index)} onBlur={() => { if (!showReading) setCursor(null) }}
      onChange={event => setCursor(event.target.valueAsNumber)}
      onKeyDown={event => {
        if (event.key === 'Enter' && selected.openable) onOpen?.(selected)
        if (event.key === 'Escape') setCursor(null)
      }} />
    {showReading && <div className={`${styles.reading} small`}>
      <span>{selected.label}</span>
      {selected.openable
        ? <button type="button" className="button secondary small" onClick={() => onOpen?.(selected)}>{t('folderHistory.openMap')}</button>
        : <span className="muted">{t('folderHistory.noMap')}</span>}
    </div>}
  </div>
}
