import AxeBuilder from '@axe-core/playwright'
import { expect, test as base, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { en } from '../src/i18n/locales/en'
import { es } from '../src/i18n/locales/es'
import type { Dictionary, Messages } from '../src/i18n/types'
import { NOW } from '../src/test/clock'

type Texts = Messages<Dictionary>

// The public demo (playwright.demo.config.ts): the static build with its in-browser API. Besides
// each test's checks, nothing may go wrong unnoticed: no /api request may reach the static host,
// no API answer may be a server error (the catch-all's 501 included) and no console error may happen.

const UNHANDLED_PREFIX = '[demo] Unhandled API request:'

interface Problems {
  escaped: string[]
  serverErrors: string[]
  errors: string[]
}

const test = base.extend<{ problems: Problems }>({
  problems: [async ({ page }, use) => {
    const problems: Problems = { escaped: [], serverErrors: [], errors: [] }
    page.on('pageerror', error => problems.errors.push(`uncaught: ${error.message}`))
    page.on('console', message => {
      if (message.type() !== 'error') return
      const text = message.text()
      if (!text.startsWith('Failed to load resource') || text.startsWith(UNHANDLED_PREFIX)) problems.errors.push(text)
    })
    page.on('response', response => {
      if (!new URL(response.url()).pathname.startsWith('/api/')) return
      const label = `${response.request().method()} ${new URL(response.url()).pathname} → ${response.status()}`
      if (!response.fromServiceWorker()) problems.escaped.push(label)
      if (response.status() >= 500) problems.serverErrors.push(label)
    })
    await use(problems)
    expect(problems.escaped, 'API requests that reached the static host').toEqual([])
    expect(problems.serverErrors, 'API answers with a server error').toEqual([])
    expect(problems.errors, 'uncaught errors and console errors').toEqual([])
  }, { auto: true }],
})

async function expectAccessible(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(results.violations.map(violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(' ')).join(', ')}`)).toEqual([])
}

/** A message with its one placeholder filled, such as "Language: {language}". */
function fill(template: string, value: string): string {
  return template.replace(/\{\w+\}/, value)
}

/** Whether a CSS color is dark: below the midpoint in every channel. */
function isDark(color: string): boolean {
  const channels = color.match(/\d+(\.\d+)?/g)?.slice(0, 3).map(Number) ?? []
  return channels.length === 3 && channels.every(channel => channel < 128)
}

async function enter(page: Page, path = '/', messages: Texts = en): Promise<void> {
  const response = await page.goto(path)
  if (response) expect(response.status()).toBe(200)
  const welcome = page.getByRole('dialog', { name: messages.demo.welcome.title })
  await expect(welcome.or(page.getByRole('button', { name: messages.demo.banner.guide })).first()).toBeVisible()
  if (await welcome.isVisible()) await welcome.getByRole('button', { name: messages.demo.welcome.explore }).click()
  await expect(welcome).toBeHidden()
}

test('opens with the welcome dialog, the banner and the static host\'s security headers', async ({ page }) => {
  const response = await page.goto('/')
  expect(response?.headers()['content-security-policy']).toContain("worker-src 'self'")
  expect(response?.headers()['x-frame-options']).toBe('DENY')
  await expect(page).toHaveTitle(/DiskSprawl/)
  await expect(page.getByRole('dialog', { name: en.demo.welcome.title })).toContainText(en.demo.welcome.data)
  await expectAccessible(page)
  await page.getByRole('button', { name: en.demo.welcome.explore }).click()
  await expect(page.getByRole('complementary', { name: en.demo.banner.label })).toContainText(en.demo.banner.text)
  await expect(page).toHaveURL(/\/$/)
  await expect(page.getByRole('heading', { name: en.dashboard.title })).toBeVisible()
  await page.getByRole('article', { name: /Media.*Photos/ }).getByRole('link', { name: 'Media' }).click()
  await expect(page).toHaveURL(/\/directories\/1$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Media' })).toBeVisible()
  // Media is scanned daily at 03:00: how long ago depends on the time of day.
  await expect(page.getByRole('main').getByText(/^Updated (a few seconds ago|\d+ (seconds?|minutes?|hours?) ago|yesterday)$/)).toBeVisible()
})

for (const [language, messages] of [['en', en], ['es', es]] as [string, Texts][]) {
  test(`every screen works and is accessible (${language})`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('disksprawl_language', value), language)
    await enter(page, '/', messages)
    const nav = page.getByRole('navigation', { name: messages.sidebar.label })
    const home = nav.getByRole('link', { name: messages.sidebar.home })
    await expect(home).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('article')).toHaveCount(3)
    await expect(page.getByRole('article', { name: /Media.*Photos/ })).toContainText(messages.dashboard.forecast.split('{')[0])
    await expect(page.getByRole('article', { name: 'Backups' })).toContainText(messages.cards.level.critical)
    const issues = page.getByRole('region', { name: messages.dashboard.attention })
    await expect(issues).toContainText(messages.directory.attempt.failed.withData.split('{')[0].trim())
    await expect(issues).toContainText(messages.dashboard.partial.one.split('{')[0].trim())
    const favorites = page.getByRole('region', { name: messages.folderHistory.favorites })
    await expect(favorites.getByRole('link', { name: /^Movies/ })).toHaveAttribute('href', '/directories/1?path=Movies#contents')
    await expect(favorites.getByRole('link', { name: fill(messages.folderHistory.viewPath, 'Documents › Projects') }))
      .toHaveAttribute('href', '/directories/4?historyPath=Projects#history')
    const changes = page.getByRole('region', { name: messages.dashboard.changes })
    await expect(changes).not.toContainText('Backups')
    const documents = changes.getByRole('link', { name: /Documents/ })
    await expect(documents).toContainText(messages.sidebar.attempt.failed)
    await expectAccessible(page)
    await documents.press('Enter')
    await expect(page).toHaveURL(/\/directories\/4\?view=changes&scan=\d+&from=\d+$/)
    await expect(page.getByRole('radio', { name: messages.treemap.changes })).toBeChecked()
    await page.goBack()
    await expect(page.getByRole('heading', { name: messages.dashboard.title })).toBeVisible()
    await issues.getByRole('link', { name: /^Documents/ }).click()
    await expect(page.getByRole('button', { name: messages.directory.review })).toBeVisible()
    await home.press('Enter')
    await expect(page.getByRole('heading', { name: messages.dashboard.title })).toBeFocused()
    for (const name of ['Media', 'Photos', 'Backups', 'Documents']) {
      await nav.getByRole('link', { name: new RegExp(`^${name}`) }).click()
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
      await expect(page.getByRole('heading', { name: messages.history.title })).toBeVisible()
      const forecast = page.getByRole('region', { name: messages.history.forecast.title })
      if (name === 'Media' || name === 'Photos') {
        await expect(forecast).toContainText(messages.history.forecast.status.steady)
        await expect(forecast.locator('time')).toHaveCount(2)
      } else if (name === 'Backups') {
        await expect(forecast).toContainText(messages.history.forecast.status.not_growing)
        await expect(forecast.locator('time')).toHaveCount(0)
      }
      await expectAccessible(page)
    }
    await expect(page.getByRole('main')).toContainText(messages.directory.attempt.failed.withData.split('{')[0].trim())

    await nav.getByRole('link', { name: /^Media/ }).click()
    await page.getByRole('radio', { name: messages.treemap.changes }).click()
    await expect(page.getByRole('heading', { name: messages.treemap.biggest })).toBeVisible()
    const map = page.getByRole('group', { name: fill(messages.treemap.label, 'Media') })
    await expect(map.getByRole('button', { name: /^Movies / }).getByText('+31 GiB')).toBeVisible()
    await expectAccessible(page)
    await page.getByRole('button', { name: messages.treemap.bars, exact: true }).click()
    await expect(page.getByRole('group', { name: messages.treemap.impact })).toBeVisible()
    await expectAccessible(page)
    await page.getByRole('button', { name: messages.treemap.map, exact: true }).click()
    await expect(map).toBeVisible()

    await page.getByRole('button', { name: messages.shell.settings }).click()
    const dialog = page.getByRole('dialog', { name: messages.settings.title })
    await expectAccessible(page)
    await dialog.getByRole('button', { name: new RegExp(`^${messages.common.edit}`) }).first().click()
    await dialog.getByRole('button', { name: new RegExp(`^${messages.form.advanced}`) }).click()
    await expect(dialog.getByRole('radio', { name: /gdu/ })).toBeChecked()
    await expectAccessible(page)
    await dialog.getByRole('tab', { name: messages.settings.tabs.general }).click()
    await expectAccessible(page)
    await dialog.getByRole('tab', { name: messages.settings.tabs.appearance }).click()
    await expect(dialog.getByRole('radio', { name: messages.appearance.palettes.classic })).toBeChecked()
    await expectAccessible(page)
    // Rules can be edited locally, but the demo never offers device registration.
    await dialog.getByRole('tab', { name: messages.settings.tabs.notifications }).click()
    await expect(dialog).toContainText(messages.notifications.unavailable.demo)
    await expect(dialog.getByRole('switch', { name: messages.notifications.device })).toHaveCount(0)
    await expect(dialog.getByRole('region', { name: messages.growth.preview })).toContainText('31 GiB')
    await expectAccessible(page)
  })

  test(`retention shows named comparisons and summary-only scans (${language})`, async ({ page }) => {
    if (language === 'es') await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(value => localStorage.setItem('disksprawl_language', value), language)
    await enter(page, '/?settings=general', messages)
    const settings = page.getByRole('dialog', { name: messages.settings.title })
    const text = messages.retention
    await expect(settings.getByRole('spinbutton', { name: text.weeks })).toHaveValue('13')
    await expect(settings.getByRole('spinbutton', { name: text.months })).toHaveValue('12')
    await expect(settings).toContainText(messages.demo.referenceName)
    await settings.getByRole('link', { name: text.compare }).press('Enter')
    const compare = page.getByRole('combobox', { name: messages.treemap.compareWith })
    await expect(compare.locator('option:checked')).toContainText(messages.demo.referenceName)
    await expect(page.getByRole('radio', { name: messages.treemap.changes })).toBeChecked()
    const scans = page.getByRole('region', { name: messages.history.recent })
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: messages.history.more }).click()
    await expect(scans.getByText(messages.history.summaryOnly).first()).toBeVisible()
    await page.getByRole('button', { name: text.pins }).click()
    const pins = page.getByRole('region', { name: text.pins })
    await pins.getByRole('button', { name: fill(text.editName, messages.demo.referenceName) }).click()
    const edit = page.getByRole('dialog', { name: text.edit })
    await edit.getByRole('button', { name: text.unpin }).click()
    const warning = page.getByRole('alertdialog')
    await expect(warning).toContainText(text.loss.one)
    await expectAccessible(page)
    await warning.getByRole('button', { name: messages.common.cancel }).click()
    await edit.getByRole('button', { name: messages.common.cancel }).click()
    await expect(pins).toContainText(messages.demo.referenceName)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  test(`folder history opens the right map and keeps favorites across directories (${language})`, async ({ page }) => {
    // Its first reading must not fall on a weekly or monthly representative.
    await page.clock.setSystemTime(NOW)
    const phone = language === 'es'
    if (phone) await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(value => localStorage.setItem('disksprawl_language', value), language)
    await enter(page, '/directories/1', messages)
    const text = messages.folderHistory
    if (phone) await page.getByRole('button', { name: messages.treemap.list, exact: true }).click()
    const source = phone
      ? page.getByRole('region', { name: fill(messages.treemap.tableCaption, 'Media') })
      : page.getByRole('group', { name: fill(messages.treemap.label, 'Media') })
    await source.getByRole('button', { name: fill(text.viewPath, 'Movies'), exact: true }).press('Enter')
    const history = page.getByRole('region', { name: fill(text.title, 'Movies') })
    await expect(history).toBeFocused()
    await expect(history).toContainText('Media › Movies')
    await expect(history).toContainText('+116 GiB')
    const slider = history.getByRole('slider')
    await slider.press('Home')
    await expect(history).toContainText(text.noMap)
    await slider.press('Enter')
    await expect(page).not.toHaveURL(/[?&]scan=/)
    await expectAccessible(page)
    await slider.press('End')
    await slider.press('ArrowLeft')
    await slider.press('Enter')
    await expect(page).toHaveURL(/[?&]scan=\d+/)
    await expect(page.getByRole('navigation', { name: messages.treemap.breadcrumbs })).toContainText('Movies')
    await expect(page.getByRole('group', { name: fill(messages.treemap.label, 'Movies') })).toBeVisible()
    await expect(page.getByRole('region', { name: messages.treemap.title, exact: true })).toBeFocused()
    const star = page.getByRole('button', { name: fill(text.followPath, 'Movies') })
    await expect(star).toBeInViewport()
    await expect(star).toHaveAttribute('aria-pressed', 'true')
    const toast = page.getByRole('status').filter({ hasText: fill(text.followed, 'Movies') })
    await expect(toast).toHaveCount(0)
    await history.getByRole('button', { name: text.following }).click()
    await history.getByRole('button', { name: text.unfollow, exact: true }).click()
    await expect(history.getByRole('button', { name: text.follow })).toBeEnabled()
    await expect(star).toHaveAttribute('aria-pressed', 'false')
    const mapUrl = page.url()
    await star.press('Enter')
    await expect(toast).toBeInViewport()
    await expect(star).toBeFocused()
    await expect(star).toHaveAttribute('aria-pressed', 'true')
    await expect(page).toHaveURL(mapUrl)
    await expect(history.getByRole('button', { name: text.following })).toBeEnabled()
    await expectAccessible(page)
    await expect(toast).toBeHidden()
    const year = history.getByRole('radio', { name: fill(messages.history.days.other, '365') })
    await year.click()
    await expect(year).toBeChecked()
    const favorites = history.getByRole('region', { name: text.favorites })
    await favorites.getByRole('button', { name: /Projects/ }).click()
    await expect(page.getByRole('region', { name: fill(text.title, 'Projects') })).toBeFocused()
    await expect(page.getByRole('radio', { name: fill(messages.history.days.other, '365') })).toBeChecked()
    await expect(page).not.toHaveURL(/[?&]scan=/)
    await expectAccessible(page)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.getByRole('button', { name: text.back }).click()
    await expect(page.getByRole('region', { name: messages.history.title, exact: true })).toBeFocused()
    await expect(page.getByRole('region', { name: messages.history.forecast.title })).toBeVisible()
  })

  test(`opening a folder and going back keeps the view controls and inspection in place (${language})`, async ({ page }) => {
    if (language === 'es') await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(value => localStorage.setItem('disksprawl_language', value), language)
    await enter(page, '/directories/1', messages)
    const header = page.getByRole('navigation', { name: messages.treemap.breadcrumbs })
    const size = page.getByRole('radio', { name: messages.treemap.size, exact: true })
    const changes = page.getByRole('radio', { name: messages.treemap.changes, exact: true })
    const positions = async (path: string) => {
      const inspect = header.getByRole('button', { name: fill(messages.inspection.openPath, path), exact: true })
      await expect(inspect).toBeInViewport()
      return Promise.all([size, changes, inspect].map(button => button.boundingBox()))
    }
    const map = page.getByRole('group', { name: fill(messages.treemap.label, 'Media') })
    const series = map.getByRole('button', { name: /^Series / })
    await expect(changes).toBeEnabled()
    await series.scrollIntoViewIfNeeded()
    const root = await positions('Media')
    await series.click()
    await expect(header.getByRole('button', { name: fill(messages.folderHistory.viewPath, 'Series') })).toBeVisible()
    expect(await positions('Series')).toEqual(root)
    await header.getByRole('button', { name: messages.treemap.up, exact: true }).click()
    expect(await positions('Media')).toEqual(root)
  })

  test(`live file inspection preserves the map and pages without rereading (${language})`, async ({ page }) => {
    const phone = language === 'es'
    if (phone) await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(value => localStorage.setItem('disksprawl_language', value), language)
    await enter(page, '/directories/1', messages)
    const text = messages.inspection
    if (phone) await page.getByRole('button', { name: messages.treemap.list, exact: true }).click()
    const source = phone
      ? page.getByRole('region', { name: fill(messages.treemap.tableCaption, 'Media') })
      : page.getByRole('group', { name: fill(messages.treemap.label, 'Media') })
    const movies = source.getByRole('button', { name: fill(text.openPath, 'Movies'), exact: true })
    await movies.press('Enter')
    const dialog = page.getByRole('dialog', { name: text.title })
    await expect(dialog).toContainText(text.empty)
    await page.keyboard.press('Escape')
    await expect(movies).toBeFocused()

    await enter(page, '/directories/2?path=Inbox', messages)
    const url = page.url()
    const reads: string[] = []
    page.on('request', request => {
      if (request.url().endsWith('/inspect-files')) reads.push(request.url())
    })
    const inspect = page.getByRole('button', { name: fill(text.openPath, 'Inbox'), exact: true })
    await inspect.press('Enter')
    await expect(dialog.getByRole('rowheader')).toHaveCount(5)
    await expect(dialog).toContainText('/data/photos/Inbox')
    await expect(dialog).toContainText(text.live)
    await expect(dialog.getByRole('radio', { name: '20' })).toBeChecked()
    await dialog.getByRole('radio', { name: '100' }).click()
    await dialog.getByRole('button', { name: text.next }).click()
    await expect(dialog.getByRole('status')).toHaveText(/6–10 .* 100 /)
    expect(reads).toHaveLength(1)
    expect(await dialog.evaluate(element => element.scrollWidth <= window.innerWidth)).toBe(true)
    await expectAccessible(page)
    await dialog.getByRole('button', { name: text.refresh }).click()
    await expect(dialog).toContainText('1–5')
    expect(reads).toHaveLength(2)
    await dialog.getByRole('button', { name: messages.common.close }).click()
    await expect(inspect).toBeFocused()
    await expect(page).toHaveURL(url)
  })

  test(`folder alerts preview, edit and open the exact comparison without sending (${language})`, async ({ page }) => {
    if (language === 'es') await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(value => localStorage.setItem('disksprawl_language', value), language)
    const requests: string[] = []
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/push')) requests.push(request.url())
    })
    await enter(page, '/?settings=notifications', messages)
    const labels = messages.growth
    const dialog = page.getByRole('dialog', { name: messages.settings.title })
    const preview = dialog.getByRole('region', { name: labels.preview })
    const saved = dialog.getByRole('region', { name: labels.rules })
    await expect(preview).toContainText(`${fill(labels.grew, 'Movies')} 31 GiB`)
    await expect(preview.locator('time')).toHaveCount(2)
    await expect(preview).toContainText(fill(labels.limit, '25 GiB'))
    await expect(saved).toContainText(labels.status.incomplete)
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    const save = dialog.getByRole('button', { name: labels.save })
    await save.click()
    const name = 'Media › Movies'
    await saved.getByRole('button', { name: fill(labels.edit, name) }).click()
    const amount = dialog.getByRole('spinbutton', { name: labels.amount })
    await expect(amount).toHaveValue('25')
    await amount.fill('31')
    await expect(preview).toContainText(labels.status.within)
    await amount.fill('2')
    await dialog.getByRole('combobox', { name: labels.unit }).selectOption('%')
    await dialog.getByRole('combobox', { name: labels.period }).selectOption('week')
    await expect(preview.locator('time')).toHaveCount(2)
    await save.click()
    await expect(saved).toContainText(fill(labels.summary.week, language === 'es' ? '2 %' : '2%'))
    const toggle = saved.getByRole('switch', { name: fill(labels.toggle, name) })
    await toggle.press('Space')
    await expect(toggle).not.toBeChecked()
    await saved.getByRole('button', { name: fill(labels.delete, name) }).click()
    await saved.getByRole('button', { name: messages.common.delete, exact: true }).click()
    await expect(saved).not.toContainText(name)
    await preview.getByRole('link', { name: messages.directory.viewChanges }).click()
    await expect(page).toHaveURL(/\/directories\/1\?scan=\d+&view=changes&from=\d+&folder=\d+#contents$/)
    await expect(page.getByRole('navigation', { name: messages.treemap.breadcrumbs })).toContainText('Movies')
    await expect(page.getByRole('button', { name: fill(messages.folderHistory.followPath, 'Movies') })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('radio', { name: messages.treemap.changes })).toBeChecked()
    await expect(page.getByText(messages.treemap.net, { exact: false })).toContainText('+31 GiB')
    expect(requests).toEqual([])
  })
}

test('a favorite on a phone keeps the explorer in place and links back to the nested folder from Home', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await enter(page, '/directories/1?path=Series')
  await page.getByRole('button', { name: en.treemap.list, exact: true }).click()
  await page.getByRole('region', { name: 'Folders in Series' }).getByRole('button', { name: 'Signal and Noise', exact: true }).click()
  const header = page.getByRole('navigation', { name: en.treemap.breadcrumbs })
  const star = header.getByRole('button', { name: 'Add to favorites: Series/Signal and Noise' })
  await expect(star).toBeEnabled()
  await expect(star).toBeInViewport()
  const position = await page.evaluate(() => window.scrollY)
  await star.click()
  const toast = page.getByRole('status').filter({ hasText: fill(en.folderHistory.followed, 'Signal and Noise') })
  await expect(toast).toBeInViewport()
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  expect(await page.evaluate(() => window.scrollY)).toBe(position)
  await expect(page.getByRole('region', { name: 'Folders in Series/Signal and Noise' })).toBeVisible()
  const button = await star.boundingBox()
  const notice = await toast.boundingBox()
  if (!button || !notice) throw new Error('Missing star or notification')
  expect(notice.y >= button.y + button.height || notice.y + notice.height <= button.y).toBe(true)
  await expectAccessible(page)
  await star.click()
  await expect(header.getByRole('button', { name: 'Cancel' })).toBeFocused()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(star).toBeFocused()
  await header.getByRole('button', { name: 'View folder history: Series/Signal and Noise' }).click()
  const history = page.getByRole('region', { name: 'History of Signal and Noise' })
  await expect(history).toBeFocused()

  const home = page.getByRole('banner').getByRole('link', { name: 'DiskSprawl' })
  await home.click()
  const favorites = page.getByRole('region', { name: en.folderHistory.favorites })
  const shortcut = favorites.getByRole('link', { name: /^Signal and Noise/ })
  await expect(shortcut).toContainText('Media › Series')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await expectAccessible(page)
  await shortcut.click()
  await expect(page).toHaveURL(/\/directories\/1\?path=Series%2FSignal\+and\+Noise#contents$/)
  await expect(page.getByRole('region', { name: en.treemap.title, exact: true })).toBeFocused()
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await page.goBack()
  await favorites.getByRole('link', { name: 'View folder history: Media › Series/Signal and Noise' }).click()
  await expect(history).toBeFocused()
  await history.getByRole('button', { name: en.folderHistory.following }).click()
  await history.getByRole('button', { name: en.folderHistory.unfollow, exact: true }).click()
  await expect(history.getByRole('button', { name: en.folderHistory.follow, exact: true })).toBeEnabled()
  await home.click()
  await expect(favorites.getByRole('link', { name: /^Movies/ })).toBeVisible()
  await expect(shortcut).toHaveCount(0)
})

test('legacy explorer URLs and volume history links reach the intended section', async ({ page }) => {
  await enter(page, '/?view=changes&path=Series')
  await expect(page).toHaveURL(/\/directories\/1\?view=changes&path=Series$/)
  await expect(page.getByRole('radio', { name: en.treemap.changes })).toBeChecked()
  await expect(page.getByRole('navigation', { name: en.treemap.breadcrumbs })).toContainText('Series')
  await page.getByRole('link', { name: en.sidebar.home }).click()
  await page.getByRole('region', { name: en.dashboard.attention }).getByRole('link', { name: /Backups.*Critical/ }).click()
  await expect(page).toHaveURL(/\/directories\/3#history$/)
  await expect(page.getByRole('group', { name: 'Treemap of Backups' }).getByRole('button').first()).toBeVisible()
  await expect(page.getByRole('region', { name: en.history.title, exact: true })).toBeFocused()
  await expect(page.getByRole('heading', { name: en.history.title })).toBeInViewport()
})

test('Home follows running and queued scans through completion without starting another', async ({ page }) => {
  const start = Date.now()
  await page.clock.setFixedTime(start)
  const requests: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/scan')) requests.push(new URL(request.url()).pathname)
  })
  await enter(page, '/directories/2')
  const nav = page.getByRole('navigation', { name: en.sidebar.label })
  await page.getByRole('button', { name: en.directory.scanNow }).click()
  await expect(page.getByRole('region', { name: en.progress.label })).toBeVisible()
  await nav.getByRole('link', { name: /^Media/ }).click()
  await page.getByRole('button', { name: en.directory.scanNow }).click()
  await expect(page.getByRole('region', { name: en.progress.label })).toContainText('Queued')
  await nav.getByRole('link', { name: en.sidebar.home }).click()
  const activity = page.getByRole('region', { name: en.dashboard.activity })
  await expect(activity.getByRole('progressbar', { name: /Photos/ })).toBeVisible()
  await expect(activity).toContainText('Queued: 1st in line')
  const comparison = page.getByRole('region', { name: en.dashboard.changes }).getByRole('link', { name: /Photos/ })
  const previous = await comparison.getAttribute('href')
  await page.clock.setFixedTime(start + 16_000)
  await expect(activity).toContainText(en.dashboard.idle)
  await expect(comparison).toHaveAttribute('href', /view=changes/)
  await expect(comparison).not.toHaveAttribute('href', previous ?? '')
  expect(requests).toEqual(['/api/directories/2/scan', '/api/directories/1/scan'])
})

test('"Scan now" shows the progress and then the new data', async ({ page }) => {
  await enter(page, '/directories/2')
  await page.getByRole('button', { name: 'Scan now' }).click()
  const progress = page.getByRole('region', { name: en.progress.label })
  await expect(progress).toBeVisible()
  await expect(progress.getByRole('progressbar')).toBeVisible()
  await expect(progress).toContainText(/\d+% done/)
  await expect(page.getByRole('navigation', { name: en.sidebar.label }).getByRole('link', { name: /^Photos/ })).toContainText(/Scanning/)
  await expect(progress).toBeHidden({ timeout: 20_000 })
  await expect(page.getByRole('main').getByText('Updated a few seconds ago')).toBeVisible()
  await expect(page.getByRole('status').filter({ hasText: /Scan finished/ })).toBeVisible()
  await page.getByRole('button', { name: en.directory.viewChanges }).click()
  await expect(page.getByRole('group', { name: 'Treemap of Photos' })).toContainText('→')
})

test('the comparison updates its language in place and locates even a change in the current folder', async ({ page }) => {
  await enter(page, '/directories/1?view=changes')
  const map = page.getByRole('group', { name: /Treemap/ })
  await expect(map).toContainText(en.treemap.unchanged)
  await page.getByRole('button', { name: 'Language: English' }).click()
  await page.getByRole('menuitemradio', { name: 'Español' }).click()
  await expect(map).toContainText(es.treemap.unchanged)
  await expect(map).not.toContainText(en.treemap.unchanged)
  const folders = page.getByRole('region', { name: 'Carpetas de Media' })
  await page.getByRole('searchbox', { name: es.treemap.filter }).fill('Movies')
  await expect(folders.getByRole('row', { name: /^Downloads/ })).toHaveCount(0)
  await page.getByRole('button', { name: fill(es.treemap.locatePath, 'Downloads') }).click()
  await expect(folders.getByRole('row', { name: /^Downloads/ })).toBeFocused()
  await page.getByRole('button', { name: fill(es.treemap.locatePath, 'Series/Blue Hour/Season 04') }).click()
  await expect(page.getByRole('row', { name: /^Season 04/ })).toBeFocused()
})

test('the add form keeps edits across tabs, asks before discarding and can queue the first scan', async ({ page }) => {
  await enter(page)
  await page.getByRole('navigation', { name: en.sidebar.label }).getByRole('button', { name: en.sidebar.add }).click()
  const dialog = page.getByRole('dialog', { name: en.settings.title })
  await dialog.getByRole('group', { name: en.picker.label }).getByRole('button', { name: 'downloads' }).click()
  await dialog.getByRole('button', { name: 'Use /data/downloads' }).click()
  await dialog.getByRole('tab', { name: en.settings.tabs.appearance }).click()
  await dialog.getByText(en.appearance.palettes.plum, { exact: true }).click()
  await dialog.getByRole('tab', { name: en.settings.tabs.general }).click()
  await dialog.getByRole('tab', { name: en.settings.tabs.directories }).click()
  await expect(dialog.getByLabel(en.form.name, { exact: true })).toHaveValue('downloads')
  await dialog.getByRole('button', { name: en.common.close }).click()
  const confirm = page.getByRole('alertdialog', { name: en.settings.discardTitle })
  await expect(confirm).toBeVisible()
  await expectAccessible(page)
  await confirm.getByRole('button', { name: en.settings.stay }).click()
  await dialog.getByRole('button', { name: en.form.addAndScan }).click()
  await expect(page.getByRole('heading', { name: 'downloads', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: en.progress.label })).toBeVisible()
})

test('the history opens an earlier scan in the treemap, from its date or from the size chart', async ({ page }) => {
  await enter(page, '/directories/1')
  const scans = page.getByRole('region', { name: en.history.recent })
  const dates = scans.getByRole('button', { name: new RegExp(`\\(${en.history.openHint}\\)$`) })
  const earlier = page.getByRole('status').filter({ hasText: en.treemap.pastScan.split('{')[0].trim() })
  const scan = page.getByRole('combobox', { name: new RegExp(`^${en.treemap.scan}\\b`) })
  await expect(dates.first()).toBeVisible()
  await expect(earlier).toHaveCount(0)

  // The scan before the latest one, from its date: the page goes up to its treemap.
  await dates.nth(1).click()
  await expect(earlier).toBeVisible()
  await expect(page).toHaveURL(/[?&]scan=\d+/)
  await expect(page.getByRole('heading', { name: en.treemap.title })).toBeInViewport()
  await expect(scan).not.toHaveValue('')
  await expect(page.getByRole('group', { name: 'Treemap of Media' }).getByRole('button').first()).toBeVisible()
  await expect(dates.nth(1)).toHaveAttribute('aria-current', 'true')
  await expectAccessible(page)
  // Its changes are those since the scan before it.
  await page.getByRole('radio', { name: en.treemap.changes }).click()
  await expect(page.getByRole('heading', { name: en.treemap.biggest })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Folders in Media' }).getByRole('columnheader', { name: en.treemap.columns.size, exact: true })).toBeVisible()
  await earlier.getByRole('button', { name: en.treemap.showLatest }).click()
  await expect(earlier).toHaveCount(0)
  await expect(page).not.toHaveURL(/[?&]scan=/)
  await expect(scan).toHaveValue('')

  // A point of the size chart: over 30 days every scan of Media keeps its folders.
  const month = page.getByRole('radio', { name: '30 days' })
  await month.click()
  await expect(month).toBeChecked()
  const chart = page.getByRole('img', { name: new RegExp(`^${en.history.size}:`) })
  await chart.scrollIntoViewIfNeeded()
  const box = await chart.boundingBox()
  if (!box) throw new Error('the size chart has no box')
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2)
  await expect(page.getByText(en.history.pointOpen)).toBeVisible()
  await expectAccessible(page)
  await page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2)
  await expect(earlier).toBeVisible()
  await expect(page).toHaveURL(/[?&]scan=\d+/)
  await expect(page.getByRole('heading', { name: en.treemap.title })).toBeInViewport()
})

test('each scan downloads its log, from the latest scans and from the errors of the last one', async ({ page }) => {
  await enter(page, '/directories/3')
  const scans = page.getByRole('region', { name: en.history.recent })
  await expect(scans.getByRole('columnheader', { name: en.history.columns.log })).toBeVisible()
  let saving = page.waitForEvent('download')
  await scans.getByRole('button', { name: new RegExp(`^${en.history.logOf.split('{')[0]}`) }).first().click()
  let file = await saving
  expect(file.suggestedFilename()).toMatch(/^Backups_\d{4}-\d\d-\d\d_\d{4}\.log$/)
  const text = await readFile(await file.path(), 'utf8')
  expect(text).toMatch(/^DiskSprawl demo: scan \d+\nDirectory: Backups \(id 3\)\nFolder: \/data\/backups\n/)
  expect(text).toMatch(/\n\S+ \S+ {2}Completed in .+\n {2}Size: /)
  await expectAccessible(page)

  await page.getByText(/^Completed with \d+ errors?$/).click()
  saving = page.waitForEvent('download')
  await page.getByRole('button', { name: en.directory.errorsLog }).click()
  file = await saving
  expect(await readFile(await file.path(), 'utf8')).toContain('  Error: /data/backups/server/databases/postgres-data: read error\n')
})

test('a directory can be added, edited and deleted', async ({ page }) => {
  await enter(page, '/?settings=new')
  const dialog = page.getByRole('dialog', { name: en.settings.title })
  await dialog.getByRole('group', { name: en.picker.label }).getByRole('button', { name: 'vm-images' }).click()
  await dialog.getByRole('button', { name: fill(en.picker.choose, '/data/vm-images') }).click()
  await dialog.getByRole('button', { name: en.form.addSubmit }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'vm-images' })).toBeVisible()
  await expect(page.getByText(en.directory.emptyTitle).first()).toBeVisible()
  await page.getByRole('button', { name: 'Scan now' }).click()
  await expect(page.getByRole('main').getByText('Updated a few seconds ago')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: en.shell.settings }).click()
  await dialog.getByRole('button', { name: 'Edit vm-images' }).click()
  await dialog.getByRole('button', { name: en.form.removeDirectory }).click()
  await dialog.getByRole('button', { name: en.form.deleteSubmit }).click()
  await expect(page.getByRole('navigation', { name: en.sidebar.label }).getByRole('link', { name: /vm-images/ })).toHaveCount(0)
})

test('compact screens show the two largest folders, keep the list order and expose scan details', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await enter(page, '/directories/1')
  const map = page.getByRole('group', { name: 'Treemap of Media' })
  const banner = page.getByRole('complementary', { name: en.demo.banner.label })
  const top = (await banner.boundingBox())?.y
  if (!top) throw new Error('missing demo banner')
  for (const name of [/^Series /, /^Movies /]) {
    const tile = map.getByRole('button', { name })
    await expect(tile).toBeInViewport({ ratio: 1 })
    const box = await tile.boundingBox()
    expect(box && box.y + box.height).toBeLessThanOrEqual(top)
  }
  await page.getByRole('button', { name: en.treemap.list, exact: true }).click()
  const sort = page.getByLabel(en.treemap.sort)
  await sort.selectOption('change')
  await page.getByRole('button', { name: en.treemap.map, exact: true }).click()
  await page.getByRole('button', { name: en.treemap.list, exact: true }).click()
  await expect(sort).toHaveValue('change')
  const scans = page.getByRole('region', { name: en.history.recent })
  const row = scans.getByRole('row').nth(1)
  await row.getByRole('button', { name: /^Scan details/ }).click()
  await expect(row.getByRole('button', { name: /^Download the log/ })).toBeVisible()
  await page.setViewportSize({ width: 835, height: 844 })
  await expect(page.getByRole('navigation', { name: en.sidebar.label })).toBeHidden()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(835)
  await expectAccessible(page)
})

test('the version stays below the scrolling menu and opens the archive on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 })
  await enter(page)
  const version = page.getByRole('button', { name: /Up to date · View what's new/ })
  const nav = page.getByRole('navigation', { name: en.sidebar.label })
  await expect(nav.getByRole('link', { name: /^Documents/ })).toBeVisible()
  await expect(version).toBeInViewport({ ratio: 1 })
  await expect(version.locator('[data-status]')).toHaveCSS('background-color', 'rgb(35, 148, 86)')
  const box = await version.boundingBox()
  const banner = await page.getByRole('complementary', { name: en.demo.banner.label }).boundingBox()
  if (!box || !banner) throw new Error('missing version or banner')
  expect(box.y + box.height).toBeCloseTo(banner.y, 0)
  expect(await nav.evaluate(element => {
    element.scrollTop = element.scrollHeight
    return element.scrollTop
  })).toBeGreaterThan(0)
  expect(await version.boundingBox()).toEqual(box)

  await page.setViewportSize({ width: 390, height: 600 })
  await expect(version).toBeHidden()
  const toggle = page.getByRole('button', { name: en.shell.toggleMenu })
  await toggle.click()
  await expect(version).toBeInViewport({ ratio: 1 })
  await version.press('Enter')
  const dialog = page.getByRole('dialog', { name: en.whatsNew.title })
  await expect(dialog).toContainText(en.whatsNew.allIntro)
  await expect(dialog).toContainText(en.whatsNew.current)
  await expectAccessible(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(toggle).toBeFocused()
})

test('on a phone the menu covers the page and closes after choosing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await enter(page)
  await expect(page.getByRole('heading', { name: en.dashboard.increases })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await expectAccessible(page)
  const nav = page.getByRole('navigation', { name: en.sidebar.label })
  await expect(nav).toBeHidden()
  const toggle = page.getByRole('button', { name: en.shell.toggleMenu })
  await toggle.click()
  await expect(page.getByRole('dialog', { name: en.sidebar.label })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(toggle).toBeFocused()
  await toggle.click()
  await nav.getByRole('link', { name: /^Media/ }).click()
  await expect(nav).toBeHidden()
  await toggle.click()
  await nav.getByRole('link', { name: /^Backups/ }).click()
  await expect(nav).toBeHidden()
  await expect(page.getByRole('heading', { level: 1, name: 'Backups' })).toBeVisible()
  await expectAccessible(page)
  await toggle.click()
  await nav.getByRole('link', { name: en.sidebar.home }).press('Enter')
  await expect(nav).toBeHidden()
  await expect(page.getByRole('heading', { name: en.dashboard.title })).toBeVisible()

  // The language and theme menus fit in the bar, next to the settings.
  const bar = page.getByRole('banner')
  const theme = bar.getByRole('button', { name: fill(en.shell.theme, en.shell.themes.auto) })
  for (const button of [bar.getByRole('button', { name: fill(en.shell.language, 'English') }), theme,
    bar.getByRole('button', { name: en.shell.settings })]) {
    await expect(button).toBeInViewport({ ratio: 1 })
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await theme.click()
  await expectAccessible(page)
  await page.getByRole('menuitemradio', { name: en.shell.themes.dark }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})

test('the five palette previews match the open Size map in light and dark mode', async ({ page }) => {
  await enter(page, '/directories/1')
  const dialog = page.getByRole('dialog', { name: en.settings.title })
  const map = page.getByRole('group', { name: 'Treemap of Media' })
  const series = map.getByRole('button', { name: /^Series / })
  for (const mode of ['light', 'dark'] as const) {
    if (mode === 'dark') await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: mode })
    const fills = new Set<string>()
    const backgrounds = new Set<string>()
    for (const [id, name] of Object.entries(en.appearance.palettes)) {
      await page.getByRole('button', { name: en.shell.settings }).click()
      await dialog.getByRole('tab', { name: en.settings.tabs.appearance }).click()
      const option = dialog.locator('label').filter({ has: page.getByRole('radio', { name }) })
      await option.click()
      await expect(page.locator('html')).toHaveAttribute('data-palette', id)
      expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      const fill = await option.locator('rect').first().evaluate(el => getComputedStyle(el).fill)
      const background = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim())
      await expect(page.locator(`meta[name="theme-color"][data-theme="${mode}"]`)).toHaveAttribute('content', background)
      await dialog.getByRole('button', { name: en.common.close }).click()
      await expect(series).toHaveCSS('background-color', fill)
      fills.add(fill)
      backgrounds.add(background)
    }
    expect(fills.size).toBe(5)
    expect(backgrounds.size).toBe(5)
    await expectAccessible(page)
  }
})

test('a different palette keeps the comparison and its change colors', async ({ page }) => {
  await enter(page, '/directories/1?view=changes')
  const map = page.getByRole('group', { name: 'Treemap of Media' })
  const movie = map.getByRole('button', { name: /^Movies / })
  const color = await movie.evaluate(el => getComputedStyle(el).backgroundColor)
  const comparison = page.url()
  await page.getByRole('button', { name: en.shell.settings }).click()
  const dialog = page.getByRole('dialog', { name: en.settings.title })
  await dialog.getByRole('tab', { name: en.settings.tabs.appearance }).click()
  await dialog.getByText(en.appearance.palettes.lagoon, { exact: true }).click()
  await dialog.getByRole('button', { name: en.common.close }).click()
  await expect(page).toHaveURL(comparison)
  await expect(page.locator('html')).toHaveAttribute('data-palette', 'lagoon')
  await expect(movie).toHaveCSS('background-color', color)
})

test.describe('in a Spanish browser', () => {
  test.use({ locale: 'es-ES' })

  test('the demo is in English until Spanish is chosen, and the browser keeps the language and the theme', async ({ page }) => {
    await enter(page)
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await page.getByRole('button', { name: fill(en.shell.language, 'English') }).click()
    await page.getByRole('menuitemradio', { name: 'Español' }).click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'es')
    await expect(page.getByRole('heading', { name: es.dashboard.title })).toBeVisible()
    await page.getByRole('article', { name: /Media.*Photos/ }).getByRole('link', { name: 'Media' }).click()
    await expect(page.getByRole('heading', { name: es.history.title })).toBeVisible()

    // The system is light (playwright.demo.config.ts); the dark theme is chosen.
    await page.getByRole('button', { name: fill(es.shell.theme, es.shell.themes.auto) }).click()
    await expect(page.getByRole('menuitemradio', { name: es.shell.themes.auto })).toBeChecked()
    await expectAccessible(page)
    await page.getByRole('menuitemradio', { name: es.shell.themes.dark }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    const tile = page.getByRole('group', { name: /Media/ }).getByRole('button').first()
    await expect(tile).toBeVisible()
    const colors = await page.evaluate(() => ({
      page: getComputedStyle(document.body).backgroundColor,
      scheme: getComputedStyle(document.documentElement).colorScheme,
    }))
    expect(isDark(colors.page), colors.page).toBe(true)
    expect(colors.scheme).toBe('dark')
    const tileColor = await tile.evaluate(element => getComputedStyle(element).backgroundColor)
    expect(isDark(tileColor), tileColor).toBe(true)
    await expectAccessible(page)

    await page.reload()
    await expect(page.getByRole('button', { name: es.demo.banner.guide })).toBeVisible()
    await expect(page.getByRole('dialog', { name: es.demo.welcome.title })).toHaveCount(0)
    await page.getByRole('button', { name: es.demo.banner.guide }).click()
    await page.getByRole('button', { name: es.demo.welcome.backups }).click()
    await expect(page.getByRole('heading', { name: 'Backups', exact: true })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expectAccessible(page)
  })
})

test('wide screens: the page fills the window, without scrolling sideways', async ({ page }) => {
  for (const width of [1920, 2560, 3440]) {
    await page.setViewportSize({ width, height: 1440 })
    await enter(page, '/directories/1')
    const treemap = page.getByRole('group', { name: 'Treemap of Media' })
    await expect(treemap.getByRole('button').first()).toBeVisible()
    await expect(page.getByRole('heading', { name: en.history.recent })).toBeVisible()
    const layout = await page.evaluate(() => {
      const box = (selector: string) => {
        const rect = document.querySelector(selector)?.getBoundingClientRect()
        return rect ? { left: rect.left, right: rect.right, width: rect.width } : null
      }
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        menu: box('#directory-list'),
        main: box('main'),
        treemap: box('[role="group"][aria-label^="Treemap"]'),
        table: box('[role="region"][aria-label^="Folders"]'),
        charts: box('figure'),
        scans: box('[role="region"][aria-labelledby="history-recent"]'),
      }
    })
    expect(layout.scrollWidth, `${width}: horizontal scrolling`).toBeLessThanOrEqual(layout.clientWidth)
    // The content takes everything right of the menu: no maximum width.
    expect(layout.main?.left).toBeCloseTo(layout.menu?.right ?? -1, 0)
    expect(layout.main?.right).toBeCloseTo(layout.clientWidth, 0)
    // The treemap grows with the window, with its table beside it, and the latest scans beside the charts.
    expect(layout.treemap?.width ?? 0).toBeGreaterThan(0.6 * (layout.main?.width ?? 0))
    expect(layout.table?.left ?? 0).toBeGreaterThan(layout.treemap?.right ?? Infinity)
    expect(layout.scans?.left ?? 0).toBeGreaterThan(layout.charts?.right ?? Infinity)
  }
  await page.getByRole('radio', { name: en.treemap.changes }).click()
  await expect(page.getByRole('heading', { name: en.treemap.biggest })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  await expectAccessible(page)
})
