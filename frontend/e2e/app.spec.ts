import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

// The real application with a synthetic sample tree (playwright.config.ts, scripts/smoke_server.py).

async function expectAccessible(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(results.violations.map(violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(' ')).join(', ')}`)).toEqual([])
}

function changeSampleTree(step: number): void {
  const python = process.env.E2E_PYTHON
  const root = process.env.E2E_SAMPLE_ROOT
  if (!python || !root) throw new Error('E2E_PYTHON and E2E_SAMPLE_ROOT are set by playwright.config.ts')
  execFileSync(python, [resolve('..', 'scripts', 'make_sample_tree.py'), root, '--mutate', String(step)])
}

test('add a directory, scan it, explore the treemap and see what changed', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Welcome to DiskSprawl' })).toBeVisible()
  await expectAccessible(page)

  await page.getByRole('main').getByRole('button', { name: 'Add a directory' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog.getByRole('heading', { name: 'Add a directory' })).toBeVisible()
  await dialog.getByRole('group', { name: 'Folders' }).getByRole('button', { name: 'storage' }).click()
  await dialog.getByRole('button', { name: /^Use .*\/storage$/ }).click()
  await dialog.getByLabel('Name').fill('Storage')
  await dialog.getByRole('button', { name: /^Advanced/ }).click()
  await dialog.getByText('Maximum', { exact: true }).click()
  await expect(dialog.getByRole('radio', { name: 'Maximum' })).toBeChecked()
  await expect(dialog.getByText(/^Next runs \(server time/)).toBeVisible()
  await expectAccessible(page)
  await dialog.getByRole('button', { name: 'Add directory' }).click()

  await expect(page).toHaveURL(/\/directories\/\d+$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Storage' })).toBeVisible()
  await expect(page.getByRole('main').getByText('Not scanned yet').first()).toBeVisible()
  await expect(page.getByRole('region', { name: 'Volume forecast' })).toContainText('at least 7 days of daily readings')
  const home = page.getByRole('navigation', { name: 'Directories' }).getByRole('link', { name: 'Home' })
  await home.press('Enter')
  await expect(page.getByRole('heading', { name: 'Server overview' })).toBeFocused()
  await expect(page.getByRole('article')).toContainText('Not scanned yet')
  await expect(page.getByText(/Changes need two comparable scans/)).toBeVisible()
  await page.getByRole('article').getByRole('link', { name: 'Storage' }).press('Enter')
  await page.getByRole('button', { name: 'Scan now' }).click()
  await expect(page.getByRole('main').getByText('Updated a few seconds ago')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('navigation', { name: 'Directories' }).getByRole('link', { name: /^Storage/ })).toContainText('Updated')

  // The scan's log, from the latest scans: its directory, its events and how it ended.
  const saving = page.waitForEvent('download')
  await page.getByRole('region', { name: 'Latest scans' }).getByRole('button', { name: /^Download the log of the scan of / }).first().click()
  const download = await saving
  expect(download.suggestedFilename()).toMatch(/^Storage_\d{4}-\d\d-\d\d_\d{4}\.log$/)
  const log = await readFile(await download.path(), 'utf8')
  expect(log).toMatch(/^DiskSprawl .+: scan \d+\nDirectory: Storage \(id \d+\)\n/)
  expect(log).toMatch(/ {2}Queued\n.+ {2}Started\n/)
  expect(log).toMatch(/ {2}Completed in .+\n {2}Size: .+\n {2}Files: /)

  const treemap = page.getByRole('group', { name: 'Treemap of Storage' })
  await expect(treemap.getByRole('button', { name: /^Backups \d/ })).toBeVisible()
  const path = page.getByRole('navigation', { name: 'Folder path' })
  await expect(path.getByRole('button', { name: /^Add to favorites/ })).toHaveCount(0)
  const recycle = page.getByRole('region', { name: 'Folders in Storage' }).getByRole('button', { name: 'Inspect files: #recycle' })
  await recycle.press('Enter')
  const files = page.getByRole('dialog', { name: 'Largest files' })
  await expect(files.getByRole('button', { name: 'Copy path: old-export.zip' })).toBeEnabled()
  await expect(files).toContainText('3 GiB')
  await expect(files).toContainText('/storage/#recycle')
  await expectAccessible(page)
  await page.keyboard.press('Escape')
  await expect(recycle).toBeFocused()
  await treemap.getByRole('button', { name: /^Media \d/ }).click()
  await expect(path.getByText('Media')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('group', { name: 'Treemap of Media' }).getByRole('button', { name: /^Series \d/ })).toBeVisible()
  await expectAccessible(page)
  const star = path.getByRole('button', { name: 'Add to favorites: Media' })
  const mapUrl = page.url()
  await expect(star).toHaveAttribute('aria-pressed', 'false')
  await star.click()
  await expect(page.getByRole('status').filter({ hasText: 'Added Media to Favorites on Home' })).toBeInViewport()
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await expect(page).toHaveURL(mapUrl)
  await expect(page.getByRole('region', { name: 'History', exact: true })).toBeVisible()
  await path.getByRole('button', { name: 'View folder history: Media' }).click()
  const mediaHistory = page.getByRole('region', { name: 'History of Media' })
  await expect(mediaHistory).toBeFocused()
  await expect(mediaHistory).toContainText('Only one size was recorded')
  await expect(mediaHistory.getByRole('button', { name: 'In favorites' })).toBeEnabled()
  await page.reload()
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await expect(mediaHistory.getByRole('button', { name: 'In favorites' })).toBeEnabled()
  await mediaHistory.getByRole('button', { name: 'Directory history' }).click()
  await path.getByRole('button', { name: 'Storage' }).click()

  changeSampleTree(1)
  await page.getByRole('button', { name: 'Scan now' }).click()
  const changes = page.getByRole('radio', { name: 'Changes' })
  await expect(changes).toBeEnabled({ timeout: 60_000 })
  await changes.click()
  await expect(page.getByText(/^From .+ to .+$/)).toBeVisible()
  // The earlier scan includes the recycle bin, but its absence doesn't prove deletion.
  await expect(page.getByRole('row', { name: /#recycle .*not in this scan/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Inspect files: #recycle' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Biggest changes' })).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: /^Media\/Series\/.+ new$/ }).first()).toBeVisible()
  await expectAccessible(page)
  await expect(page.getByRole('table').last().getByRole('row')).toHaveCount(3)
  await page.getByRole('button', { name: 'Favorites', exact: true }).click()
  const favorite = page.getByRole('region', { name: 'Favorites' }).getByRole('button', { name: /Media/ })
  await expect(favorite).toContainText(/\+[\d.]+\sGiB/)
  await favorite.click()
  await expect(mediaHistory.getByRole('slider')).toHaveAttribute('max', '1')
  await expectAccessible(page)
  await home.click()
  await page.getByRole('region', { name: 'Favorites' }).getByRole('link', { name: /^Media/ }).press('Enter')
  await expect(page).toHaveURL(/\/directories\/\d+\?path=Media#contents$/)
  await expect(page.getByRole('region', { name: 'Contents', exact: true })).toBeFocused()
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await page.goBack()
  const change = page.getByRole('region', { name: 'Directory changes' }).getByRole('link', { name: /Storage/ })
  await expect(change).toHaveAttribute('href', /\/directories\/\d+\?view=changes&scan=\d+&from=\d+$/)
  await change.click()
  await expect(changes).toBeChecked()
  await expect(page.getByText(/^From .+ to .+$/)).toBeVisible()
  await page.getByRole('region', { name: 'Latest scans' }).getByRole('button', { name: /^Pin scan from/ }).last().click()
  const reference = page.getByRole('dialog', { name: 'Pin scan' })
  await reference.getByLabel('Reference name').fill('Before the changes')
  await reference.getByRole('button', { name: 'Pin scan' }).click()
  await expect(reference).toBeHidden()
  await page.reload()
  await expect(page.getByRole('combobox', { name: 'Compare with' }).locator('option:checked')).toContainText('Before the changes')
  expect(errors).toEqual([])
})

test('settings explain every option, and the menu remembers being hidden', async ({ page, request, baseURL }) => {
  const added = await request.post('/api/directories', {
    data: { name: 'Backups', path: `${process.env.E2E_SAMPLE_ROOT}/Backups`, engine: 'native' },
    headers: { Origin: new URL(baseURL ?? '').origin, 'X-DiskSprawl-Request': '1' },
  })
  expect([201, 409]).toContain(added.status())
  await page.goto('/')
  await page.getByRole('button', { name: 'Settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await dialog.getByRole('button', { name: /^Edit / }).first().click()
  await dialog.getByRole('button', { name: /^Advanced/ }).click()
  const tip = dialog.getByRole('button', { name: 'About gdu' })
  await tip.hover()
  await expect(page.getByRole('tooltip')).toContainText('8 threads at most')
  await expectAccessible(page)
  await dialog.getByRole('tab', { name: 'General' }).click()
  await expect(dialog.getByLabel('Detailed scans kept per directory', { exact: true })).toHaveValue('30')
  await expect(dialog.getByRole('switch', { name: 'Keep weekly scans' })).not.toBeChecked()
  await expect(dialog.getByRole('switch', { name: 'Keep monthly scans' })).not.toBeChecked()
  // The language is chosen in the top bar only.
  await expect(dialog.getByLabel('Language', { exact: true })).toHaveCount(0)
  await expectAccessible(page)
  await dialog.getByRole('button', { name: 'Close' }).click()

  const toggle = page.getByRole('button', { name: 'Show or hide the directories' })
  await toggle.click()
  await expect(page.getByRole('navigation', { name: 'Directories' })).toBeHidden()
  await page.reload()
  await expect(page.getByRole('navigation', { name: 'Directories' })).toBeHidden()
  await page.getByRole('button', { name: 'Show or hide the directories' }).click()
  await expect(page.getByRole('navigation', { name: 'Directories' })).toBeVisible()
})

test('unread notes wait for settings, not for the menu or a version check', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('disksprawl_sidebar_hidden', '1'))
  await page.route('**/api/whats-new', route => route.fulfill({ json: { seen: [] } }), { times: 1 })
  await page.goto('/?settings=general')
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const news = page.getByRole('dialog', { name: "What's new" })
  await expect(settings).toBeVisible()
  await expect(news).toHaveCount(0)
  await settings.getByRole('button', { name: 'Close' }).click()
  await expect(news).toContainText('Local build, not checked for updates')
  await expect(news.locator('[data-status]')).toHaveCSS('background-color', 'rgb(150, 148, 157)')
  const saved = page.waitForResponse('**/api/whats-new/seen')
  await page.keyboard.press('Escape')
  expect((await saved).ok()).toBe(true)
  await expect(news).toBeHidden()

  await page.route('**/api/version/status', route => route.fulfill({
    json: { version: '20261115', status: 'available', latest: '20261115.02' },
  }))
  await page.reload()
  await page.getByRole('button', { name: /Show or hide the directories/ }).click()
  const version = page.getByRole('button', { name: /Version 20261115 · Available: 20261115.02/ })
  await expect(version.locator('[data-status]')).toHaveCSS('background-color', 'rgb(229, 122, 21)')
  await version.click()
  await expect(news).toContainText('Everything that has changed, by month.')
})

test.describe('in a Spanish browser', () => {
  test.use({ locale: 'es-ES' })

  test('the interface is in English until Spanish is chosen; the browser keeps the language and the theme', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible()
    await page.getByRole('button', { name: 'Language: English' }).click()
    await page.getByRole('menuitemradio', { name: 'Español' }).click()
    await expect(page.getByRole('button', { name: 'Ajustes' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')
    await page.getByRole('button', { name: 'Tema: Automático (sistema)' }).click()
    await page.getByRole('menuitemradio', { name: 'Oscuro' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(20, 23, 28)')
    await page.getByRole('button', { name: 'Ajustes' }).click()
    const dialog = page.getByRole('dialog', { name: 'Ajustes' })
    await dialog.getByRole('tab', { name: 'Apariencia' }).click()
    await dialog.getByText('Bosque', { exact: true }).click()
    await expect(dialog.getByRole('radio', { name: 'Bosque' })).toBeChecked()
    await dialog.getByRole('button', { name: 'Cerrar' }).click()
    await expectAccessible(page)

    await page.reload()
    await expect(page.getByRole('button', { name: 'Tema: Oscuro' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')

    // The theme is in place before the application's code runs: here, without it at all.
    await page.route(/\/assets\/index-[\w-]+\.js$/, route => route.abort())
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('html')).toHaveAttribute('data-palette', 'forest')
    expect(await page.evaluate(() => ({
      background: getComputedStyle(document.body).backgroundColor,
      scheme: getComputedStyle(document.documentElement).colorScheme,
      browserColor: document.querySelector('meta[name="theme-color"][data-theme="dark"]')?.getAttribute('media'),
    }))).toEqual({ background: 'rgb(16, 27, 21)', scheme: 'dark', browserColor: 'all' })
    await expect(page.getByRole('button', { name: 'Ajustes' })).toHaveCount(0)
  })
})

test('on a very wide screen the page fills the window, without scrolling sideways', async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 })
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  const layout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    main: document.querySelector('main')?.getBoundingClientRect().right,
  }))
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth)
  expect(layout.main).toBeCloseTo(layout.clientWidth, 0)
  await expectAccessible(page)
})
