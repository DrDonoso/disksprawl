import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { DashboardOut } from '../api/schema.gen'
import type { DemoStore } from '../demo/store'
import { directoryChanges, volumeSummary } from '../lib/dashboard'
import { formatDateTime, formatShortDateTime } from '../lib/format'
import { NOW } from '../test/clock'
import { renderWithProviders, resetApi, server } from '../test/render'
import { Dashboard } from './Dashboard'

let demo: DemoStore
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
beforeEach(() => { demo = resetApi() })
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks() })
afterAll(() => server.close())

function overview(items = demo.list()) {
  return <Dashboard items={items} volumes={volumeSummary(items)} settings={demo.settingsOut()} />
}

describe('server overview', () => {
  test('a shared volume uses the freshest member and its forecast expires on screen', async () => {
    const [media, photos] = demo.list()
    if (!media.capacity) throw new Error('Missing demo reading')
    media.capacity = { ...media.capacity, measured_at: new Date(NOW - 7200_000).toISOString(), percent: 99, free: 0 }
    const { rerender } = renderWithProviders(overview([media, photos]))
    const group = within(screen.getByRole('article'))
    expect(group.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '84')
    expect(group.getByRole('link', { name: 'History' })).toHaveAttribute('href', '/directories/2#history')
    expect(await group.findByText(/^Forecast: Critical \(90%\)/)).toBeVisible()
    expect(screen.queryByText(/Out of date/)).not.toBeInTheDocument()
    vi.setSystemTime(NOW + 3600_000)
    rerender(overview([media, photos]))
    expect(group.getByText(/Out of date/)).toBeVisible()
    expect(group.queryByText(/^Forecast:/)).not.toBeInTheDocument()
    rerender(overview([photos, media]))
    expect(screen.getByRole('article')).toHaveTextContent('84%')
    expect(await screen.findByRole('heading', { name: 'Largest increases' })).toBeVisible()
    // The forecast now references a reading newer than the summaries on screen.
    expect(screen.queryByText(/^Forecast:/)).not.toBeInTheDocument()
  })

  test('threshold edits refresh the forecast and a passing estimate never changes the measured level', async () => {
    const items = demo.list().slice(0, 2)
    const { rerender } = renderWithProviders(overview(items))
    const card = within(screen.getByRole('article'))
    expect(await card.findByText(/^Forecast: Critical/)).toBeVisible()
    demo.saveSettings({ ...demo.settings, warn_percent: 85 })
    const data = demo.dashboard()
    data.forecasts[1].targets[0].estimated_at = new Date(NOW + 60_000).toISOString()
    server.use(http.get('/api/dashboard', () => HttpResponse.json(data)))
    rerender(overview(items))
    expect(await card.findByText(/^Forecast: Warning \(85%\)/)).toBeVisible()
    vi.setSystemTime(NOW + 60_000)
    rerender(overview(items))
    expect(card.getByText(/^Forecast: Critical/)).toBeVisible()
    expect(card.getByText('Normal')).toBeVisible()
    expect(screen.getByText('No incidents reported.')).toBeVisible()
  })

  test('prioritizes incidents and labels reliable older changes, even when only totals remain', async () => {
    const values = { ...demo.settings, keep_scans: 1, keep_weeks: 0, keep_months: 0 }
    demo.saveSettings(values, demo.previewSettings(values).confirmation)
    const items = demo.list()
    const last = items[3].last_scan
    if (!last?.finished_at || !items[3].last_attempt) throw new Error('Missing Documents result')
    items[3].last_attempt.status = 'interrupted'
    renderWithProviders(overview(items))
    const issues = within(screen.getByRole('region', { name: 'Needs attention' })).getAllByRole('link')
    expect(issues[0]).toHaveTextContent(/Backups.*Critical/)
    expect(issues[1]).toHaveTextContent(/Documents.*interrupted/)
    expect(issues[1]).toHaveTextContent(`showing the data from ${formatShortDateTime(last.finished_at)}`)
    expect(issues[2]).toHaveTextContent(/Backups.*Partial scan/)
    const changes = within(screen.getByRole('region', { name: 'Directory changes' }))
    const docs = await changes.findByRole('link', { name: /Documents/ })
    expect(docs).toHaveTextContent('/data/documents')
    expect(docs).toHaveTextContent(formatDateTime(last.finished_at))
    expect(docs).toHaveTextContent('Last scan interrupted')
    expect(docs).toHaveAttribute('href', '/directories/4#history')
    expect(changes.queryByText('Backups')).not.toBeInTheDocument()
  })

  test('ranks at most five independent roots each way and rejects unreliable pairs', () => {
    const item = demo.summary(1)
    const last = item.last_scan
    if (!last) throw new Error('Missing demo scan')
    const baseline = demo.dashboard().previous[last.id]
    const previous: DashboardOut['previous'] = {}
    const items = [4, -5, 6, 3, -7, 5, -3, 2, -4, 1, -2, -1, 0, 90, -95, 97, -99].map((delta, i) => {
      const id = i + 1
      const scan = { ...last, id: id + 100, total_bytes: 100 + delta }
      previous[scan.id] = { ...baseline, id, total_bytes: 100 }
      return { ...item, directory: { ...item.directory, id, path: i ? `/data/${i}` : '/data' }, last_scan: scan }
    })
    items[13].last_scan.error_count = 1
    previous[items[14].last_scan.id].error_count = 1
    items[15].last_scan.options = { ...last.options, measure: 'disk' }
    items[16].last_scan.options = { ...last.options, excludes: ['cache'] }
    const result = directoryChanges(items, previous)
    expect(result.increases.map(change => change.delta)).toEqual([6, 5, 4, 3, 2])
    expect(result.decreases.map(change => change.delta)).toEqual([-7, -5, -4, -3, -2])
    expect(result.increases[2].directory.path).toBe('/data')
  })

  test('one unmeasured, unscanned directory still opens without inventing capacity or work', async () => {
    const added = demo.create({ name: 'Downloads', path: '/data/downloads', cron: null })
    renderWithProviders(overview([{ ...added, capacity: null }]))
    expect(screen.getByRole('link', { name: 'Downloads' })).toHaveAttribute('href', `/directories/${added.directory.id}`)
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
    expect(screen.getByText(/Not scanned yet/)).toBeVisible()
    expect(screen.getByText('No incidents reported.')).toBeVisible()
    expect(screen.getByText('No scans running or queued.')).toBeVisible()
    expect(screen.getByText('No scans scheduled.')).toBeVisible()
    expect(await screen.findByText(/Changes need two comparable scans/)).toBeVisible()
  })

  test('progress updates do not reload forecasts, but a completion replaces the exact comparison', async () => {
    const photos = demo.enqueue(2)
    demo.enqueue(1)
    const load = vi.spyOn(demo, 'dashboard')
    const scan = vi.spyOn(demo, 'enqueue')
    const history = vi.spyOn(demo, 'scanList')
    const capacity = vi.spyOn(demo, 'capacityHistory')
    const { rerender } = renderWithProviders(overview())
    const activity = within(screen.getByRole('region', { name: 'Scan activity' }))
    const queue = within(activity.getAllByRole('list')[0]).getAllByRole('listitem')
    expect(queue[0]).toHaveTextContent(/Photos.*Scanning/)
    expect(queue[1]).toHaveTextContent(/Media.*Queued: 1st/)
    const changes = within(screen.getByRole('region', { name: 'Directory changes' }))
    const before = (await changes.findByRole('link', { name: /Photos/ })).getAttribute('href')
    vi.setSystemTime(NOW + 3000)
    rerender(overview())
    expect(activity.getByText(/Scanning… \d+%/)).toBeVisible()
    expect(load).toHaveBeenCalledTimes(1)
    vi.setSystemTime(NOW + 8000)
    rerender(overview())
    const link = await changes.findByRole('link', { name: /Photos/ })
    expect(link).toHaveAttribute('href', expect.stringContaining(`scan=${photos.scan_id}&from=`))
    expect(link.getAttribute('href')).not.toBe(before)
    expect(load).toHaveBeenCalledTimes(2)
    expect(scan).not.toHaveBeenCalled()
    expect(history).not.toHaveBeenCalled()
    expect(capacity).not.toHaveBeenCalled()
  })

  test('a failed supplemental request is retryable without hiding volumes or incidents', async () => {
    server.use(http.get('/api/dashboard', () => HttpResponse.json({ code: 'internal_error' }, { status: 500 }), { once: true }))
    renderWithProviders(overview())
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load changes or volume forecasts.')
    expect(screen.getAllByRole('article')).toHaveLength(3)
    expect(screen.getByRole('region', { name: 'Needs attention' })).toHaveTextContent('The last scan failed')
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(await screen.findByText('Largest decreases')).toBeVisible()
  })
})
