/**
 * The demo's in-memory server: directories, a year of scan history, volumes, settings and a scan
 * queue that simulates a few seconds of progress. It answers like the backend (src/disksprawl):
 * the same validation, error codes and read models, from the synthetic models of model.ts.
 */
import { Cron } from 'croner'
import type {
  BrowseOut, CapacityForecastOut, CapacityHistoryOut, CapacityOut, CronPreviewOut, DashboardOut, DiffChangeOut, DiffOut, DirectoryIn,
  DirectoryOut, DirectorySummaryOut, EngineOut, FavoriteIn, FavoriteOut, FavoriteSummaryOut, FileInspectionIn, FileInspectionOut, FolderChangeOut,
  FolderHistoryOut, FolderPointOut, ForecastTargetOut, GrowthEvaluationOut, GrowthRuleIn, GrowthRuleOut,
  PinIn, ProgressOut, RetainedScanOut, RetentionPreviewOut, ScanOut, ScanReferenceOut, SettingsIn, SettingsOut,
  TreeOut, WhatsNewOut, WhatsNewSeenIn,
} from '../api/schema.gen'
import { t } from '../i18n'
import { comparable, sameMeasurement, weekEarlier } from '../lib/blocks'
import { BYTE_UNITS, growthUnit, validAmount } from '../lib/growth'
import {
  DAY, OTHER_FOLDERS, VOLUMES, allFolders, backupsModel, directFiles, documentsModel, genericModel, leafSize, mediaModel, photosModel,
  snapshot, type Entry, type Model,
} from './model'
import { random } from './random'
import { scanLog } from './scanLog'

/** A what's new note's id (NoteId of the API). */
const NOTE_ID = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(-[a-z0-9]+)*$/

export class DemoError extends Error {
  constructor(public code: string, public status = 422, public fields?: Readonly<Record<string, string>>) {
    super(code)
  }
}

type Engine = DirectoryOut['engine']
type Status = ScanOut['status']
type General = Omit<SettingsOut, 'timezone'>

interface DemoDirectory {
  directory: DirectoryOut
  model: Model
}

interface DemoScan extends Omit<ScanOut, 'has_detail' | 'has_log'> {
  /** Simulated scans: when the queue started it, and how long it runs (ms). */
  run?: { start: number; length: number }
}

interface DemoFavorite {
  folder: FavoriteOut
  sizes: Map<number, number>
}

export const ROOT = '/data'
const MIB = 2 ** 20
const SCAN_SECONDS = 7
const KEEP_SCANS_DEFAULT = 30
const SCAN_LOG_DAYS_DEFAULT = 30
const MAX_THREADS: Readonly<Record<Engine, number>> = { native: 16, du: 1, ncdu: 16, gdu: 8 }
const SAMPLE_EVERY = 15 * 60_000
const BIGGEST_CHANGES = 10
const ENGINES: EngineOut[] = [
  { id: 'native', available: true, version: 'Python 3.14', max_threads: 16, progress: 'live' },
  { id: 'du', available: true, version: '9.7', max_threads: 1, progress: 'folders' },
  { id: 'ncdu', available: true, version: '2.9.1', max_threads: 16, progress: 'live' },
  { id: 'gdu', available: true, version: '5.39.0', max_threads: 8, progress: 'none' },
]

function iso(time: number): string {
  return new Date(time).toISOString()
}

function periods(date: Date) {
  // Subtract calendar dates, not elapsed hours: DST can change the length of a local week.
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY
  return { monday: day - (date.getDay() + 6) % 7, month: date.getFullYear() * 12 + date.getMonth() }
}

function cleanName(name: string, fields: Record<string, string>): string {
  const value = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : ''
  if (!value) fields.name = typeof name === 'string' && name.length ? 'name_required' : 'invalid'
  else if ([...name].length > 60) fields.name = 'invalid'
  return value
}

function timezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Etc/UTC'
  } catch {
    return 'Etc/UTC'
  }
}

/** Cron validation and next runs like the backend: five fields, standard days of the week, both
 * day fields must match. */
export function cronRuns(expression: string, count: number, after: number, zone = timezone()): number[] {
  const text = expression.trim().split(/\s+/).join(' ')
  if (!text || text.length > 120 || text.split(' ').length !== 5) throw new DemoError('invalid_cron', 422, { cron: 'invalid_cron' })
  try {
    const job = new Cron(text, { timezone: zone, paused: true, domAndDow: true })
    return job.nextRuns(count, new Date(after)).map(date => date.getTime())
  } catch {
    throw new DemoError('invalid_cron', 422, { cron: 'invalid_cron' })
  }
}

function options(directory: DirectoryOut): ScanOut['options'] {
  const { engine, threads, pace, low_priority, measure, one_filesystem, excludes } = directory
  return { engine, threads, pace, low_priority, measure, one_filesystem, excludes: [...excludes] }
}

export interface StoreOptions {
  now?: () => number
}

export class DemoStore {
  readonly clock: () => number
  readonly start: number
  readonly timezone = timezone()
  private directories: DemoDirectory[] = []
  private scans: DemoScan[] = []
  /** Only kept maps can be rebuilt, using the model and storage minimum when the scan ran. */
  private maps = new Map<number, { model: Model; minimum: number }>()
  private followed = new Map<number, DemoFavorite>()
  private nextFavoriteId = 1
  private nextScanId = 1
  private nextDirectoryId = 1
  private rules = new Map<number, GrowthRuleIn>()
  private nextRuleId = 1
  private changes = 0
  private whatsNewSeen: string[] | null = null
  private sweepDay: string
  private lastPreview?: { snapshot: string; confirmation: string }
  settings: General = {
    capacity_interval_minutes: 15, keep_scans: KEEP_SCANS_DEFAULT, min_entry_mib: 1, warn_percent: 80, critical_percent: 90,
    scan_log_days: SCAN_LOG_DAYS_DEFAULT, keep_weeks: 13, keep_months: 12,
  }

  constructor({ now = Date.now }: StoreOptions = {}) {
    this.clock = now
    this.start = now()
    this.sweepDay = new Date(this.start).toDateString()
    this.seed()
  }

  // The year of history

  private add(directory: Omit<DirectoryOut, 'id' | 'position' | 'created_at' | 'updated_at'>, model: Model, created: number): DemoDirectory {
    const id = this.nextDirectoryId++
    const entry: DemoDirectory = {
      directory: { ...directory, id, position: id, created_at: iso(created), updated_at: iso(created) },
      model,
    }
    this.directories.push(entry)
    return entry
  }

  private seed() {
    const now = this.start
    const year = now - 365 * DAY
    const base = {
      enabled: true, low_priority: true, measure: 'apparent' as const, one_filesystem: true,
      excludes: ['#snapshot', '.snapshot', '.zfs'],
    }
    const media = this.add({ ...base, name: 'Media', path: '/data/media', cron: '0 3 * * *', engine: 'gdu', threads: 4, pace: 'balanced' }, mediaModel(now), year)
    const photos = this.add({ ...base, name: 'Photos', path: '/data/photos', cron: '30 4 * * *', engine: 'native', threads: 2, pace: 'gentle' }, photosModel(now), year)
    const backups = this.add({ ...base, name: 'Backups', path: '/data/backups', cron: '0 5 * * 0', engine: 'ncdu', threads: 1, pace: 'balanced' }, backupsModel(now), year)
    const documents = this.add({ ...base, name: 'Documents', path: '/data/documents', cron: '0 */6 * * *', engine: 'du', threads: 1, pace: 'max', low_priority: false }, documentsModel(now), year)
    this.addFavorite(media.directory.id, 'Movies')
    this.addFavorite(media.directory.id, 'Series')
    this.addFavorite(photos.directory.id, String(new Date(now - 2 * DAY).getUTCFullYear()))
    this.addFavorite(documents.directory.id, 'Projects')
    this.rules.set(this.nextRuleId++, {
      directory_id: media.directory.id, path: 'Downloads', condition: 'growth', amount: 50, unit: 'GiB', period: 'previous', enabled: true,
    })
    this.rules.set(this.nextRuleId++, {
      directory_id: backups.directory.id, path: '', condition: 'size', amount: 4, unit: 'TiB', period: null, enabled: true,
    })
    const r = random(7100)
    for (const { directory, model } of [media, photos, backups, documents]) {
      // Every scheduled run so far, with its random start and duration. Those still running now
      // are left out, so what follows is relative to the scans that exist at any time of day.
      const runs = cronRuns(directory.cron ?? '0 3 * * *', 2000, year, this.timezone)
        .filter(time => time < now)
        .map(time => {
          const started = Math.round(time + r.between(4, 80) * 1000)
          return { time, started, finished: Math.round(started + model.seconds * r.between(0.85, 1.2) * 1000) }
        })
        .filter(run => run.finished < now)
      if (directory.id === media.directory.id) {
        // Something to compare right away: a film added between the last two scans.
        const latest = runs[runs.length - 1].time
        model.leaves.push({ path: 'Movies/Sunday Machine (2026)', born: latest - 9 * 3600_000, size: 31 * 2 ** 30, files: 2 })
      }
      runs.forEach(({ time, started, finished }, index) => {
        // Media moved from the native engine to gdu five months ago.
        const engine: Engine = directory.id === media.directory.id && time < now - 150 * DAY ? 'native' : directory.engine
        let status: Status = 'completed'
        let message: string | null = null
        const fromEnd = runs.length - 1 - index
        if (directory.id === documents.directory.id && fromEnd === 0) {
          status = 'failed'
          message = 'path_not_found'
        } else if (directory.id === media.directory.id && fromEnd === 61) status = 'interrupted'
        else if (directory.id === photos.directory.id && fromEnd === 23) status = 'cancelled'
        const scan = this.record(directory, model, {
          started, finished, status, message, engine,
          trigger: index % 17 === 5 ? 'manual' : 'scheduled',
          threads: engine === 'native' && directory.engine !== 'native' ? 2 : directory.threads,
        })
        if (status === 'completed' && model.unreadable.length && fromEnd % 3 === 0) {
          scan.error_count = model.unreadable.length
          scan.error_sample = model.unreadable.map(path => ({ path, message: 'read error' }))
        }
      })
      if (directory.id === documents.directory.id) {
        // Older than 500 attempts and not the last scan of a month.
        const reference = this.completed(directory.id).find(scan =>
          Date.parse(scan.finished_at) < now - 180 * DAY && new Date(scan.finished_at).getDate() === 15)
        if (reference) reference.pin_name = t('demo.referenceName')
      }
      this.prune(directory.id)
    }
  }

  private record(directory: DirectoryOut, model: Model, scan: {
    started: number; finished: number; status: Status; message: string | null; engine: Engine; trigger: ScanOut['trigger']; threads: number
  }): DemoScan {
    const done = scan.status === 'completed'
    const folders = done ? snapshot(model, scan.finished) : undefined
    const root = folders?.get('')
    const volume = done ? this.volumeAt(model.volume, scan.finished) : undefined
    const entry: DemoScan = {
      id: this.nextScanId++,
      directory_id: directory.id,
      status: scan.status,
      trigger: scan.trigger,
      engine: scan.engine,
      options: { ...options(directory), engine: scan.engine, threads: scan.threads },
      queued_at: iso(scan.started - 1000),
      started_at: iso(scan.started),
      finished_at: iso(scan.finished),
      duration_seconds: Math.round((scan.finished - scan.started) / 100) / 10,
      total_bytes: root?.size ?? null,
      file_count: root && scan.engine !== 'du' ? root.files : null,
      dir_count: root?.dirs ?? null,
      error_count: 0,
      error_sample: [], pin_name: null,
      message: scan.message,
      capacity_total: volume?.total ?? null,
      capacity_used: volume?.used ?? null,
      capacity_free: volume?.free ?? null,
    }
    this.scans.push(entry)
    if (folders) this.capture(entry, folders)
    return entry
  }

  // Volumes

  private volumeAt(volume: string, time: number): { total: number; used: number; free: number } {
    const spec = VOLUMES[volume] ?? VOLUMES.tank
    let used = spec.base + spec.growth * ((time - this.start) / DAY)
    if (spec.includeFolders) {
      for (const { model } of this.directories) {
        if (model.volume !== volume) continue
        for (const leaf of model.leaves) used += leafSize(leaf, time)
      }
    }
    used = Math.round(Math.min(used, spec.total * 0.995))
    return { total: spec.total, used, free: spec.total - used }
  }

  private measuredAt(): number {
    return Math.floor(this.clock() / SAMPLE_EVERY) * SAMPLE_EVERY
  }

  private capacity(entry: DemoDirectory): CapacityOut {
    const measured = this.measuredAt()
    const { total, used, free } = this.volumeAt(entry.model.volume, measured)
    return {
      total, used, free, percent: percentOf(used, free), measured_at: iso(measured),
      shared_with: this.directories
        .filter(other => other !== entry && other.model.volume === entry.model.volume)
        .map(other => ({ id: other.directory.id, name: other.directory.name })),
    }
  }

  /** Each demo volume has regular measurements. Use them, not the chart's selected period. */
  private capacityForecast(volume: string, end: number): CapacityForecastOut {
    const first = this.directories.filter(entry => entry.model.volume === volume)
      .reduce((start, entry) => Math.min(start, Date.parse(entry.directory.created_at)), end)
    const days = Math.min(30, Math.floor((end - first) / DAY))
    const start = end - days * DAY
    const readings = Array.from({ length: days + 1 }, (_, day) => this.volumeAt(volume, start + day * DAY))
    const { used, free } = readings[days]
    const net = readings[0].free - free
    const rate = days ? net / days : null
    const status = days < 7 || rate === null ? 'insufficient' : rate <= 0 ? 'not_growing'
      : readings.some((point, day) => Math.abs(readings[0].free - point.free - rate * day) > net * 0.25)
        ? 'variable' : 'steady'

    const target = (level: ForecastTargetOut['level'], percent: number): ForecastTargetOut => {
      const limit = { level, percent, estimated_at: null }
      if (!free || (percent < 100 && percentOf(used, free) >= percent)) return { ...limit, status: 'reached' }
      if (status !== 'steady' || !rate) return { ...limit, status: 'unavailable' }
      const crossing = end + ((used + free) * percent / 100 - used) / rate * DAY
      if (crossing <= this.clock()) return { ...limit, status: 'awaiting_reading' }
      if (!Number.isFinite(new Date(crossing).getTime())) return { ...limit, status: 'too_far' }
      return { level, percent, status: 'estimated', estimated_at: iso(crossing) }
    }
    return {
      observed_from: iso(start), observed_until: iso(end), daily_readings: readings.length,
      stale_at: iso(end + Math.max(60, this.settings.capacity_interval_minutes * 3) * 60_000),
      growth_bytes_per_day: rate, status,
      targets: [target('warning', this.settings.warn_percent), target('critical', this.settings.critical_percent), target('full', 100)],
    }
  }

  capacityHistory(id: number, days: number): CapacityHistoryOut {
    const entry = this.get(id)
    const end = this.measuredAt()
    const begin = Math.max(end - days * DAY, Date.parse(entry.directory.created_at))
    const step = Math.max(SAMPLE_EVERY, Math.ceil((end - begin) / 400 / SAMPLE_EVERY) * SAMPLE_EVERY)
    const point = (time: number) => {
      const { total, used, free } = this.volumeAt(entry.model.volume, time)
      return { measured_at: iso(time), total, used, free, percent: percentOf(used, free) }
    }
    const points = []
    for (let time = begin; time < end; time += step) points.push(point(time))
    if (begin <= end) points.push(point(end))
    return { points, forecast: this.capacityForecast(entry.model.volume, end) }
  }

  // The queue: simulated scans run one at a time, each a few seconds long.

  private tick() {
    const now = this.clock()
    const day = new Date(now).toDateString()
    if (day !== this.sweepDay) {
      this.sweepDay = day
      for (const { directory } of this.directories) this.prune(directory.id)
    }
    for (;;) {
      const running = this.scans.find(scan => scan.status === 'running')
      if (running?.run && now >= running.run.start + running.run.length) {
        this.complete(running, running.run.start + running.run.length)
        continue
      }
      if (running) return
      const queued = this.scans.filter(scan => scan.status === 'queued').sort((a, b) => a.id - b.id)[0]
      if (!queued) return
      const lastEnd = Math.max(0, ...this.scans.filter(scan => scan.run && scan.finished_at).map(scan => Date.parse(scan.finished_at as string)))
      const start = Math.max(Date.parse(queued.queued_at), lastEnd)
      if (start > now) return
      queued.status = 'running'
      queued.started_at = iso(start)
      queued.run = { start, length: SCAN_SECONDS * 1000 }
    }
  }

  private complete(scan: DemoScan, finished: number) {
    const entry = this.directories.find(item => item.directory.id === scan.directory_id)
    if (!entry) return
    this.change(entry.model, finished)
    const folders = snapshot(entry.model, finished)
    const root = folders.get('') as Entry
    const volume = this.volumeAt(entry.model.volume, finished)
    Object.assign(scan, {
      status: 'completed', finished_at: iso(finished), duration_seconds: SCAN_SECONDS,
      total_bytes: root.size, file_count: scan.engine === 'du' ? null : root.files, dir_count: root.dirs,
      capacity_total: volume.total, capacity_used: volume.used, capacity_free: volume.free,
      error_count: entry.model.unreadable.length,
      error_sample: entry.model.unreadable.map(path => ({ path, message: 'read error' })),
    })
    this.capture(scan, folders)
    this.prune(scan.directory_id)
  }

  /** A small change before each simulated scan ends: something new appears, or something goes. */
  private change(model: Model, time: number) {
    const r = random(9000 + this.changes++)
    const living = model.leaves.filter(leaf => leaf.path && leafSize(leaf, time - 1000) > 0)
    if (r.chance(0.35) && living.length > 4) {
      r.pick(living).died = time - 1000
      return
    }
    const parent = r.pick(living)?.path.split('/').slice(0, -1).join('/') ?? ''
    model.leaves.push({
      path: `${parent ? `${parent}/` : ''}New in the demo ${this.changes}`, born: time - 1000,
      size: Math.round(r.between(0.5, 30) * 2 ** 30), files: r.int(1, 200),
    })
  }

  enqueue(id: number, trigger: ScanOut['trigger'] = 'manual'): ProgressOut {
    this.tick()
    const entry = this.get(id)
    let scan = this.scans.find(item => item.directory_id === id && (item.status === 'queued' || item.status === 'running'))
    if (!scan) {
      const now = this.clock()
      scan = {
        id: this.nextScanId++, directory_id: id, status: 'queued', trigger, engine: entry.directory.engine,
        options: options(entry.directory), queued_at: iso(now), started_at: null, finished_at: null,
        duration_seconds: null, total_bytes: null, file_count: null, dir_count: null, error_count: 0,
        error_sample: [], pin_name: null, message: null, capacity_total: null, capacity_used: null, capacity_free: null,
      }
      this.scans.push(scan)
      this.tick()
    }
    return this.progress(scan)
  }

  cancel(scanId: number): ScanOut {
    this.tick()
    const scan = this.scans.find(item => item.id === scanId)
    if (!scan) throw new DemoError('scan_not_found', 404)
    if (scan.status !== 'queued' && scan.status !== 'running') throw new DemoError('scan_not_active', 409)
    const now = this.clock()
    scan.status = 'cancelled'
    scan.finished_at = iso(now)
    scan.duration_seconds = scan.started_at ? Math.round((now - Date.parse(scan.started_at)) / 100) / 10 : null
    delete scan.run
    this.tick()
    return this.out(scan)
  }

  private previous(scan: DemoScan): DemoScan | undefined {
    return this.completed(scan.directory_id).find(item => item.id !== scan.id)
  }

  progress(scan: DemoScan): ProgressOut {
    const queued = scan.status === 'queued'
    const base = {
      scan_id: scan.id, directory_id: scan.directory_id, queued_at: scan.queued_at, engine: scan.engine,
      pace: scan.options.pace, threads: scan.options.threads,
    }
    const previous = this.previous(scan)
    if (queued || !scan.run) {
      const position = this.scans.filter(item => item.status === 'queued').sort((a, b) => a.id - b.id).indexOf(scan) + 1
      return {
        ...base, status: queued ? 'queued' : 'running', phase: queued ? 'queued' : 'scanning', position: queued ? position : null,
        started_at: scan.started_at, elapsed_seconds: 0, counters: false, dirs: 0, files: null, bytes: 0, current: null,
        percent: null, remaining_seconds: null, previous_duration_seconds: previous?.duration_seconds ?? null,
      }
    }
    const elapsed = Math.max(0, this.clock() - scan.run.start)
    const scanning = scan.run.length * 0.85
    const share = Math.min(1, elapsed / scanning)
    const entry = this.directories.find(item => item.directory.id === scan.directory_id)
    const target = entry ? snapshot(entry.model, this.clock()) : new Map<string, Entry>()
    const root = target.get('') ?? { size: 0, files: 0, dirs: 0 }
    const paths = [...target.keys()].filter(Boolean)
    const counters = scan.engine !== 'gdu'
    // The scanned folder counts as read, as the engines count it.
    const dirs = counters ? Math.round((root.dirs + 1) * share) : 0
    const files = counters && scan.engine !== 'du' ? Math.round(root.files * share) : null
    const percent = counters && previous && elapsed < scanning ? estimate(dirs, files, previous) : null
    return {
      ...base, status: 'running', phase: elapsed < scanning ? 'scanning' : 'saving', position: null, started_at: scan.started_at,
      elapsed_seconds: Math.round(elapsed / 100) / 10, counters, dirs, files,
      bytes: counters ? Math.round(root.size * share) : 0,
      current: (scan.engine === 'native' || scan.engine === 'ncdu') && paths.length ? paths[Math.min(paths.length - 1, Math.floor(share * paths.length))] : null,
      percent: percent === null ? null : Math.round(percent * 10000) / 10000,
      remaining_seconds: percent !== null && percent >= 0.01 && elapsed >= 2000 ? Math.round((elapsed / 1000) * (1 - percent) / percent) : null,
      previous_duration_seconds: previous?.duration_seconds ?? null,
    }
  }

  queue(): ProgressOut[] {
    this.tick()
    return this.scans
      .filter(scan => scan.status === 'queued' || scan.status === 'running')
      .sort((a, b) => (a.status === b.status ? a.id - b.id : a.status === 'running' ? -1 : 1))
      .map(scan => this.progress(scan))
  }

  // Scans and their folders

  private completed(id: number) {
    return this.scans
      .filter((scan): scan is DemoScan & { finished_at: string } =>
        scan.directory_id === id && scan.status === 'completed' && scan.finished_at !== null)
      .sort((a, b) => Date.parse(b.finished_at) - Date.parse(a.finished_at) || b.id - a.id)
  }

  private detailed(id: number): DemoScan[] {
    return this.completed(id).filter(scan => this.maps.has(scan.id))
  }

  private selections(directory_id: number, settings: General, now: number, unpin?: number): RetainedScanOut[] {
    const today = periods(new Date(now))
    let newer: ReturnType<typeof periods> | undefined
    const items: RetainedScanOut[] = []
    for (const [index, scan] of this.completed(directory_id).entries()) {
      const { id, finished_at, total_bytes } = scan
      const day = periods(new Date(finished_at))
      const previous = newer
      newer = day
      if (!this.maps.has(id)) continue
      const reasons: RetainedScanOut['reasons'] = []
      const weeks = (today.monday - day.monday) / 7
      const months = today.month - day.month
      if (index < settings.keep_scans) reasons.push('recent')
      if (weeks > 0 && weeks <= settings.keep_weeks && day.monday !== previous?.monday) reasons.push('weekly')
      if (months > 0 && months <= settings.keep_months && day.month !== previous?.month) reasons.push('monthly')
      const pin_name = id === unpin ? null : scan.pin_name
      if (pin_name !== null) reasons.push('pinned')
      items.push({ id, directory_id, finished_at, total_bytes, pin_name, reasons })
    }
    return items
  }

  private prune(id: number) {
    for (const scan of this.selections(id, this.settings, this.clock())) {
      if (!scan.reasons.length) this.maps.delete(scan.id)
    }
  }

  retained(id: number): RetainedScanOut[] {
    this.tick()
    this.get(id)
    return this.selections(id, this.settings, this.clock())
  }

  pins(): ScanReferenceOut[] {
    this.tick()
    return this.scans.flatMap(({ id, directory_id, finished_at, total_bytes, pin_name }) =>
      pin_name && finished_at && this.maps.has(id) ? [{ id, directory_id, finished_at, total_bytes, pin_name }] : [])
      .sort((a, b) => Date.parse(b.finished_at) - Date.parse(a.finished_at) || b.id - a.id)
  }

  private pinTarget(id: number) {
    this.tick()
    const scan = this.scans.find(scan => scan.id === id)
    if (!scan) throw new DemoError('scan_not_found', 404)
    if (scan.status !== 'completed') throw new DemoError('scan_not_completed', 409)
    if (!this.maps.has(id)) throw new DemoError('scan_without_detail', 409)
    return scan
  }

  pin(id: number, body: PinIn): ScanOut {
    const fields: Record<string, string> = {}
    const name = cleanName(body.name, fields)
    if (fields.name || Object.keys(body).some(key => key !== 'name')) throw new DemoError('invalid_request', 422, fields)
    const scan = this.pinTarget(id)
    scan.pin_name = name
    return this.out(scan)
  }

  private impact(settings: General, unpin?: DemoScan) {
    if (unpin && !unpin.pin_name) throw new DemoError('scan_not_pinned', 409)
    const now = this.clock()
    const policy = (s: General) => [s.keep_scans, s.keep_weeks, s.keep_months]
    const before = policy(this.settings)
    const after = policy(settings)
    const expired: number[] = []
    if (unpin || before.some((value, index) => value !== after[index])) {
      for (const { directory } of this.directories) {
        if (unpin && directory.id !== unpin.directory_id) continue
        for (const scan of this.selections(directory.id, settings, now, unpin?.id)) {
          if (!scan.reasons.length && (!unpin || scan.id === unpin.id)) expired.push(scan.id)
        }
      }
    }
    const preview: RetentionPreviewOut = { count: expired.length, confirmation: null }
    if (expired.length) {
      const snapshot = JSON.stringify([before, after, unpin?.pin_name, expired.sort((a, b) => a - b)])
      if (snapshot !== this.lastPreview?.snapshot) this.lastPreview = { snapshot, confirmation: crypto.randomUUID() }
      preview.confirmation = this.lastPreview.confirmation
    }
    return { expired, preview }
  }

  private confirm(settings: General, confirmation: string | null, unpin?: DemoScan) {
    const { expired, preview } = this.impact(settings, unpin)
    if (preview.confirmation !== confirmation) throw new DemoError('retention_confirmation_required', 409)
    for (const id of expired) this.maps.delete(id)
  }

  previewUnpin(id: number): RetentionPreviewOut {
    return this.impact(this.settings, this.pinTarget(id)).preview
  }

  unpin(id: number, confirmation: string | null = null) {
    const scan = this.pinTarget(id)
    this.confirm(this.settings, confirmation, scan)
    scan.pin_name = null
  }

  private capture(scan: DemoScan, folders: Map<string, Entry>) {
    const minimum = this.settings.min_entry_mib * MIB
    this.maps.set(scan.id, { model: this.get(scan.directory_id).model, minimum })
    for (const { folder, sizes } of this.followed.values()) {
      if (folder.directory_id !== scan.directory_id) continue
      const entry = folders.get(folder.path)
      if (entry && entry.size >= minimum) sizes.set(scan.id, entry.size)
    }
  }

  out(scan: DemoScan): ScanOut {
    const { run: _run, ...rest } = scan
    const detail = this.maps.has(scan.id)
    return { ...rest, has_detail: detail, has_log: this.hasLog(scan) }
  }

  /** Every scan that started has a log, until `scan_log_days` days after it ended. */
  private hasLog(scan: DemoScan): boolean {
    if (scan.started_at === null) return false
    return scan.finished_at === null || Date.parse(scan.finished_at) >= this.clock() - this.settings.scan_log_days * DAY
  }

  /** A scan's log file, as the server writes it: the name it downloads as, and its text. */
  scanLog(id: number): { name: string; text: string } {
    this.tick()
    const scan = this.scans.find(item => item.id === id)
    if (!scan) throw new DemoError('scan_not_found', 404)
    if (!this.hasLog(scan)) throw new DemoError('scan_log_not_found', 404)
    const { directory, model } = this.get(scan.directory_id)
    const started = Date.parse(scan.started_at as string)
    const finished = scan.finished_at === null ? null : Date.parse(scan.finished_at)
    const completed = this.completed(scan.directory_id)
    const ended = (item: DemoScan) => Date.parse(item.finished_at as string)
    const keep = this.settings.keep_scans
    const displaced = scan.status === 'completed' ? completed[completed.findIndex(item => item.id === scan.id) + keep] : undefined
    return scanLog({
      scan: this.out(scan), directory, engine: ENGINES.find(engine => engine.id === scan.engine),
      minMib: this.settings.min_entry_mib, zone: this.timezone,
      stored: scan.status === 'completed' ? this.folders(scan.directory_id, scan).size : null,
      folders: finished === null ? undefined : snapshot(model, finished),
      previous: completed.find(item => ended(item) <= started) ?? null,
      pruned: displaced && !this.maps.has(displaced.id) ? { scans: 1, keep } : undefined,
    })
  }

  scan(id: number): ScanOut {
    this.tick()
    const scan = this.scans.find(item => item.id === id)
    if (!scan) throw new DemoError('scan_not_found', 404)
    return this.out(scan)
  }

  scanList(id: number, days: number | null, limit: number): ScanOut[] {
    this.tick()
    this.get(id)
    const since = days === null ? -Infinity : this.clock() - days * DAY
    return this.scans
      .filter(scan => scan.directory_id === id && (scan.finished_at === null || Date.parse(scan.finished_at) >= since))
      .sort((a, b) => Date.parse(b.queued_at) - Date.parse(a.queued_at) || b.id - a.id)
      .slice(0, limit)
      .map(scan => this.out(scan))
  }

  private detailedScan(id: number, scanId: number | null): DemoScan {
    const detailed = this.detailed(id)
    if (scanId === null) {
      if (!detailed.length) throw new DemoError('no_scan_yet', 404)
      return detailed[0]
    }
    const scan = this.scans.find(item => item.id === scanId)
    if (!scan || scan.directory_id !== id) throw new DemoError('scan_not_found', 404)
    if (!detailed.includes(scan)) throw new DemoError('scan_without_detail', 404)
    return scan
  }

  /** The stored folders of a scan: the root and every folder of at least the minimum size. */
  private folders(id: number, scan: DemoScan): Map<string, Entry> {
    const map = this.maps.get(scan.id)
    const all = snapshot(map?.model ?? this.get(id).model, Date.parse(scan.finished_at as string))
    const minimum = map?.minimum ?? this.settings.min_entry_mib * MIB
    return new Map([...all].filter(([path, entry]) => path === '' || entry.size >= minimum))
  }

  private folderPath(id: number, rawPath: string, folder: number | null): string {
    if (folder === null) return cleanPath(rawPath)
    if (rawPath) throw new DemoError('invalid_request')
    const path = [...allFolders(this.get(id).model)][folder - 1]
    if (!path) throw new DemoError('path_not_found', 404)
    return path
  }

  tree(id: number, scanId: number | null, rawPath: string, folder: number | null = null): TreeOut {
    this.tick()
    this.get(id)
    const scan = this.detailedScan(id, scanId)
    const path = this.folderPath(id, rawPath, folder)
    const folders = this.folders(id, scan)
    const own = folders.get(path)
    if (!own) throw new DemoError('path_not_found', 404)
    const children = childrenOf(folders, path)
      .map(child => ({ ...child, has_children: childrenOf(folders, child.path).length > 0 }))
      .sort((a, b) => b.size - a.size || a.name.localeCompare(b.name))
    return {
      scan: this.out(scan), path, size: own.size, files: scan.engine === 'du' ? null : own.files, dirs: own.dirs,
      other_size: Math.max(own.size - children.reduce((sum, child) => sum + child.size, 0), 0),
      children: children.map(child => ({ ...child, files: scan.engine === 'du' ? null : child.files })),
    }
  }

  inspectFiles(id: number, body: FileInspectionIn): FileInspectionOut {
    this.tick()
    const { scan_id, scan_finished_at, path } = body
    if (!Number.isSafeInteger(scan_id) || scan_id < 1 || !relativeFolder(path)
      || typeof scan_finished_at !== 'string' || !Number.isFinite(Date.parse(scan_finished_at))
      || Object.keys(body).some(key => !['path', 'scan_id', 'scan_finished_at'].includes(key))) throw new DemoError('invalid_request')
    const { directory, model } = this.get(id)
    const latest = this.completed(id)[0]
    if (!latest?.started_at || latest.id !== scan_id || latest.finished_at !== scan_finished_at
      || !this.maps.has(scan_id) || latest.started_at < directory.updated_at) {
      throw new DemoError('inspection_stale', 409)
    }
    if (!this.folders(id, latest).has(path)) throw new DemoError('path_not_found', 404)
    const now = this.clock()
    const patterns = directory.excludes.map(pattern => new RegExp(
      `^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*').replaceAll('?', '.')}$`, 'su',
    ))
    const excluded = (name: string) => patterns.some(pattern => pattern.test(name))
    if ((path && path.split('/').some(excluded)) || !snapshot(model, now).has(path)) {
      throw new DemoError('inspection_unavailable', 404)
    }
    if (model.unreadable.includes(path)) throw new DemoError('inspection_denied', 403)
    const mounted_path = path ? `${directory.path}/${path}` : directory.path
    return {
      mounted_path, inspected_at: iso(now), measure: directory.measure,
      files: directFiles(model, path, now, directory, excluded),
      error_count: mounted_path === '/data/backups/server/configs' ? 1 : 0,
    }
  }

  diff(id: number, fromId: number | null, toId: number | null, rawPath: string, folder: number | null = null): DiffOut {
    this.tick()
    this.get(id)
    const after = this.detailedScan(id, toId)
    let before: DemoScan
    if (fromId !== null) before = this.detailedScan(id, fromId)
    else {
      const maps = this.detailed(id)
      const earlier = maps[maps.indexOf(after) + 1]
      if (!earlier) throw new DemoError('no_previous_scan', 404)
      before = earlier
    }
    const path = this.folderPath(id, rawPath, folder)
    const old = this.folders(id, before)
    const now = this.folders(id, after)
    if (!old.has(path) && !now.has(path)) throw new DemoError('path_not_found', 404)
    const names = new Set([...childrenOf(old, path), ...childrenOf(now, path)].map(child => child.name))
    const children = [...names].map(name => {
      const child = path ? `${path}/${name}` : name
      return {
        name, path: child, before: old.get(child)?.size ?? null, after: now.get(child)?.size ?? null,
        has_children: childrenOf(old, child).length > 0 || childrenOf(now, child).length > 0,
      }
    }).sort((a, b) => Math.max(b.before ?? 0, b.after ?? 0) - Math.max(a.before ?? 0, a.after ?? 0) || a.name.localeCompare(b.name))
    const beforeTotal = old.get(path)?.size ?? null
    const afterTotal = now.get(path)?.size ?? null
    return {
      from_scan: this.out(before), to_scan: this.out(after), path, before: beforeTotal, after: afterTotal,
      other_before: Math.max((beforeTotal ?? 0) - children.reduce((sum, child) => sum + (child.before ?? 0), 0), 0),
      other_after: Math.max((afterTotal ?? 0) - children.reduce((sum, child) => sum + (child.after ?? 0), 0), 0),
      children, biggest: biggestChanges(old, now, path),
    }
  }

  // Folder history: never recreate a lost map to backfill a new favorite.

  private addFavorite(directory_id: number, path: string, sizes = new Map<number, number>()): FavoriteOut {
    const folder = { id: this.nextFavoriteId++, directory_id, path }
    this.followed.set(folder.id, { folder, sizes })
    return folder
  }

  private favorite(id: number, path: string) {
    return [...this.followed.values()].find(({ folder }) => folder.directory_id === id && folder.path === path)
  }

  follow(body: FavoriteIn): FavoriteOut {
    this.tick()
    const { directory_id: id, path } = body
    if (!Number.isSafeInteger(id) || id < 1 || !path || !relativeFolder(path)
      || Object.keys(body).some(key => !['directory_id', 'path'].includes(key))) throw new DemoError('invalid_request')
    this.get(id)
    const existing = this.favorite(id, path)
    if (existing) return existing.folder
    const sizes = new Map<number, number>()
    for (const scan of this.detailed(id)) {
      const entry = this.folders(id, scan).get(path)
      if (entry) sizes.set(scan.id, entry.size)
    }
    if (!sizes.size) throw new DemoError('folder_not_stored', 422, { path: 'folder_not_stored' })
    return this.addFavorite(id, path, sizes)
  }

  unfollow(id: number) {
    if (!this.followed.delete(id)) throw new DemoError('favorite_not_found', 404)
  }

  private folderPoints(id: number, path: string, since: number, saved?: Map<number, number>): FolderPointOut[] {
    const { directory } = this.get(id)
    const kept = new Set(this.detailed(id))
    const scans = this.scans.filter(scan => scan.directory_id === id && scan.finished_at && Date.parse(scan.finished_at) >= since)
      .sort((a, b) => Date.parse(b.finished_at ?? '') - Date.parse(a.finished_at ?? '') || b.id - a.id)
    let reference: DemoScan | undefined
    let incompatible = false
    const points: FolderPointOut[] = []
    for (const scan of scans) {
      if (!scan.finished_at) continue
      const detailed = kept.has(scan)
      const size = (saved ? saved.get(scan.id) : detailed ? this.folders(id, scan).get(path)?.size : null) ?? null
      let status: FolderPointOut['status'] = 'ok'
      if (scan.status !== 'completed' || !scan.started_at || scan.total_bytes === null) status = 'incomplete'
      else {
        reference ??= scan
        incompatible ||= scan.started_at < directory.updated_at || !sameMeasurement(scan.options, reference.options)
        if (scan.error_count) status = 'incomplete'
        else if (size === null) status = detailed ? 'missing_folder' : 'missing_detail'
        else if (incompatible) status = 'incompatible'
      }
      points.push({ scan_id: scan.id, finished_at: scan.finished_at, size, openable: detailed && size !== null, status })
    }
    return points.reverse()
  }

  folderHistory(id: number, path: string, days: number): FolderHistoryOut {
    this.tick()
    if (!path || !relativeFolder(path)) throw new DemoError('invalid_request')
    const favorite = this.favorite(id, path)
    const points = this.folderPoints(id, path, this.clock() - days * DAY, favorite?.sizes)
    return { path, favorite_id: favorite?.folder.id ?? null, points, change: folderChange(points) }
  }

  favorites(days: number): FavoriteSummaryOut[] {
    this.tick()
    const since = this.clock() - days * DAY
    return [...this.followed.values()].map(({ folder, sizes }) => {
      const all = this.folderPoints(folder.directory_id, folder.path, -Infinity, sizes)
      const points = all.filter(point => Date.parse(point.finished_at) >= since)
      return {
        ...folder, directory_name: this.get(folder.directory_id).directory.name,
        latest: all.findLast(point => point.size !== null) ?? null, change: folderChange(points), sparkline: sparkline(points),
      }
    })
  }

  // Folder rules: read the synthetic scan snapshots only. There is no push service in the demo.

  growthRules(): GrowthRuleOut[] {
    return [...this.rules].map(([id, rule]) => ({ id, rule: { ...rule }, evaluation: this.previewGrowth(rule) }))
  }

  previewGrowth(rule: GrowthRuleIn): GrowthEvaluationOut {
    const id = rule.directory_id
    if (!Number.isSafeInteger(id) || id < 1 || typeof rule.enabled !== 'boolean'
      || !relativeFolder(rule.path)
      || !growthUnit(rule.unit) || !validAmount(rule.amount, rule.unit)
      || !(rule.condition === 'size' && rule.period === null && rule.unit !== '%'
        || rule.condition === 'growth' && (rule.period === 'previous' || rule.period === 'week'))
      || Object.keys(rule).some(key => !['directory_id', 'path', 'condition', 'amount', 'unit', 'period', 'enabled'].includes(key))) {
      throw new DemoError('invalid_request')
    }
    const { directory, last_scan: latest, last_attempt: failed } = this.summary(id)
    const current = failed ?? latest
    const result: GrowthEvaluationOut = {
      status: current ? 'incomplete' : 'no_scan', scan_id: current?.id ?? null, finished_at: current?.finished_at ?? null,
      from_scan_id: null, from_finished_at: null, folder_id: null, before: null, after: null,
    }
    if (!current || failed || current.error_count) return result
    const earlier = this.completed(id).slice(1)
    const baseline = rule.period === 'week' ? weekEarlier<DemoScan>(current, earlier) : rule.period ? earlier[0] : undefined
    if (baseline) {
      result.from_scan_id = baseline.id
      result.from_finished_at = baseline.finished_at
    }
    if (baseline?.error_count) return result
    if (baseline && !this.detailed(id).includes(baseline)) return { ...result, status: 'missing_detail' }
    if (!current.started_at || current.started_at < directory.updated_at
      || (baseline && (!baseline.started_at || baseline.started_at < directory.updated_at || !comparable(baseline, current)))) {
      return { ...result, status: 'incompatible' }
    }
    if (rule.period && !baseline) return { ...result, status: 'no_baseline' }
    const size = (scan: DemoScan) => rule.path ? this.folders(id, scan).get(rule.path)?.size ?? null : scan.total_bytes
    result.after = size(current)
    result.before = baseline ? size(baseline) : null
    if (result.after === null || (baseline && result.before === null)) return { ...result, status: 'missing_folder' }
    if (rule.path) result.folder_id = [...allFolders(this.get(id).model)].indexOf(rule.path) + 1
    const value = result.before === null ? result.after : result.after - result.before
    if (rule.unit === '%') {
      if (!result.before) return { ...result, status: 'zero_baseline' }
      result.status = value * 100 > rule.amount * result.before ? 'exceeded' : 'within'
    } else result.status = value > rule.amount * BYTE_UNITS[rule.unit] ? 'exceeded' : 'within'
    return result
  }

  saveGrowthRule(rule: GrowthRuleIn, id?: number): GrowthRuleOut {
    const previous = id === undefined ? undefined : this.rules.get(id)
    if (id !== undefined && !previous) throw new DemoError('growth_rule_not_found', 404)
    const evaluation = this.previewGrowth(rule)
    if (rule.path && (rule.directory_id !== previous?.directory_id || rule.path !== previous.path)
      && !this.detailed(rule.directory_id).some(scan => this.folders(rule.directory_id, scan).has(rule.path))) {
      throw new DemoError('folder_not_stored', 422, { path: 'folder_not_stored' })
    }
    const key = id ?? this.nextRuleId++
    this.rules.set(key, { ...rule })
    return { id: key, rule, evaluation }
  }

  deleteGrowthRule(id: number) {
    if (!this.rules.delete(id)) throw new DemoError('growth_rule_not_found', 404)
  }

  // Directories

  get(id: number): DemoDirectory {
    const entry = this.directories.find(item => item.directory.id === id)
    if (!entry) throw new DemoError('directory_not_found', 404)
    return entry
  }

  private nextRun(directory: DirectoryOut): string | null {
    if (!directory.enabled || !directory.cron) return null
    return iso(cronRuns(directory.cron, 1, this.clock(), this.timezone)[0])
  }

  summary(id: number): DirectorySummaryOut {
    this.tick()
    const entry = this.get(id)
    const scans = this.scans.filter(scan => scan.directory_id === id)
    const completed = this.completed(id)[0]
    const finished = scans
      .filter(scan => ['completed', 'failed', 'cancelled', 'interrupted'].includes(scan.status))
      .sort((a, b) => Date.parse(b.finished_at as string) - Date.parse(a.finished_at as string) || b.id - a.id)[0]
    const active = scans.find(scan => scan.status === 'queued' || scan.status === 'running')
    return {
      directory: { ...entry.directory, excludes: [...entry.directory.excludes] },
      last_scan: completed ? this.out(completed) : null,
      last_attempt: finished && finished.status !== 'completed' ? this.out(finished) : null,
      progress: active ? this.progress(active) : null,
      capacity: this.capacity(entry),
      next_run: this.nextRun(entry.directory),
    }
  }

  list(): DirectorySummaryOut[] {
    return [...this.directories]
      .sort((a, b) => a.directory.position - b.directory.position || a.directory.id - b.directory.id)
      .map(entry => this.summary(entry.directory.id))
  }

  dashboard(): DashboardOut {
    this.tick()
    const previous: DashboardOut['previous'] = {}
    const forecasts: DashboardOut['forecasts'] = {}
    const volumes = new Map<string, number>()
    for (const { directory, model } of this.directories) {
      volumes.set(model.volume, Math.min(directory.id, volumes.get(model.volume) ?? directory.id))
      const [latest, before] = this.completed(directory.id)
      if (!latest?.started_at || !before?.started_at || !latest.finished_at || !before.finished_at
        || latest.total_bytes === null || before.total_bytes === null
        || latest.started_at < directory.updated_at || before.started_at < directory.updated_at) continue
      const { id, finished_at, total_bytes, error_count, options } = before
      previous[latest.id] = { id, finished_at, total_bytes, error_count, options, has_detail: this.detailed(directory.id).includes(before) }
    }
    const end = this.measuredAt()
    for (const [volume, id] of volumes) forecasts[id] = this.capacityForecast(volume, end)
    return { previous, forecasts }
  }

  /** The demo's /data: the four directories' folders plus a few more. */
  folderSet(): Set<string> {
    const folders = new Set<string>([ROOT])
    for (const { directory, model } of this.directories) {
      folders.add(directory.path)
      for (const folder of allFolders(model)) folders.add(`${directory.path}/${folder}`)
    }
    for (const [name, { folders: inner }] of Object.entries(OTHER_FOLDERS)) {
      folders.add(`${ROOT}/${name}`)
      for (const folder of inner) folders.add(`${ROOT}/${name}/${folder}`)
    }
    return folders
  }

  browse(rawPath: string | null): BrowseOut {
    const path = rawPath ? normalize(rawPath) : ROOT
    if (path !== ROOT && !path.startsWith(`${ROOT}/`)) throw new DemoError('path_outside_root', 422, { path: 'path_outside_root' })
    const folders = this.folderSet()
    if (!folders.has(path)) throw new DemoError('path_not_found', 422, { path: 'path_not_found' })
    const entries = [...folders]
      .filter(folder => folder.startsWith(`${path}/`) && !folder.slice(path.length + 1).includes('/'))
      .map(folder => ({ name: folder.slice(path.length + 1), path: folder }))
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.name.localeCompare(b.name))
    return { root: ROOT, path, parent: path === ROOT ? null : path.slice(0, path.lastIndexOf('/')), entries }
  }

  private validate(body: DirectoryIn, current: number | null): Omit<DirectoryOut, 'id' | 'position' | 'created_at' | 'updated_at'> {
    const fields: Record<string, string> = {}
    const name = cleanName(body.name, fields)
    const engine = body.engine ?? 'native'
    if (!MAX_THREADS[engine]) fields.engine = 'invalid'
    const threads = body.threads ?? 2
    if (!Number.isInteger(threads) || threads < 1 || threads > 16) fields.threads = 'invalid'
    const excludes: string[] = []
    for (const raw of body.excludes ?? ['#snapshot', '.snapshot', '.zfs']) {
      const pattern = raw.trim()
      if (!pattern) continue
      if (pattern.length > 255 || /[/\\[\]\0]/.test(pattern)) fields.excludes = 'invalid_exclude'
      else if (!excludes.includes(pattern)) excludes.push(pattern)
    }
    if (excludes.length > 50) fields.excludes = 'too_many_excludes'
    if (Object.keys(fields).length) throw new DemoError('invalid_request', 422, fields)
    if (!body.path.startsWith('/') || body.path.includes('\0')) throw new DemoError('path_invalid', 422, { path: 'path_invalid' })
    const path = normalize(body.path)
    if (path !== ROOT && !path.startsWith(`${ROOT}/`)) throw new DemoError('path_outside_root', 422, { path: 'path_outside_root' })
    if (!this.folderSet().has(path)) throw new DemoError('path_not_found', 422, { path: 'path_not_found' })
    const duplicate = this.directories.find(item => item.directory.path === path)
    if (duplicate && duplicate.directory.id !== current) throw new DemoError('duplicate_path', 409, { path: 'duplicate_path' })
    const limit = MAX_THREADS[engine]
    if (limit > 1 && threads > limit) throw new DemoError('threads_out_of_range', 422, { threads: 'threads_out_of_range' })
    const cron = body.cron === null || body.cron === undefined || !body.cron.trim() ? null : body.cron.trim().split(/\s+/).join(' ')
    if (cron) cronRuns(cron, 1, this.clock(), this.timezone)
    return {
      name, path, enabled: body.enabled ?? true, cron: body.cron === undefined ? '0 3 * * *' : cron, engine,
      threads: limit === 1 ? 1 : threads, pace: body.pace ?? 'balanced', low_priority: body.low_priority ?? true,
      measure: body.measure ?? 'apparent', one_filesystem: body.one_filesystem ?? true, excludes,
    }
  }

  private modelFor(path: string): Model {
    for (const { directory, model } of this.directories) {
      if (path === directory.path) return model
    }
    const top = path.slice(ROOT.length + 1).split('/')[0]
    return genericModel(path, this.clock(), OTHER_FOLDERS[top]?.volume ?? 'tank')
  }

  create(body: DirectoryIn): DirectorySummaryOut {
    const clean = this.validate(body, null)
    const now = this.clock()
    const position = Math.max(0, ...this.directories.map(item => item.directory.position)) + 1
    const id = this.nextDirectoryId++
    this.directories.push({
      directory: { ...clean, id, position, created_at: iso(now), updated_at: iso(now) },
      model: this.modelFor(clean.path),
    })
    return this.summary(id)
  }

  update(id: number, body: DirectoryIn): DirectorySummaryOut {
    const entry = this.get(id)
    const clean = this.validate(body, id)
    if (clean.path !== entry.directory.path) entry.model = this.modelFor(clean.path)
    entry.directory = { ...entry.directory, ...clean, updated_at: iso(this.clock()) }
    return this.summary(id)
  }

  remove(id: number) {
    this.get(id)
    for (const [key, rule] of this.rules) if (rule.directory_id === id) this.rules.delete(key)
    for (const [key, { folder }] of this.followed) if (folder.directory_id === id) this.followed.delete(key)
    for (const scan of this.completed(id)) this.maps.delete(scan.id)
    this.directories = this.directories.filter(item => item.directory.id !== id)
    this.scans = this.scans.filter(scan => scan.directory_id !== id)
    this.tick()
  }

  order(ids: number[]): DirectorySummaryOut[] {
    const known = this.directories.map(item => item.directory.id).sort((a, b) => a - b)
    if (JSON.stringify([...ids].sort((a, b) => a - b)) !== JSON.stringify(known)) {
      throw new DemoError('invalid_order', 422, { ids: 'invalid_order' })
    }
    ids.forEach((id, index) => { this.get(id).directory.position = index + 1 })
    return this.list()
  }

  private validatedSettings(body: SettingsIn): General {
    const values = { keep_weeks: this.settings.keep_weeks, keep_months: this.settings.keep_months, ...body }
    const limits: Readonly<Record<keyof SettingsIn, [number, number]>> = {
      capacity_interval_minutes: [1, 1440], keep_scans: [1, 1000], min_entry_mib: [1, 1024], warn_percent: [1, 99], critical_percent: [2, 100],
      scan_log_days: [1, 3650], keep_weeks: [0, 520], keep_months: [0, 120],
    }
    const fields: Record<string, string> = {}
    for (const key of Object.keys(body)) if (!Object.hasOwn(limits, key)) fields[key] = 'extra_forbidden'
    for (const key of Object.keys(limits) as (keyof General)[]) {
      const [low, high] = limits[key]
      const value = values[key]
      if (typeof value !== 'number' || !Number.isInteger(value) || value < low || value > high) fields[key] = 'invalid'
    }
    if (Object.keys(fields).length) throw new DemoError('invalid_request', 422, fields)
    if (body.critical_percent <= body.warn_percent) throw new DemoError('thresholds_out_of_order', 422, { critical_percent: 'thresholds_out_of_order' })
    return values
  }

  previewSettings(body: SettingsIn): RetentionPreviewOut {
    this.tick()
    return this.impact(this.validatedSettings(body)).preview
  }

  saveSettings(body: SettingsIn, confirmation: string | null = null): SettingsOut {
    this.tick()
    const values = this.validatedSettings(body)
    this.confirm(values, confirmation)
    this.settings = values
    return this.settingsOut()
  }

  /** The notes read so far; none recorded at first, so the demo opens with nothing to catch up on. */
  whatsNew(): WhatsNewOut {
    return { seen: this.whatsNewSeen && [...this.whatsNewSeen] }
  }

  /** Adds notes to the read ones (sorted, the newest 1000 kept), checked like the API. */
  markWhatsNewSeen(body: WhatsNewSeenIn): WhatsNewOut {
    const ids = (body as { ids?: unknown }).ids
    const extra = Object.keys(body).filter(key => key !== 'ids')
    if (extra.length) throw new DemoError('invalid_request', 422, Object.fromEntries(extra.map(key => [key, 'extra_forbidden'])))
    const fail = (type: string): never => { throw new DemoError('invalid_request', 422, { ids: type }) }
    if (ids === undefined) fail('missing')
    if (!Array.isArray(ids)) fail('list_type')
    const list = ids as unknown[]
    if (list.length < 1) fail('too_short')
    if (list.length > 500) fail('too_long')
    if (list.some(id => typeof id !== 'string')) fail('string_type')
    const values = list as string[]
    if (values.some(id => id.length > 80)) fail('string_too_long')
    if (values.some(id => !NOTE_ID.test(id))) fail('string_pattern_mismatch')
    this.whatsNewSeen = [...new Set([...(this.whatsNewSeen ?? []), ...values])].toSorted().slice(-1000)
    return this.whatsNew()
  }

  settingsOut(): SettingsOut {
    return { ...this.settings, timezone: this.timezone }
  }

  cronPreview(expression: string): CronPreviewOut {
    const normalized = expression.trim().split(/\s+/).join(' ')
    if (!normalized) throw new DemoError('invalid_cron', 422, { cron: 'invalid_cron' })
    return {
      expression: normalized,
      timezone: this.timezone,
      next_runs: cronRuns(normalized, 3, this.clock(), this.timezone).map(iso),
    }
  }

  engines(): EngineOut[] {
    return ENGINES.map(engine => ({ ...engine }))
  }
}

/** Listing a folder costs about as much time as reading the details of ten files. */
const FOLDER_COST = 10

/**
 * The share done of a scan, estimated like the server's (Live.estimate in scanning.py): the files
 * read plus ten times the folders, against the same for the previous completed scan, 99 % at most.
 * du counts no files, and a du scan as the previous one has none: folders only.
 */
function estimate(dirs: number, files: number | null, previous: Pick<ScanOut, 'dir_count' | 'file_count'>): number | null {
  if (previous.dir_count === null) return null
  const folders = previous.dir_count + 1
  const [done, total] = files === null || previous.file_count === null
    ? [dirs, folders]
    : [files + FOLDER_COST * dirs, previous.file_count + FOLDER_COST * folders]
  return done ? Math.min(0.99, done / total) : null
}

function percentOf(used: number, free: number): number {
  return used + free ? Math.round((1000 * used) / (used + free)) / 10 : 0
}

function normalize(path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `/${parts.join('/')}`
}

function relativeFolder(path: string): boolean {
  return typeof path === 'string' && path.length <= 65536 && !path.includes('\0')
    && (!path || path.split('/').every(part => part && part !== '.' && part !== '..'))
}

function folderChange(points: FolderPointOut[]): FolderChangeOut | null {
  const first = points.find(point => point.status === 'ok')
  const last = points.findLast(point => point.status === 'ok')
  if (!first || !last || first === last || first.size === null || last.size === null) return null
  return { from_finished_at: first.finished_at, to_finished_at: last.finished_at, delta: last.size - first.size }
}

function sparkline(points: FolderPointOut[]): (number | null)[] {
  const values = points.map(point => point.status === 'ok' ? point.size : null)
  const samples = values.slice(values.findIndex(size => size !== null), values.findLastIndex(size => size !== null) + 1)
  if (samples.length <= 24) return samples
  const step = Math.ceil((samples.length - 1) / 23)
  const line = samples.slice(0, 1)
  for (let i = 1; i < samples.length; i += step) {
    const group = samples.slice(i, i + step)
    if (group.includes(null)) line.push(null)
    if (group[group.length - 1] !== null) line.push(group[group.length - 1])
  }
  return line
}

function cleanPath(path: string): string {
  const parts = path.split('/').filter(Boolean)
  if (parts.some(part => part === '.' || part === '..')) throw new DemoError('path_not_found', 404)
  return parts.join('/')
}

function childrenOf(folders: Map<string, Entry>, path: string): (Entry & { name: string; path: string })[] {
  const prefix = path ? `${path}/` : ''
  const children = []
  for (const [folder, entry] of folders) {
    if (!folder || !folder.startsWith(prefix)) continue
    const rest = folder.slice(prefix.length)
    if (rest && !rest.includes('/')) children.push({ ...entry, name: rest, path: folder })
  }
  return children
}

/** The folders below `path` that changed the most, preferring a subfolder that explains at
 * least 90 % of its parent's change (the backend's rule). */
export function biggestChanges(before: Map<string, Entry>, after: Map<string, Entry>, path: string): DiffChangeOut[] {
  const prefix = path ? `${path}/` : ''
  const paths = new Set([...before.keys(), ...after.keys()].filter(folder => folder !== path && folder.startsWith(prefix)))
  const delta = (folder: string) => (after.get(folder)?.size ?? 0) - (before.get(folder)?.size ?? 0)
  const children = new Map<string, string[]>()
  for (const folder of paths) {
    const parent = folder.slice(0, folder.lastIndexOf('/'))
    if (paths.has(parent)) children.set(parent, [...(children.get(parent) ?? []), folder])
  }
  const explained = (folder: string) => {
    const change = delta(folder)
    return (children.get(folder) ?? []).some(child => delta(child) * change > 0 && Math.abs(delta(child)) >= 0.9 * Math.abs(change))
  }
  return [...paths]
    .filter(folder => delta(folder) !== 0 && !explained(folder))
    .sort((a, b) => Math.abs(delta(b)) - Math.abs(delta(a)) || a.localeCompare(b))
    .slice(0, BIGGEST_CHANGES)
    .map(folder => ({ path: folder, before: before.get(folder)?.size ?? null, after: after.get(folder)?.size ?? null }))
}
