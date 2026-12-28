import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { DemoStore } from '../demo/store'
import { AppearanceSettings } from './AppearanceSettings'
import { DirectoryForm } from './DirectoryForm'
import { GeneralSettings } from './GeneralSettings'
import { GrowthRules } from './GrowthRules'
import { Login } from './Login'
import { Preferences } from './Preferences'
import { Shell } from './Shell'
import { renderWithProviders, resetApi, server } from '../test/render'

let demo: DemoStore

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
beforeEach(() => { demo = resetApi() })
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

describe('the general settings', () => {
  test('the calendar windows are independent and validate their enabled lengths', async () => {
    const off = { ...demo.settings, keep_weeks: 0, keep_months: 0 }
    demo.saveSettings(off, demo.previewSettings(off).confirmation)
    const user = userEvent.setup()
    renderWithProviders(<GeneralSettings />)
    const weekly = await screen.findByRole('switch', { name: 'Keep weekly scans' })
    const monthly = screen.getByRole('switch', { name: 'Keep monthly scans' })
    expect(weekly).not.toBeChecked()
    expect(monthly).not.toBeChecked()
    await user.click(weekly)
    const weeks = screen.getByRole('spinbutton', { name: /^Weeks/ })
    expect(weeks).toHaveValue(13)
    await user.clear(weeks)
    await user.type(weeks, '521')
    expect(weeks).toBeInvalid()
    await user.click(weekly)
    await user.click(monthly)
    expect(screen.getByRole('spinbutton', { name: /^Months/ })).toHaveValue(12)
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Settings saved.')).toBeVisible()
    expect(demo.settings).toMatchObject({ keep_weeks: 0, keep_months: 12 })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  test('losses require confirmation and another pin refreshes the warning instead of saving', async () => {
    const user = userEvent.setup()
    const proposed = { ...demo.settings, keep_scans: 1 }
    const { count } = demo.previewSettings(proposed)
    const [, before] = demo.retained(1)
    renderWithProviders(<GeneralSettings />)
    const recent = await screen.findByLabelText('Detailed scans kept per directory')
    await user.clear(recent)
    await user.type(recent, '1')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const warning = await screen.findByRole('alertdialog', { name: 'Discard folder details?' })
    expect(warning).toHaveTextContent(`${count} scans will permanently lose`)
    await user.click(within(warning).getByRole('button', { name: 'Cancel' }))
    expect(demo.settings.keep_scans).toBe(30)
    expect(demo.scan(before.id).has_detail).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const confirm = await screen.findByRole('button', { name: 'Discard detail and save' })
    demo.pin(before.id, { name: 'Another reference' })
    await user.click(confirm)
    expect(await screen.findByText(/The affected scans changed/)).toBeVisible()
    expect(screen.getByRole('alertdialog')).toHaveTextContent(`${count - 1} scans will permanently lose`)
    expect(demo.settings.keep_scans).toBe(30)
    await user.click(screen.getByRole('button', { name: 'Discard detail and save' }))
    expect(await screen.findByText('Settings saved.')).toBeVisible()
    expect(demo.settings.keep_scans).toBe(1)
    expect(demo.scan(before.id).pin_name).toBe('Another reference')
  })

  test('choose how many days scan logs are kept, from 1 to 3650', async () => {
    const user = userEvent.setup()
    renderWithProviders(<GeneralSettings />)
    const days = await screen.findByLabelText('Days scan logs are kept')
    expect(days).toHaveValue(30)
    expect(days).toHaveAttribute('min', '1')
    expect(days).toHaveAttribute('max', '3650')
    expect(screen.getByRole('button', { name: 'About Days scan logs are kept' })).toHaveAccessibleDescription(/every folder it could not read/)
    await user.clear(days)
    await user.type(days, '7')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Settings saved.')).toBeInTheDocument()
    expect(demo.settings.scan_log_days).toBe(7)
    await user.type(days, '1')
    expect(screen.queryByText('Settings saved.')).not.toBeInTheDocument()
    expect(screen.getByText('Unsaved changes')).toBeVisible()
  })
})

describe('folder alert rules', () => {
  test('pick a stored subfolder, validate the amount and open a size alert without a baseline', async () => {
    const user = userEvent.setup()
    renderWithProviders(<GrowthRules />)
    const folder = await screen.findByRole('combobox', { name: 'Folder' })
    await user.selectOptions(folder, await screen.findByRole('option', { name: 'Series' }))
    await user.selectOptions(folder, await screen.findByRole('option', { name: 'Series › Blue Hour' }))
    const amount = screen.getByRole('spinbutton', { name: 'Amount' })
    const save = screen.getByRole('button', { name: 'Save rule' })
    await user.clear(amount)
    await user.type(amount, '0')
    expect(amount).toBeInvalid()
    expect(save).toBeDisabled()
    await user.clear(amount)
    await user.type(amount, '1')
    const unit = screen.getByRole('combobox', { name: 'Unit' })
    await user.selectOptions(unit, '%')
    await user.selectOptions(screen.getByLabelText('Alert me if it'), 'size')
    expect(unit).toHaveValue('GiB')
    expect(screen.queryByRole('option', { name: '%' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Period')).not.toBeInTheDocument()
    const link = await screen.findByRole('link', { name: 'View scan' })
    expect(link).toHaveAttribute('href', expect.stringMatching(/^\/directories\/1\?scan=\d+&folder=\d+#contents$/))
    await user.click(save)
    expect(await screen.findByText('Size exceeds 1 GiB')).toBeVisible()
    const item = demo.growthRules().at(-1)
    expect(item?.rule).toMatchObject({ path: 'Series/Blue Hour', period: null, unit: 'GiB', amount: 1 })
  })
})

describe('the directory form', () => {
  test('new directories start with the defaults, and every option explains itself', async () => {
    renderWithProviders(<DirectoryForm id={null} onDone={() => {}} onDeleted={() => {}} />)
    expect(await screen.findByRole('heading', { name: 'Add a directory' })).toBeInTheDocument()
    expect(screen.getByLabelText('Schedule')).toHaveValue('daily')
    expect(screen.queryByRole('radio', { name: /Native/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /^Advanced/ }))
    expect(await screen.findByRole('radio', { name: /Native/ })).toBeChecked()
    expect(screen.getByLabelText('Threads')).toHaveValue(2)
    expect(screen.getByRole('radio', { name: 'Balanced' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Apparent size' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Low priority' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Stay on one file system' })).toBeChecked()
    expect(within(screen.getByRole('list', { name: 'Excluded patterns' })).getAllByRole('listitem').map(item => item.textContent))
      .toEqual(['#snapshot', '.snapshot', '.zfs'])
    for (const name of ['Native', 'du', 'ncdu', 'gdu', 'Threads', 'Maximum', 'Balanced', 'Gentle', 'Low priority', 'Apparent size',
      'Space on disk', 'Stay on one file system', 'Exclusions', 'Schedule']) {
      expect(screen.getByRole('button', { name: `About ${name}` })).toHaveAccessibleDescription(/\w/)
    }
    expect(screen.getByRole('button', { name: 'About gdu' })).toHaveAccessibleDescription(/8 threads at most/)
  })

  test('threads follow the engine: one for du, eight at most for gdu', async () => {
    const user = userEvent.setup()
    renderWithProviders(<DirectoryForm id={null} onDone={() => {}} onDeleted={() => {}} />)
    await user.click(screen.getByRole('button', { name: /^Advanced/ }))
    await user.click(await screen.findByRole('radio', { name: /^du/ }))
    expect(screen.getByLabelText('Threads')).toBeDisabled()
    expect(screen.getByLabelText('Threads')).toHaveValue(1)
    expect(screen.getByText('du always reads with one thread.')).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: /^gdu/ }))
    expect(screen.getByLabelText('Threads')).toBeEnabled()
    expect(screen.getByLabelText('Threads')).toHaveAttribute('max', '8')
  })

  test('the schedule shows the next runs, and a custom cron is validated', async () => {
    const user = userEvent.setup()
    renderWithProviders(<DirectoryForm id={null} onDone={() => {}} onDeleted={() => {}} />)
    expect(await screen.findByText(/^Next runs \(server time/)).toBeInTheDocument()
    expect(screen.getAllByRole('listitem').some(item => /16 Nov 2026/.test(item.textContent ?? ''))).toBe(true)
    await user.click(screen.getByRole('switch', { name: 'Scheduled scans active' }))
    expect(screen.getByText(/Schedule paused/)).toBeVisible()
    expect(screen.queryByText(/^Next runs/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('switch', { name: 'Scheduled scans active' }))
    await user.selectOptions(screen.getByLabelText('Schedule'), 'custom')
    const cron = screen.getByLabelText('Cron expression')
    await user.clear(cron)
    await user.type(cron, '61 * * * *')
    expect(await screen.findByText(/Invalid cron expression/)).toBeInTheDocument()
  })

  test('saves through the folder picker and reports field errors', async () => {
    const user = userEvent.setup()
    const saved: number[] = []
    renderWithProviders(<DirectoryForm id={null} onDone={id => { if (id !== null) saved.push(id) }} onDeleted={() => {}} />)
    await user.click(await screen.findByRole('button', { name: /downloads/ }))
    await user.click(await screen.findByRole('button', { name: 'Use /data/downloads' }))
    expect(screen.getByLabelText('Folder')).toHaveValue('/data/downloads')
    expect(screen.getByLabelText('Name')).toHaveValue('downloads')
    await user.click(screen.getByRole('button', { name: /^Advanced/ }))
    await user.type(screen.getByLabelText('Exclusions'), '*.tmp')
    expect(screen.getByRole('button', { name: 'Add directory' })).toBeDisabled()
    await user.keyboard('{Enter}')
    await user.click(screen.getByRole('button', { name: 'Add directory' }))
    await waitFor(() => expect(saved).toEqual([5]))
    expect(demo.get(5).directory.excludes).toContain('*.tmp')

    const directoryPath = screen.getByLabelText('Folder')
    await user.clear(directoryPath)
    await user.type(directoryPath, '/data/media')
    await user.click(screen.getByRole('button', { name: 'Add directory' }))
    expect(await screen.findByText('This folder has already been added.', { selector: '.field-error' })).toBeInTheDocument()
  })
})

describe('the directory menu', () => {
  test('hides and shows, and remembers it', async () => {
    const user = userEvent.setup()
    renderWithProviders(<Shell />)
    const toggle = screen.getByRole('button', { name: 'Show or hide the directories' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(await screen.findByRole('link', { name: /^Media/ })).toBeVisible()
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(localStorage.getItem('disksprawl_sidebar_hidden')).toBe('1')
    await user.click(toggle)
    expect(localStorage.getItem('disksprawl_sidebar_hidden')).toBe('0')
  })

  test('shows each directory with its volume, freshness and problems', async () => {
    renderWithProviders(<Shell />)
    const media = await screen.findByRole('link', { name: /^Media/ })
    expect(media).toHaveTextContent(/Updated \d+ hr\.? ago/)
    const volumes = screen.getByRole('region', { name: 'Volumes' })
    expect(within(volumes).getAllByRole('progressbar')).toHaveLength(3)
    expect(within(volumes).getByRole('link', { name: /Media.*Photos/ })).toHaveTextContent('Warning')
    expect(within(volumes).getByRole('link', { name: /Backups/ })).toHaveTextContent('Critical')
    expect(screen.getByRole('link', { name: /^Documents/ })).toHaveTextContent('Last scan failed')
    expect(screen.getByRole('button', { name: 'Add a directory' })).toBeVisible()
  })

  test('invites to add a directory when there is none', async () => {
    server.use(http.get('/api/directories', () => HttpResponse.json({ items: [] })))
    renderWithProviders(<Shell />)
    expect(await screen.findByText('No directories yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add a directory' })).toBeInTheDocument()
  })
})

describe('appearance settings', () => {
  afterEach(() => vi.restoreAllMocks())

  test('the keyboard selects a palette and both mode controls stay in sync', async () => {
    const user = userEvent.setup()
    renderWithProviders(<><Preferences /><AppearanceSettings /></>)
    const palettes = within(screen.getByRole('radiogroup', { name: 'Color palette' }))
    const classic = palettes.getByRole('radio', { name: 'Classic' })
    expect(classic).toBeChecked()
    await user.click(classic)
    await user.keyboard('{ArrowRight}')
    expect(palettes.getByRole('radio', { name: 'Forest' })).toBeChecked()
    expect(localStorage.getItem('disksprawl_palette')).toBe('forest')
    await user.click(screen.getByRole('radio', { name: 'Dark' }))
    await user.click(screen.getByRole('button', { name: 'Theme: Dark' }))
    await user.click(screen.getByRole('menuitemradio', { name: 'Automatic (system)' }))
    expect(screen.getByRole('radio', { name: 'Automatic (system)' })).toBeChecked()
    expect(document.documentElement.dataset).toMatchObject({ palette: 'forest', theme: 'light' })
  })

  test('a failed write leaves the palette active and warns until that preference is saved', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AppearanceSettings />)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new DOMException('Full', 'QuotaExceededError') })
    await user.click(screen.getByRole('radio', { name: 'Lagoon' }))
    expect(document.documentElement.dataset.palette).toBe('lagoon')
    expect(screen.getByRole('alert')).toHaveTextContent('could not save')
    await user.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(screen.getByRole('alert')).toBeVisible()
    await user.click(screen.getByRole('radio', { name: 'Plum' }))
    expect(localStorage.getItem('disksprawl_palette')).toBe('plum')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('the top bar', () => {
  test('its menus change the language and the theme, and this browser keeps them', async () => {
    const user = userEvent.setup()
    // A Spanish browser gets English until Spanish is chosen.
    Object.defineProperty(navigator, 'languages', { configurable: true, get: () => ['es-ES', 'es'] })
    renderWithProviders(<Shell />)
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Language: English' }))
    expect(screen.getByRole('menuitemradio', { name: 'English' })).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('menuitemradio', { name: 'Español' }))
    expect(await screen.findByRole('button', { name: 'Ajustes' })).toBeInTheDocument()
    expect(document.documentElement.lang).toBe('es')
    expect(localStorage.getItem('disksprawl_language')).toBe('es')

    await user.click(screen.getByRole('button', { name: 'Tema: Automático (sistema)' }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['Claro', 'Oscuro', 'Automático (sistema)'])
    await user.click(screen.getByRole('menuitemradio', { name: 'Oscuro' }))
    expect(screen.getByRole('button', { name: 'Tema: Oscuro' })).toBeInTheDocument()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem('disksprawl_theme')).toBe('dark')
  })

  test('the sign-in page has the same menus', () => {
    renderWithProviders(<Login />)
    expect(screen.getByRole('button', { name: 'Language: English' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Theme: Automatic (system)' })).toBeInTheDocument()
  })
})
