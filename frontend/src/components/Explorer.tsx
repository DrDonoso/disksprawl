import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useLocation, useSearchParams } from 'react-router'
import { ToggleButton, ToggleButtonGroup } from 'react-aria-components'
import { ApiError, errorMessage } from '../api/client'
import { useDiff, useFavorites, useFileInspection, type useRetainedScans, useTree } from '../api/hooks'
import type { DirectorySummaryOut, ScanOut } from '../api/schema.gen'
import { useI18n } from '../i18n'
import { changeBlocks, comparable, OTHER, parentPath, sizeBlocks, weekEarlier, type Block } from '../lib/blocks'
import { formatBytes, formatDateTime, formatPercent } from '../lib/format'
import { useMediaQuery } from '../lib/hooks'
import { useAppearance } from '../lib/theme'
import { FileInspectionDialog } from './FileInspectionDialog'
import { FollowFolder } from './FolderHistory'
import { historyDays } from './History'
import { Icon } from './Icon'
import { BiggestChanges, ChangeBars, Delta, FolderList } from './FolderList'
import { Treemap } from './Treemap'
import { Notice } from './ui'
import styles from './Explorer.module.css'

type View = 'size' | 'changes'

/** A scan or stored folder chosen in the address, or null. */
export function scanParam(params: URLSearchParams, name: 'scan' | 'from' | 'folder'): number | null {
  const value = Number(params.get(name))
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function scanText(scan: Pick<ScanOut, 'finished_at' | 'total_bytes'>): string {
  return `${formatDateTime(scan.finished_at)} · ${formatBytes(scan.total_bytes)}`
}

/** A notice about the scan on screen, with the way back to the latest one. */
function LatestNotice({ children, onLatest }: { children: ReactNode; onLatest: () => void }) {
  const { t } = useI18n()
  return <div className={`notice ${styles.scanNotice}`} role="status">
    {children}
    <button type="button" className={`button secondary small ${styles.latest}`} onClick={onLatest}>{t('treemap.showLatest')}</button>
  </div>
}

/**
 * The folders of a directory in one of its scans (the latest, or the one in the address's `scan`):
 * treemap, breadcrumbs, the table of the level and the biggest changes since an earlier scan.
 */
export function Explorer({ summary, scans, ref, onHistory }: {
  summary: DirectorySummaryOut; scans: ReturnType<typeof useRetainedScans>; ref: RefObject<HTMLElement | null>
  onHistory: (path: string) => void
}) {
  const { t, language, locale } = useI18n()
  const compact = useMediaQuery('(max-width: 760px)')
  const { theme, palette } = useAppearance()
  const [compareMap, setCompareMap] = useState(true)
  const [list, setList] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [filter, setFilter] = useState('')
  const [active, highlight] = useState<string | null>(null)
  const [target, setTarget] = useState<string | null>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  const targetRef = useRef<HTMLTableRowElement>(null)
  const id = summary.directory.id
  const [params, setParams] = useSearchParams()
  const { hash, key: locationKey } = useLocation()
  const requestedPath = params.get('path') ?? ''
  const folderId = scanParam(params, 'folder')
  const chosen = scanParam(params, 'scan')
  const detailed = useMemo(() => scans.data?.items ?? [], [scans.data])
  const latest = detailed[0]
  const shown = chosen === null ? latest : detailed.find(scan => scan.id === chosen)
  // The scans it can be compared with: the earlier ones that keep their folders.
  const earlier = useMemo(() => shown ? detailed.slice(detailed.indexOf(shown) + 1) : [], [detailed, shown])
  // An explicit reference may have expired. Let the API report it, never substitute another.
  const from = scanParam(params, 'from')
  const canCompare = earlier.length > 0 || from !== null
  const week = useMemo(() => weekEarlier(shown, earlier), [shown, earlier])
  const dates = useMemo(() => {
    const short = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' })
    return new Map(detailed.map(scan => {
      const date = compact ? short.format(new Date(scan.finished_at)) : scanText(scan)
      const tiers = scan.reasons.filter(reason => reason === 'weekly' || reason === 'monthly')
      return [scan.id, [scan.pin_name, date, ...tiers.map(reason => t(`retention.reasons.${reason}`))].filter(Boolean).join(' · ')]
    }))
  }, [detailed, compact, locale, t])
  const view: View = params.get('view') === 'changes' && canCompare ? 'changes' : 'size'
  const changes = view === 'changes'
  const tree = useTree(id, requestedPath, chosen, view === 'size', folderId)
  const diff = useDiff(id, requestedPath, from, chosen, canCompare, folderId)

  function go(changes: { path?: string; view?: View; from?: number | null; scan?: number | null }) {
    setParams(previous => {
      const next = new URLSearchParams(previous)
      if (changes.path !== undefined) next.delete('folder')
      for (const [key, value] of Object.entries(changes)) {
        if (value === null || value === '' || (key === 'view' && value === 'size')) next.delete(key)
        else next.set(key, String(value))
      }
      return next
    }, { preventScrollReset: true })
  }

  // Never pair a pending request's old rows with the new path, dates or percentages.
  const level = tree.isPlaceholderData || changes ? undefined : tree.data
  const comparison = canCompare && !diff.isPlaceholderData && (changes || diff.data?.to_scan.id === level?.scan.id)
    ? diff.data : undefined
  const resolved = changes ? comparison : level
  const path = resolved?.path ?? requestedPath
  const current = changes ? diff : tree
  const canFollow = Boolean(resolved?.path && !current.error)
  const favorites = useFavorites(historyDays(params), Boolean(requestedPath || folderId) && !current.error)
  const favorite = favorites.data?.items.find(item => item.directory_id === id && item.path === path)
  const items = useMemo(() => {
    if (changes) return comparison ? changeBlocks(comparison, theme) : []
    return level ? sizeBlocks(level, theme, palette, comparison) : []
  }, [changes, level, comparison, theme, palette, language])
  const segments = path ? path.split('/') : []
  const code = current.error instanceof ApiError ? current.error.code : null
  // The chosen scan no longer exists or no longer keeps its folders (an old link, or pruned since):
  // whatever data is left on screen is the last it had.
  const folderGone = folderId !== null && code === 'path_not_found'
  const gone = code === 'scan_not_found' || code === 'scan_without_detail' || folderGone
  const missing = current.error instanceof ApiError && current.error.status === 404 && !gone
  const total = changes ? comparison?.after ?? null : level?.size ?? null
  const past = chosen !== null && chosen !== summary.last_scan?.id
  const onScreen = changes ? comparison?.to_scan : level?.scan
  const liveMap = !current.error && onScreen?.started_at && onScreen.finished_at && onScreen.has_detail
    && onScreen.id === summary.last_scan?.id && onScreen.finished_at === summary.last_scan.finished_at
    && Date.parse(onScreen.started_at) >= Date.parse(summary.directory.updated_at) && (!changes || comparison?.after !== null)
    ? { scan_id: onScreen.id, scan_finished_at: onScreen.finished_at } : null
  const { inspection, inspect, close: closeInspection } = useFileInspection(id)
  useEffect(closeInspection, [closeInspection, locationKey, liveMap?.scan_id, liveMap?.scan_finished_at])
  const inspectFolder = liveMap ? (path: string) => inspect({ ...liveMap, path }) : undefined
  const pastScan = past && !gone ? shown ?? (onScreen?.id === chosen ? onScreen : undefined) : undefined
  const showLatest = () => {
    go({ scan: null, from: null, ...(folderId !== null ? { path: gone ? '' : path } : {}) })
    // The notice with this button goes away: the keyboard stays in the treemap's section.
    ref.current?.focus({ preventScroll: true })
  }
  const side = !current.error && (items.length > 0 || Boolean(comparison) || current.isPlaceholderData)
  const folder = path || summary.directory.name
  const showBars = changes && !compareMap

  function clearLevel() {
    setFilter('')
    setExpanded(false)
    setTarget(null)
    highlight(null)
  }

  // A history point opens the map even when the user chose the folder from a filtered phone list.
  useEffect(() => {
    if (hash === '#contents' && requestedPath === params.get('historyPath')) {
      clearLevel()
      setList(false)
    }
  }, [hash, locationKey, params, requestedPath])

  function visit(next: string) {
    clearLevel()
    go({ path: next })
    ref.current?.focus({ preventScroll: true })
    controlsRef.current?.scrollIntoView?.({ block: 'nearest' })
  }

  function locate(key: string, absent = false) {
    setFilter('')
    setList(true)
    setTarget(key)
    const parent = key === OTHER ? path : parentPath(key)
    if (parent !== path || (absent && !changes)) go({ path: parent, view: absent ? 'changes' : view })
  }

  useEffect(() => {
    if (!target || !targetRef.current) return
    targetRef.current.focus({ preventScroll: true })
    targetRef.current.scrollIntoView?.({ block: 'center', inline: 'nearest' })
    highlight(target)
    setTarget(null)
  }, [target, items])

  const actions = {
    items, active, highlight,
    open: (block: Block) => block.navigable && block.path !== null ? visit(block.path) : locate(block.key),
    history: (block: Block) => { if (block.path !== null) onHistory(block.path) },
    inspect: inspectFolder,
  }

  const folderActions = canFollow && <>
    <FollowFolder directoryId={id} path={path} favorite={favorite?.id ?? null} iconOnly
      disabled={!favorites.data || Boolean(favorites.error)} />
    <button type="button" className={styles.folderAction} onClick={() => onHistory(path)}
      aria-label={t('folderHistory.viewPath', { path })} title={t('folderHistory.view')}>
      <Icon name="history" size={20} />{t('history.title')}
    </button>
  </>
  const breadcrumbs = <nav aria-label={t('treemap.breadcrumbs')} className={styles.breadcrumbs} data-folder={Boolean(path)}>
    <ol>
      <li>{segments.length
        ? <button type="button" className={styles.crumb} onClick={() => visit('')}>{summary.directory.name}</button>
        : <span aria-current="page">{summary.directory.name}</span>}</li>
      {segments.length > 3 && !expanded && <li><button type="button" className={styles.crumb}
        aria-label={t('treemap.fullPath')} onClick={() => setExpanded(true)}>…</button></li>}
      {segments.map((segment, index) => {
        if (!expanded && segments.length > 3 && index < segments.length - 2) return null
        const target = segments.slice(0, index + 1).join('/')
        return <li key={target}>
          <Icon name="chevron" size={14} />
          {index === segments.length - 1
            ? <><span aria-current="page">{segment}</span>{folderActions}</>
            : <button type="button" className={styles.crumb} onClick={() => visit(target)}>{segment}</button>}
        </li>
      })}
    </ol>
    <div className={styles.folderDetails}>
      {path && total !== null && <span className={`muted small ${styles.share}`}>
        {formatBytes(total)} {onScreen?.total_bytes ? t('treemap.ofRoot', {
          share: formatPercent(total / onScreen.total_bytes, undefined, 1), name: summary.directory.name,
        }) : null}
      </span>}
      {path && <button type="button" className={`button quiet small ${styles.up}`} onClick={() => visit(parentPath(path))}>
        <Icon name="up" size={16} />{t('treemap.up')}
      </button>}
      {comparison && side && <a className={styles.jump} href="#biggest-changes">{t('treemap.biggest')}</a>}
    </div>
    {inspectFolder && <button type="button" className={styles.folderAction} onClick={() => inspectFolder(path)}
      aria-label={t('inspection.openPath', { path: folder })} title={t('inspection.open')}>
      <Icon name="inspect" size={19} /><span>{t('inspection.open')}</span>
    </button>}
  </nav>

  return <section id="contents" ref={ref} tabIndex={-1} className={`card ${styles.explorer}`} aria-labelledby="explorer-title">
    <div className={styles.controls} ref={controlsRef}>
      <div className={styles.toolbar}>
        <h2 id="explorer-title">{t('treemap.title')}</h2>
        <ToggleButtonGroup aria-label={t('treemap.viewLabel')} selectionMode="single" disallowEmptySelection
          selectedKeys={[view]} className="segmented"
          onSelectionChange={keys => { setList(false); go({ view: keys.has('changes') ? 'changes' : 'size' }) }}>
          <ToggleButton id="size">{t('treemap.size')}</ToggleButton>
          <ToggleButton id="changes" isDisabled={!canCompare}>{t('treemap.changes')}</ToggleButton>
        </ToggleButtonGroup>
        {changes && <button className="button quiet small" type="button"
          onClick={() => { setCompareMap(!compareMap); setList(false) }}>
          <Icon name="trending" size={16} />{t(compareMap ? 'treemap.bars' : 'treemap.map')}
        </button>}
        {side && <button type="button" className={`button secondary small ${styles.listToggle}`}
          onClick={() => setList(!list)}>{t(!list ? 'treemap.list' : showBars ? 'treemap.bars' : 'treemap.map')}</button>}
      </div>
      <div className={styles.dates}>
        {detailed.length > 1 && !gone && <label className={styles.compare}>
          <span>{t('treemap.scan')}</span>
          <select className="input" value={chosen !== null && chosen !== latest?.id ? chosen : ''}
            onChange={event => go({ scan: Number(event.target.value) || null, from: null })}>
            {chosen !== null && !shown && <option value={chosen}>{pastScan ? scanText(pastScan) : t('shell.loading')}</option>}
            {detailed.map((scan, index) => <option key={scan.id} value={index ? scan.id : ''}>
              {index || compact ? dates.get(scan.id) : t('treemap.latestScan', { scan: dates.get(scan.id) ?? scanText(scan) })}
            </option>)}
          </select>
        </label>}
        {earlier.length > 0 && !gone && <label className={styles.compare}>
          <span>{t('treemap.compareWith')}</span>
          <select className="input" value={from ?? ''} onChange={event => {
            const value = event.target.value
            go({ from: value === 'week' && week ? week.id : Number(value) || null })
          }}>
            <option value="">{compact ? dates.get(earlier[0].id) : t('treemap.previousScan', { date: formatDateTime(earlier[0].finished_at) })}</option>
            {from !== null && !dates.has(from) && <option value={from}>
              {comparison ? scanText(comparison.from_scan) : t('shell.loading')}
            </option>}
            {compact && week && <option value="week">{t('treemap.weekEarlier')} · {dates.get(week.id)}</option>}
            {earlier.map(scan => <option key={scan.id} value={scan.id}>{dates.get(scan.id)}</option>)}
          </select>
        </label>}
        {week && <button type="button" className={`button quiet small ${styles.week}`} title={scanText(week)}
          onClick={() => go({ from: week.id })}>{t('treemap.weekEarlier')}</button>}
      </div>
    </div>
    {breadcrumbs}
    {canFollow && favorites.error && <Notice error>{errorMessage(favorites.error)} <button type="button"
      className="button secondary small" onClick={() => void favorites.refetch()}>{t('common.retry')}</button></Notice>}
    {scans.error && <Notice error>{errorMessage(scans.error)} <button type="button" className="button secondary small"
      onClick={() => void scans.refetch()}>{t('common.retry')}</button></Notice>}
    {!changes && canCompare && diff.error && <Notice error>{errorMessage(diff.error)} <button type="button"
      className="button secondary small" onClick={() => void diff.refetch()}>{t('common.retry')}</button></Notice>}
    {pastScan && <LatestNotice onLatest={showLatest}>
      <Icon name="history" size={18} />
      <span>{t('treemap.pastScan', { date: formatDateTime(pastScan.finished_at) })}</span>
    </LatestNotice>}
    {comparison && !gone && !comparable(comparison.from_scan, comparison.to_scan)
      && <Notice>{t('treemap.caution')}</Notice>}
    {changes && comparison && !gone && <div className={styles.balance}>
      <span className="muted small">{t('treemap.comparing', {
        from: formatDateTime(comparison.from_scan.finished_at), to: formatDateTime(comparison.to_scan.finished_at),
      })}</span>
      <strong>{t('treemap.net')} <Delta before={comparison.before} after={comparison.after} /></strong>
      {compareMap && <span className="muted small">{t('treemap.area')}</span>}
    </div>}
    <div className={`${styles.body} ${side ? styles.split : ''}`} data-list={list && side}>
      <div className={styles.visual}>
        {gone
          ? <LatestNotice onLatest={showLatest}><span>{folderGone ? t('treemap.missing') : errorMessage(current.error)}</span></LatestNotice>
          : missing
            ? <Notice>{t('treemap.missing')}</Notice>
            : current.error ? <Notice error>{errorMessage(current.error)}</Notice>
              : current.isPending || current.isPlaceholderData ? <p className="muted" role="status">{t('shell.loading')}</p>
                : showBars ? <ChangeBars {...actions} />
                  : <Treemap {...actions} changes={changes} label={t('treemap.label', { path: folder })} empty={t('treemap.empty')} />}
      </div>
      {side && <div className={styles.column}>
        <FolderList {...actions} caption={t('treemap.tableCaption', { path: folder })} total={total} past={past}
          changes={changes} comparing={Boolean(comparison)} search={filter} onSearch={setFilter} target={target} targetRef={targetRef} />
        {comparison && <BiggestChanges changes={comparison.biggest} locate={change => locate(change.path, change.after === null)} />}
      </div>}
    </div>
    {scans.isSuccess && !canCompare && !gone && <p className="muted small">
      {past ? t('errors.codes.no_previous_scan') : t('treemap.noComparison')}
    </p>}
    {inspection && inspection.target.scan_id === liveMap?.scan_id
      && inspection.target.scan_finished_at === liveMap.scan_finished_at && <FileInspectionDialog
        inspection={inspection} root={summary.directory.path}
        onRefresh={() => inspect(inspection.target)} onClose={closeInspection} />}
  </section>
}
