import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { http, HttpResponse } from 'msw'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Shell } from '../components/Shell'
import { demoStore } from '../demo/handlers'
import { setLanguage } from '../i18n'
import { renderWithProviders, resetApi, server } from '../test/render'
import { NOTES } from './notes'

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
beforeEach(() => { resetApi() })
afterEach(() => {
  server.resetHandlers()
  vi.restoreAllMocks()
  localStorage.removeItem('disksprawl_sidebar_hidden')
})
afterAll(() => server.close())

const ids = NOTES.map(note => note.id)

describe('what\'s new', () => {
  test('a new install has nothing to catch up on: every note is marked as read, none is shown', async () => {
    renderWithProviders(<Shell />)
    await waitFor(() => expect(demoStore().whatsNew().seen).toEqual(ids.toSorted()))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  test('opens only unread notes even with the sidebar hidden and saves them on dismissal', async () => {
    localStorage.setItem('disksprawl_sidebar_hidden', '1')
    demoStore().markWhatsNewSeen({ ids: ids.slice(1) })
    renderWithProviders(<Shell />)
    const dialog = await screen.findByRole('dialog', { name: "What's new" })
    expect(dialog).toHaveTextContent(NOTES[0].en.title)
    expect(dialog).not.toHaveTextContent(NOTES[1].en.title)
    expect(demoStore().whatsNew().seen).not.toContain(ids[0])
    await userEvent.click(screen.getByRole('button', { name: 'Got it!' }))
    await waitFor(() => expect(demoStore().whatsNew().seen).toEqual(ids.toSorted()))
    await userEvent.click(screen.getByRole('button', { name: /Show or hide the directories/ }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /Up to date · View what's new/ })).toBeVisible()
  })

  test('the installed version opens the full monthly archive and takes focus back', async () => {
    demoStore().markWhatsNewSeen({ ids })
    renderWithProviders(<Shell />)
    const button = await screen.findByRole('button', { name: /^Version \d{8} · Up to date · View what's new$/ })
    expect(button).toHaveAttribute('aria-haspopup', 'dialog')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await userEvent.click(button)
    const dialog = await screen.findByRole('dialog', { name: "What's new" })
    expect(dialog).toHaveTextContent('November 2026')
    expect(dialog).toHaveTextContent(NOTES[0].en.title)
    expect(dialog).toHaveTextContent(NOTES[NOTES.length - 1].en.title)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(button).toHaveFocus())
  })

  test('announces the available version even when there are no unread notes', async () => {
    setLanguage('es')
    demoStore().markWhatsNewSeen({ ids })
    server.use(http.get('/api/version/status', () => HttpResponse.json({
      version: '20261115', status: 'available', latest: '20261115.02',
    })))
    renderWithProviders(<Shell />)
    const button = await screen.findByRole('button', { name: 'Versión 20261115 · Disponible: 20261115.02 · Ver novedades' })
    expect(button).toHaveTextContent(/^Versión 20261115$/)
    await userEvent.click(button)
    expect(await screen.findByRole('dialog', { name: 'Novedades' })).toHaveTextContent('Disponible: 20261115.02')
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(button).toHaveAttribute('title', 'Disponible: 20261115.02 · Ver novedades')
  })

  test('the archive and installed tag remain available during and after a failed check', async () => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    server.use(
      http.get('/api/version', () => HttpResponse.json({ version: '20261115', build_date: '' })),
      http.get('/api/version/status', async () => { await pending; return HttpResponse.error() }),
    )
    renderWithProviders(<Shell />)
    await userEvent.click(await screen.findByRole('button', { name: /Version 20261115 · Checking for updates/ }))
    const dialog = await screen.findByRole('dialog', { name: "What's new" })
    expect(dialog).toHaveTextContent(NOTES[0].en.title)
    finish()
    await waitFor(() => expect(dialog).toHaveTextContent('Version 20261115 · Could not check the latest version'))
  })

  test('keeps working when the answer cannot be saved', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    demoStore().markWhatsNewSeen({ ids: ids.slice(1) })
    server.use(http.post('/api/whats-new/seen', () => HttpResponse.json({ code: 'internal_error' }, { status: 500 })))
    renderWithProviders(<Shell />)
    await screen.findByRole('dialog')
    await userEvent.click(screen.getByRole('button', { name: 'Got it!' }))
    await waitFor(() => expect(warning).toHaveBeenCalledWith(expect.stringMatching(/could not be saved/)))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
