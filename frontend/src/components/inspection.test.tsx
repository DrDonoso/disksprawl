import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { DemoStore } from '../demo/store'
import { renderWithProviders, resetApi, server } from '../test/render'
import { DirectoryPage } from './DirectoryPage'

let demo: DemoStore
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
beforeEach(() => { demo = resetApi() })
afterEach(() => {
  server.resetHandlers()
  vi.restoreAllMocks()
})
afterAll(() => server.close())

function media(search = '') {
  return renderWithProviders(<DirectoryPage />, { route: `/directories/1${search}`, path: '/directories/:id' })
}

const endpoint = '/api/directories/1/inspect-files'

test('a leaf inspection reads once, pages locally, copies the mounted path and refreshes explicitly', async () => {
  const user = userEvent.setup()
  const write = vi.spyOn(navigator.clipboard, 'writeText')
  const inspect = vi.spyOn(demo, 'inspectFiles')
  media('?historyPath=Movies')
  const list = within(await screen.findByRole('region', { name: 'Folders in Media' }))
  const filter = screen.getByRole('searchbox', { name: 'Find a folder' })
  await user.type(filter, 'Down')
  expect(inspect).not.toHaveBeenCalled()
  await user.click(list.getByRole('button', { name: 'Inspect files: Downloads' }))
  const dialog = within(await screen.findByRole('dialog', { name: 'Largest files' }))
  expect(await dialog.findByText('1–5 of 20 files')).toBeVisible()
  expect(dialog.getAllByRole('rowheader')).toHaveLength(5)
  expect(dialog.getByRole('columnheader', { name: 'Apparent size' })).toHaveAttribute('aria-sort', 'descending')
  const copy = dialog.getByRole('button', { name: 'Copy path: timelapse-norte.mov' })
  await user.click(copy)
  expect(write).toHaveBeenCalledWith('/data/media/Downloads/timelapse-norte.mov')
  write.mockRejectedValueOnce(new Error('Clipboard unavailable'))
  await user.click(copy)
  expect(await dialog.findByRole('textbox')).toHaveValue('/data/media/Downloads/timelapse-norte.mov')
  await user.click(dialog.getByRole('button', { name: 'Next' }))
  expect(dialog.getByText('6–10 of 20 files')).toBeVisible()
  await user.click(dialog.getByRole('radio', { name: '50' }))
  expect(dialog.getByText('1–5 of 40 files')).toBeVisible()
  expect(inspect).toHaveBeenCalledTimes(1)
  await user.click(dialog.getByRole('button', { name: 'Refresh' }))
  expect(await dialog.findByText('1–5 of 40 files')).toBeVisible()
  expect(inspect).toHaveBeenCalledTimes(2)
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(filter).toHaveValue('Down')
  expect(screen.getByRole('region', { name: 'History of Movies' })).toBeVisible()
})

test('cancelling a pending root read aborts the request and discards a late answer', async () => {
  const user = userEvent.setup()
  const started = vi.fn<(signal: AbortSignal) => void>()
  let finish: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  server.use(http.post(endpoint, async ({ request }) => {
    started(request.signal)
    await pending
    return HttpResponse.json({ code: 'inspection_unavailable' }, { status: 404 })
  }, { once: true }))
  media()
  await user.click(await screen.findByRole('button', { name: 'Inspect files: Media' }))
  await waitFor(() => expect(started).toHaveBeenCalledOnce())
  expect(screen.getByRole('progressbar', { name: 'Reading file metadata…' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(started.mock.calls[0][0].aborted).toBe(true)
  await user.click(screen.getByRole('button', { name: 'Inspect files: Movies' }))
  finish!()
  expect(await screen.findByText('No files to show directly in this folder.')).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('a denied or unavailable folder can be retried; a partial result never offers a lossy path', async () => {
  const user = userEvent.setup()
  const [latest] = demo.retained(1)
  const target = { path: 'Downloads', scan_id: latest.id, scan_finished_at: latest.finished_at }
  const data = demo.inspectFiles(1, target)
  server.use(
    http.post(endpoint, () => HttpResponse.json({ code: 'inspection_denied' }, { status: 403 }), { once: true }),
    http.post(endpoint, () => HttpResponse.json({ code: 'inspection_unavailable' }, { status: 404 }), { once: true }),
    http.post(endpoint, () => HttpResponse.json({
      ...data, files: [{ ...data.files[0], name: 'old\\xff.mov', can_copy: false }], error_count: 2,
    })),
  )
  media('?path=Downloads')
  await user.click(await screen.findByRole('button', { name: 'Inspect files: Downloads' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Permission denied')
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('This folder is unavailable')
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText(/Partial results: 2 read errors/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Copy path: old\\xff.mov' })).toBeDisabled()
  expect(screen.getByText(/exact path cannot be copied/)).toBeVisible()
})

test('only the latest map since the last edit offers inspection, never the loose-files aggregate', async () => {
  const [latest, earlier] = demo.retained(1)
  const user = userEvent.setup()
  const page = media(`?scan=${earlier.id}`)
  await screen.findByRole('region', { name: 'Folders in Media' })
  expect(screen.queryByRole('button', { name: /^Inspect files/ })).not.toBeInTheDocument()
  await user.selectOptions(screen.getByLabelText('Scan'), '')
  await screen.findByRole('button', { name: 'Inspect files: Media' })
  expect(screen.queryByRole('button', { name: /Inspect files: Loose/ })).not.toBeInTheDocument()
  page.unmount()
  demo.update(1, { ...demo.get(1).directory, name: 'Edited' })
  media(`?scan=${latest.id}`)
  await screen.findByRole('region', { name: 'Folders in Edited' })
  expect(screen.queryByRole('button', { name: /^Inspect files/ })).not.toBeInTheDocument()
})
