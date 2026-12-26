import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { DemoStore } from '../demo/store'
import { I18nRoot } from '../i18n'
import { formatBytes, formatDateTime, formatDelta, formatPercent } from '../lib/format'
import { DirectoryPage } from './DirectoryPage'
import { GeneralSettings } from './GeneralSettings'
import { LineChart, type Point } from './LineChart'
import { NOW } from '../test/clock'
import { renderWithProviders, resetApi, server } from '../test/render'

let demo: DemoStore

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
beforeEach(() => { demo = resetApi() })
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

const media = (search = '') => renderWithProviders(<DirectoryPage />, { route: `/directories/1${search}`, path: '/directories/:id' })

function keepLatestPair() {
  const values = { ...demo.settings, keep_scans: 2, keep_weeks: 0, keep_months: 0 }
  demo.saveSettings(values, demo.previewSettings(values).confirmation)
}

/** Text as the page shows it once whitespace is normalized (sizes have a non-breaking space). */
const plain = (text: string) => text.replace(/\s+/g, ' ')

/** The files the page downloads (jsdom saves nothing): their names and contents. */
function downloads() {
  const blobs = new Map<string, Blob>()
  const files: { name: string; blob: Blob | undefined }[] = []
  Object.assign(URL, {
    createObjectURL: (blob: Blob) => {
      const url = `blob:test/${blobs.size}`
      blobs.set(url, blob)
      return url
    },
    revokeObjectURL: () => {},
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    files.push({ name: this.download, blob: blobs.get(this.href) })
  })
  return files
}

describe('scan logs', () => {
  afterEach(() => vi.restoreAllMocks())

  test('each scan that started downloads its log from the latest scans; a queued one has none yet', async () => {
    const user = userEvent.setup()
    const files = downloads()
    // Photos is scanning, so a scan of Media waits in the queue.
    demo.enqueue(2)
    demo.enqueue(1)
    media()
    const scans = await screen.findByRole('region', { name: 'Latest scans' })
    expect(within(scans).getByRole('columnheader', { name: 'Log' })).toBeInTheDocument()
    const [, queued, latest] = within(scans).getAllByRole('row')
    expect(queued).toHaveTextContent('Queued')
    expect(within(queued).queryByRole('button', { name: /^Download the log/ })).not.toBeInTheDocument()

    const scan = demo.scanList(1, null, 10).find(item => item.status === 'completed')
    if (!scan) throw new Error('no completed scan of Media')
    const button = within(latest).getByRole('button', { name: `Download the log of the scan of ${formatDateTime(scan.finished_at)}` })
    expect(button).toHaveAttribute('title', 'Download the log')
    await user.click(button)
    await waitFor(() => expect(files).toHaveLength(1))
    const log = demo.scanLog(scan.id)
    expect(files[0].name).toBe(log.name)
    expect(files[0].name).toMatch(/^Media_\d{4}-\d\d-\d\d_\d{4}\.log$/)
    expect(await files[0].blob?.text()).toBe(log.text)
  })

  test('a log that expired meanwhile says so, and its button goes', async () => {
    const user = userEvent.setup()
    const files = downloads()
    media()
    const scans = await screen.findByRole('region', { name: 'Latest scans' })
    const buttons = await within(scans).findAllByRole('button', { name: /^Download the log of the scan of / })
    const count = buttons.length
    demo.settings.scan_log_days = 1
    await user.click(buttons[count - 1])
    expect(await screen.findByRole('alert')).toHaveTextContent('The log of this scan no longer exists: logs are deleted after the days set in Settings → General.')
    await waitFor(() => expect(within(scans).getAllByRole('button', { name: /^Download the log of the scan of / }).length).toBeLessThan(count))
    expect(files).toEqual([])
  })

  test('the errors of the last scan download with the rest of its log', async () => {
    const user = userEvent.setup()
    const files = downloads()
    renderWithProviders(<DirectoryPage />, { route: '/directories/3', path: '/directories/:id' })
    const last = demo.summary(3).last_scan
    if (!last) throw new Error('no scan of Backups')
    await user.click(await screen.findByText(/^Completed with \d+ errors?$/))
    await user.click(screen.getByRole('button', { name: 'Download the log, with every error' }))
    await waitFor(() => expect(files).toHaveLength(1))
    expect(files[0].name).toMatch(/^Backups_\d{4}-\d\d-\d\d_\d{4}\.log$/)
    const text = await files[0].blob?.text()
    for (const error of last.error_sample) expect(text).toContain(`  Error: /data/backups/${error.path}: ${error.message}\n`)
  })
})

describe('comparison and history', () => {
  test('volume estimates are separate from readings and refresh when a threshold changes', async () => {
    const user = userEvent.setup()
    renderWithProviders(<><GeneralSettings /><DirectoryPage /></>, { route: '/directories/1', path: '/directories/:id' })
    const forecast = await screen.findByRole('region', { name: 'Volume forecast' })
    expect(forecast).toHaveTextContent('Net growth: +8.4 GiB per day')
    expect(forecast).toHaveTextContent(/16 Oct.*15 Nov 2026/)
    expect(forecast).toHaveTextContent(/Warning · 80%Already reached/)
    expect(forecast).toHaveTextContent(/Critical · 90%In about 66 days/)
    expect(forecast).toHaveTextContent(/Full · 100%In about 176 days/)
    expect(forecast.querySelectorAll('time')).toHaveLength(2)
    expect(within(forecast).queryByRole('slider')).not.toBeInTheDocument()

    const warning = await screen.findByLabelText('Warning threshold (%)')
    await user.clear(warning)
    await user.type(warning, '85')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(forecast).toHaveTextContent(/Warning · 85%In about 11 days/))
    expect(forecast.querySelectorAll('time')).toHaveLength(3)
  })

  test('an open forecast ages out and refreshes on a reading from another directory on the volume', async () => {
    const { client } = media()
    const items = demo.list()
    client.setQueryData(['directories'], { items })
    const forecast = await screen.findByRole('region', { name: 'Volume forecast' })
    expect(forecast.querySelectorAll('time')).toHaveLength(2)
    vi.setSystemTime(NOW + 3600_000)
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Issues only' }))
    expect(forecast).toHaveTextContent('The last reading is out of date.')
    expect(forecast.querySelectorAll('time')).toHaveLength(0)
    expect(within(forecast).getAllByText('Already reached')).toHaveLength(1)

    act(() => {
      client.setQueryData(['directories'], { items: items.map(item => item.directory.id === 2 ? demo.summary(2) : item) })
    })
    await waitFor(() => expect(forecast.querySelectorAll('time')).toHaveLength(2))
  })

  test('the end-of-period percentage uses the final size even if a folder shrank, and the reference survives a view change', async () => {
    const user = userEvent.setup()
    const scans = demo.scanList(1, null, 30)
    const earliest = scans[scans.length - 1]
    const diff = demo.diff(1, earliest.id, null, '')
    const bin = diff.children.find(child => child.name === '#recycle')
    if (!bin?.before || !bin.after || !diff.after || !diff.before) throw new Error('incomplete comparison')
    expect(bin.before).toBeGreaterThan(bin.after)
    media(`?view=changes&from=${earliest.id}`)
    const folders = await screen.findByRole('region', { name: 'Folders in Media' })
    const row = within(folders).getByRole('row', { name: /#recycle/ })
    expect(row).toHaveTextContent(plain(formatPercent(bin.after / diff.after, undefined, 1)))
    expect(screen.getByText(/Net change:/)).toHaveTextContent(plain(formatDelta(diff.after - diff.before)))
    await user.click(screen.getByRole('radio', { name: 'Size' }))
    expect(screen.getByLabelText('Compare with')).toHaveValue(String(earliest.id))
    expect(await within(folders).findByRole('row', { name: /#recycle/ })).toHaveTextContent(plain(formatDelta(bin.after - bin.before)))
  })

  test('a failed volume request is not presented as a lack of readings and can be retried', async () => {
    server.use(http.get('/api/directories/1/capacity', () => HttpResponse.json({ code: 'internal_error' }, { status: 500 }), { once: true }))
    const user = userEvent.setup()
    media()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Unexpected server error')
    expect(screen.queryByRole('region', { name: 'Volume forecast' })).not.toBeInTheDocument()
    await user.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('slider', { name: /Volume used/ })).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('subfolder history', () => {
  test('the star adds a favorite from Contents without opening history; the clock opens it explicitly', async () => {
    const user = userEvent.setup()
    const load = vi.spyOn(demo, 'folderHistory')
    media('?path=Music#history')
    const directory = await screen.findByRole('region', { name: 'History' })
    const path = within(screen.getByRole('navigation', { name: 'Folder path' }))
    const star = await path.findByRole('button', { name: 'Add to favorites: Music', pressed: false })
    await waitFor(() => expect(star).toBeEnabled())
    await user.click(star)
    expect(await screen.findByText('Added Music to Favorites on Home')).toHaveAttribute('role', 'status')
    expect(star).toHaveAttribute('aria-pressed', 'true')
    expect(star).toHaveFocus()
    expect(directory).toBeVisible()
    expect(load).not.toHaveBeenCalled()

    await user.click(path.getByRole('button', { name: 'View folder history: Music' }))
    const history = await screen.findByRole('region', { name: 'History of Music' })
    expect(history).toHaveFocus()
    expect(await within(history).findByRole('button', { name: 'In favorites' })).toBeEnabled()
    await user.click(star)
    expect(path.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(star).toHaveFocus()
    expect(star).toHaveAttribute('aria-pressed', 'true')
    await user.click(star)
    await user.click(path.getByRole('button', { name: 'Remove from favorites' }))
    await waitFor(() => expect(star).toHaveAttribute('aria-pressed', 'false'))
    expect(await within(history).findByRole('button', { name: 'Add to favorites' })).toBeEnabled()
    expect(screen.queryByText('Added Music to Favorites on Home')).not.toBeInTheDocument()
  })

  test('a failed follow can be retried for the exact map path, independently of the history below', async () => {
    server.use(http.post('/api/favorites', () => HttpResponse.json({ code: 'folder_not_stored' }, { status: 422 }), { once: true }))
    const user = userEvent.setup()
    media('?path=Series%2FBlue+Hour&historyPath=Movies')
    const history = await screen.findByRole('region', { name: 'History of Movies' })
    const star = await screen.findByRole('button', { name: 'Add to favorites: Series/Blue Hour' })
    await waitFor(() => expect(star).toBeEnabled())
    await user.click(star)
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a folder stored in a scan of this directory.')
    expect(star).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByText(/Added .* to Favorites on Home/)).not.toBeInTheDocument()
    await user.click(star)
    expect(await screen.findByText('Added Blue Hour to Favorites on Home')).toBeVisible()
    expect(within(history).getByRole('button', { name: 'In favorites' })).toBeEnabled()
    expect(within(history).getByRole('button', { name: /^Blue Hour.*Series/ })).toBeVisible()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  test('a leaf can be followed from its row, revisited and unfollowed without losing its map', async () => {
    const user = userEvent.setup()
    const path = 'Movies/Sunday Machine (2026)'
    media('?path=Movies')
    const folders = await screen.findByRole('region', { name: 'Folders in Movies' })
    await user.click(within(folders).getByRole('button', { name: `View folder history: ${path}` }))
    const history = await screen.findByRole('region', { name: 'History of Sunday Machine (2026)' })
    expect(history).toHaveFocus()
    expect(history).toHaveTextContent(`Media › ${path}`)
    expect(await within(history).findByText(/Only one size was recorded/)).toBeVisible()
    await user.click(within(history).getByRole('button', { name: 'Add to favorites' }))
    await within(history).findByRole('button', { name: 'In favorites' })
    expect(await screen.findByText('Added Sunday Machine (2026) to Favorites on Home')).toBeVisible()
    await user.click(within(history).getByRole('button', { name: 'Directory history' }))
    await user.click(screen.getByRole('button', { name: 'Favorites' }))
    const list = screen.getByRole('region', { name: 'Favorites' })
    await user.click(await within(list).findByRole('button', { name: /Sunday Machine/ }))
    await user.click(await screen.findByRole('button', { name: 'In favorites' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Sizes saved only for this favorite will be lost')
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'In favorites' })).toHaveFocus()
    expect(demo.folderHistory(1, path, 30).favorite_id).not.toBeNull()
    await user.click(screen.getByRole('button', { name: 'In favorites' }))
    await user.click(screen.getByRole('button', { name: 'Remove from favorites' }))
    await screen.findByRole('button', { name: 'Add to favorites' })
    expect(demo.folderHistory(1, path, 30).favorite_id).toBeNull()
    expect(screen.getByRole('button', { name: 'Open folder in this scan' })).toBeEnabled()
  })

  test('a saved-only point stays on the chart; a detailed point opens that scan and folder, not the comparison', async () => {
    const user = userEvent.setup()
    const { points, change } = demo.folderHistory(1, 'Movies', 90)
    if (!change) throw new Error('missing Movies trend')
    const readings = points.filter(point => point.size !== null)
    const previous = readings[readings.length - 2]
    media(`?view=changes&from=${previous.scan_id}&historyPath=Movies#history`)
    const history = await screen.findByRole('region', { name: 'History of Movies' })
    const slider = await within(history).findByRole('slider', { name: /Folder size/ })
    expect(history).toHaveTextContent(plain(formatDelta(change.delta)))
    expect(slider).toHaveAttribute('max', String(readings.length - 1))
    fireEvent.change(slider, { target: { value: '0' } })
    expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining(formatBytes(readings[0].size)))
    expect(history).toHaveTextContent('The map for this scan has expired.')
    fireEvent.keyDown(slider, { key: 'Enter' })
    expect(screen.getByRole('radio', { name: 'Changes' })).toBeChecked()
    fireEvent.change(slider, { target: { value: String(readings.length - 2) } })
    fireEvent.keyDown(slider, { key: 'Enter' })
    expect(await screen.findByRole('region', { name: 'Folders in Movies' })).toBeVisible()
    expect(screen.getByLabelText('Scan')).toHaveValue(String(previous.scan_id))
    expect(screen.getByRole('region', { name: 'Contents' })).toHaveFocus()
    expect(screen.getByRole('radio', { name: 'Size' })).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Directory history' }))
    expect(await screen.findByRole('slider', { name: /Volume used/ })).toBeVisible()
  })

  test('a shorter range can be empty while the favorite still has a dated size', async () => {
    const user = userEvent.setup()
    const saved = demo.folderHistory(1, 'Movies', 90).points.at(-1)
    vi.setSystemTime(NOW + 35 * 86_400_000)
    media('?historyPath=Movies&days=30')
    const history = await screen.findByRole('region', { name: 'History of Movies' })
    expect(await within(history).findByText(/No size was recorded/)).toBeVisible()
    const list = within(history).getByRole('region', { name: 'Favorites' })
    expect(await within(list).findByRole('button', { name: /^Movies/ })).toHaveTextContent(plain(formatBytes(saved?.size)))
    expect(within(history).queryByRole('slider')).not.toBeInTheDocument()
    await user.click(within(history).getByRole('radio', { name: '365 days' }))
    expect(await within(history).findByRole('slider', { name: /Folder size/ })).toBeVisible()
  })

  test('a scan that completes between polls refreshes the open folder without another scan', async () => {
    const { client } = media('?historyPath=Movies')
    const slider = await screen.findByRole('slider', { name: /Folder size/ })
    const before = Number(slider.getAttribute('max'))
    demo.enqueue(1, 'scheduled')
    vi.setSystemTime(NOW + 8000)
    act(() => { client.setQueryData(['overview', 1], demo.summary(1)) })
    await waitFor(() => expect(screen.getByRole('slider', { name: /Folder size/ })).toHaveAttribute('max', String(before + 1)))
    expect(demo.queue()).toEqual([])
  })
})

describe('pinned references', () => {
  test('History names, renames and unpins a recent scan without losing its map or prompting', async () => {
    const user = userEvent.setup()
    const latest = demo.retained(1)[0]
    media()
    const table = await screen.findByRole('region', { name: 'Latest scans' })
    await user.click(await within(table).findByRole('button', { name: `Pin scan from ${formatDateTime(latest.finished_at)}` }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Pin scan' }))
    const save = dialog.getByRole('button', { name: 'Pin scan' })
    await user.type(dialog.getByLabelText('Reference name'), '  ')
    expect(save).toBeDisabled()
    await user.type(dialog.getByLabelText('Reference name'), 'Before')
    await user.click(save)
    await user.click(await within(table).findByRole('button', { name: 'Edit pinned scan: Before' }))
    const input = await screen.findByLabelText('Reference name')
    await user.clear(input)
    await user.type(input, 'Renamed')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await user.click(await within(table).findByRole('button', { name: 'Edit pinned scan: Renamed' }))
    await user.click(await screen.findByRole('button', { name: 'Unpin' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(demo.scan(latest.id)).toMatchObject({ has_detail: true, pin_name: null })
  })

  test('an old pin is available outside History, then a confirmed unpin expires that exact comparison', async () => {
    const user = userEvent.setup()
    const [pin] = demo.pins()
    renderWithProviders(<DirectoryPage />, { route: '/directories/4?days=30', path: '/directories/:id' })
    const scan = await screen.findByLabelText('Scan')
    expect(within(scan).getByRole('option', { name: /Before reorganizing/ })).toHaveValue(String(pin.id))
    await user.click(screen.getByRole('button', { name: /^Pinned scans/ }))
    const pins = within(screen.getByRole('region', { name: 'Pinned scans' }))
    await user.click(pins.getByRole('link', { name: 'Compare with latest' }))
    expect(screen.getByRole('radio', { name: '30 days' })).toBeChecked()
    expect(await screen.findByLabelText('Compare with')).toHaveValue(String(pin.id))
    expect(await screen.findByText(/Net change:/)).toBeVisible()
    await user.click(pins.getByRole('button', { name: /^Edit pinned scan/ }))
    await user.click(await screen.findByRole('button', { name: 'Unpin' }))
    const warning = await screen.findByRole('alertdialog')
    expect(warning).toHaveTextContent('One scan will permanently lose its map')
    await user.click(within(warning).getByRole('button', { name: 'Cancel' }))
    expect(demo.pins()).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Unpin' }))
    await user.click(await screen.findByRole('button', { name: 'Unpin and discard detail' }))
    expect(await screen.findByText('This scan no longer keeps its folders.')).toBeVisible()
    expect(screen.queryByText(/Net change:/)).not.toBeInTheDocument()
    expect(demo.pins()).toHaveLength(0)
  })
})

describe('earlier scans in the treemap', () => {
  test('an expired alert baseline never falls back to a more recent pair', async () => {
    const [latest, , expired] = demo.scanList(1, null, 3)
    const alert = demo.previewGrowth({
      directory_id: 1, path: 'Movies', condition: 'growth', period: 'previous', amount: 25, unit: 'GiB', enabled: true,
    })
    keepLatestPair()
    media(`?view=changes&scan=${latest.id}&from=${expired.id}&folder=${alert.folder_id}`)
    expect(await screen.findByText('This scan no longer keeps its folders.')).toBeVisible()
    expect(screen.queryByText(/Net change:/)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Back to the latest scan' }))
    expect(await screen.findByRole('region', { name: 'Folders in Media' })).toBeVisible()
  })

  test('a date in the latest scans shows the folders of that scan, until going back to the latest one', async () => {
    const user = userEvent.setup()
    const [latest, previous] = demo.scanList(1, null, 10).filter(scan => scan.has_detail)
    const movies = (scan: number) => demo.tree(1, scan, '').children.find(child => child.name === 'Movies')?.size ?? 0
    expect(movies(previous.id)).not.toBe(movies(latest.id))
    media()
    const scans = await screen.findByRole('region', { name: 'Latest scans' })
    const dates = await within(scans).findAllByRole('button', { name: /\(see its folders\)$/ })
    expect(dates[0]).toHaveAccessibleName(`${formatDateTime(latest.finished_at)} (see its folders)`)
    const folders = await screen.findByRole('region', { name: 'Folders in Media' })
    await waitFor(() => expect(within(folders).getByRole('row', { name: /^Movies/ })).toHaveTextContent(plain(formatBytes(movies(latest.id)))))

    await user.click(dates[1])
    expect(await screen.findByText(`Showing an earlier scan, from ${formatDateTime(previous.finished_at)}.`)).toBeInTheDocument()
    await waitFor(() => expect(within(folders).getByRole('row', { name: /^Movies/ })).toHaveTextContent(plain(formatBytes(movies(previous.id)))))
    expect(screen.getByLabelText('Scan')).toHaveValue(String(previous.id))
    expect(dates[1]).toHaveAttribute('aria-current', 'true')
    // The treemap is above the history: the keyboard goes there too.
    expect(screen.getByRole('region', { name: 'Contents' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Back to the latest scan' }))
    await waitFor(() => expect(within(folders).getByRole('row', { name: /^Movies/ })).toHaveTextContent(plain(formatBytes(movies(latest.id)))))
    expect(screen.queryByText(/^Showing an earlier scan/)).not.toBeInTheDocument()
    expect(screen.getByLabelText('Scan')).toHaveValue('')
    expect(dates[1]).not.toHaveAttribute('aria-current')
    // The button went away with its notice, but not the keyboard.
    expect(screen.getByRole('region', { name: 'Contents' })).toHaveFocus()
  })

  test('the oldest kept scan has no changes to show, and only says so once it loses its folders', async () => {
    const user = userEvent.setup()
    const kept = demo.scanList(1, null, 2000).filter(scan => scan.has_detail)
    const oldest = kept[kept.length - 1]
    const { client } = media()
    const folders = await screen.findByRole('region', { name: 'Folders in Media' })
    expect(await within(folders).findByRole('columnheader', { name: 'Change' })).toBeInTheDocument()

    // Nothing earlier keeps its folders: no changes, not even those of the scan shown before.
    await user.selectOptions(screen.getByLabelText('Scan'), String(oldest.id))
    expect(await screen.findByText(`Showing an earlier scan, from ${formatDateTime(oldest.finished_at)}.`)).toBeInTheDocument()
    expect(await screen.findByText('There is no earlier scan to compare with.')).toBeInTheDocument()
    await waitFor(() => expect(within(folders).queryByRole('columnheader', { name: 'Change' })).not.toBeInTheDocument())

    // Fewer scans keep their folders, and the page refreshes: only the notice and its way back are left.
    keepLatestPair()
    await client.invalidateQueries()
    expect(await screen.findByText('This scan no longer keeps its folders.')).toBeInTheDocument()
    expect(screen.queryByText(/^Showing an earlier scan/)).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Folders in Media' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Back to the latest scan' })).toHaveLength(1)
  })

  test('a scan that no longer keeps its folders says so, with the way back to the latest one', async () => {
    const user = userEvent.setup()
    const old = demo.scanList(1, null, 2000).find(scan => scan.status === 'completed' && !scan.has_detail)
    media(`?scan=${old?.id}`)
    expect(await screen.findByText('This scan no longer keeps its folders.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back to the latest scan' }))
    expect(await screen.findByRole('region', { name: 'Folders in Media' })).toBeInTheDocument()
    expect(screen.queryByText('This scan no longer keeps its folders.')).not.toBeInTheDocument()
  })

  test('the size chart opens the scan of the point nearest to the pointer, if it keeps its folders', () => {
    const opened: (number | undefined)[] = []
    const points: Point[] = [0, 1, 2].map(day => ({
      time: NOW + day * 86_400_000, value: 100 + day, label: `day ${day}`, id: day + 1, openable: day > 0,
    }))
    render(<I18nRoot><LineChart points={points} label="Size" format={String} onOpen={point => opened.push(point.id)} /></I18nRoot>)
    const chart = screen.getByRole('img', { name: /^Size:/ })
    // jsdom lays nothing out: the chart is 200 px wide and its points are at x = 64, 126 and 188.
    fireEvent.pointerMove(chart, { clientX: 80 })
    expect(screen.getByText('day 0')).toBeInTheDocument()
    expect(screen.getByText('Its folders are no longer kept')).toBeInTheDocument()
    fireEvent.click(chart, { clientX: 80 })
    expect(opened).toEqual([])
    fireEvent.pointerMove(chart, { clientX: 170 })
    expect(screen.getByText('day 2')).toBeInTheDocument()
    expect(screen.getByText('Click to see its folders')).toBeInTheDocument()
    fireEvent.click(chart, { clientX: 170 })
    expect(opened).toEqual([3])
    fireEvent.pointerLeave(chart)
    expect(screen.queryByText('day 2')).not.toBeInTheDocument()
  })
})
