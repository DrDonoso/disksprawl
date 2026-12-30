import { Suspense, useEffect, useState, type ReactNode } from 'react'
import { Link, Outlet, useLocation, useSearchParams } from 'react-router'
import { Dialog, Modal, ModalOverlay } from 'react-aria-components'
import { api, queryClient } from '../api/client'
import { useAuthStatus, useDirectories, useSettings } from '../api/hooks'
import { useI18n } from '../i18n'
import { volumeSummary, type VolumeSummary } from '../lib/dashboard'
import { useMediaQuery } from '../lib/hooks'
import { useWhatsNewDialog } from '../whatsNew/WhatsNew'
import { Icon } from './Icon'
import { Preferences } from './Preferences'
import { isSettingsTab, SettingsDialog, type SettingsTarget } from './SettingsDialog'
import { Sidebar } from './Sidebar'
import styles from './Shell.module.css'

const COMPACT = '(max-width: 1020px)'
const SIDEBAR_KEY = 'disksprawl_sidebar_hidden'

export interface ShellData {
  directories: ReturnType<typeof useDirectories>
  config: ReturnType<typeof useSettings>
  volumes: VolumeSummary[]
}

function storedHidden(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === '1'
  } catch {
    return false
  }
}

/** `?settings=<tab>|new|<id>` opens the settings dialog (links and back button work). */
export function useSettingsTarget(): [SettingsTarget | null, (target: SettingsTarget | null) => void] {
  const [params, setParams] = useSearchParams()
  const raw = params.get('settings')
  const target: SettingsTarget | null = isSettingsTab(raw) || raw === 'new'
    ? raw
    : raw && /^\d+$/.test(raw) ? Number(raw) : null
  const open = (next: SettingsTarget | null) => setParams(previous => {
    const copy = new URLSearchParams(previous)
    if (next === null) copy.delete('settings')
    else copy.set('settings', String(next))
    return copy
  }, { preventScrollReset: true })
  return [target, open]
}

export function Shell({ banner }: { banner?: ReactNode }) {
  const { t } = useI18n()
  const auth = useAuthStatus()
  const directories = useDirectories()
  const config = useSettings()
  const items = directories.data?.items ?? []
  const volumes = volumeSummary(items)
  const compact = useMediaQuery(COMPACT)
  const location = useLocation()
  const [hidden, setHidden] = useState(storedHidden)
  const [overlayOpen, setOverlayOpen] = useState(false)
  const [settings, openSettings] = useSettingsTarget()
  const news = useWhatsNewDialog({ busy: settings !== null || overlayOpen, closeMenu: () => setOverlayOpen(false) })
  const visible = compact ? overlayOpen : !hidden
  const issues = items.filter(item => item.last_attempt || item.last_scan?.error_count).length
    + volumes.filter(volume => volume.capacity.percent >= (config.data?.warn_percent ?? 80)).length
  const menuLabel = !visible && issues ? `${t('shell.toggleMenu')} · ${t('sidebar.issues', { count: issues })}` : t('shell.toggleMenu')

  useEffect(() => setOverlayOpen(false), [location.pathname, compact])

  function toggle() {
    if (compact) {
      setOverlayOpen(open => !open)
      return
    }
    const next = !hidden
    setHidden(next)
    try {
      localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0')
    } catch {
      console.warn('The sidebar preference could not be stored.')
    }
  }

  async function signOut() {
    await api('/auth/logout', 'POST').catch(() => undefined)
    queryClient.clear()
    queryClient.setQueryData(['auth'], { enabled: true, authenticated: false })
  }

  const menu = <>
    <Sidebar data={directories.data?.items} volumes={volumes} settings={config.data} error={directories.error}
      onSelect={() => setOverlayOpen(false)} onAdd={() => { setOverlayOpen(false); openSettings('new') }} />
    {news.button}
  </>

  return <div className={styles.app}>
    <a className="skip-link" href="#content">{t('shell.skipToContent')}</a>
    <header className={styles.topbar}>
      <button type="button" className={`icon-button ${styles.menu}`} aria-controls={compact && !visible ? undefined : 'directory-list'} aria-expanded={visible}
        aria-label={menuLabel} title={menuLabel} onClick={toggle}>
        <Icon name="menu" />
        {!visible && issues > 0 && <span className={styles.badge}>{issues}</span>}
      </button>
      <Link to="/" className={styles.brand}>
        <img src="/icon.svg" alt="" width={26} height={26} />
        <span>DiskSprawl</span>
      </Link>
      <div className={styles.actions}>
        <Preferences />
        <button type="button" className="icon-button" aria-label={t('settings.tabs.notifications')} title={t('settings.tabs.notifications')}
          onClick={() => openSettings('notifications')}>
          <Icon name="bell" />
        </button>
        <button type="button" className="icon-button" aria-label={t('shell.settings')} title={t('shell.settings')}
          onClick={() => openSettings('directories')}>
          <Icon name="settings" />
        </button>
        {auth.data?.enabled && <button type="button" className="icon-button" aria-label={t('shell.signOut')}
          title={t('shell.signOut')} onClick={() => void signOut()}>
          <Icon name="logout" />
        </button>}
      </div>
    </header>
    {compact
      ? <ModalOverlay isOpen={visible} isDismissable onOpenChange={setOverlayOpen} className={styles.backdrop}>
        <Modal className={styles.overlay}>
          <Dialog id="directory-list" aria-label={t('sidebar.label')} className={styles.drawer}>
            <button type="button" className={`icon-button ${styles.close}`} aria-label={t('common.close')} onClick={() => setOverlayOpen(false)}>
              <Icon name="close" />
            </button>
            {menu}
          </Dialog>
        </Modal>
      </ModalOverlay>
      : <aside id="directory-list" className={`${styles.sidebar} ${visible ? '' : styles.closed}`}
        aria-label={t('sidebar.label')} inert={!visible} aria-hidden={!visible}>{menu}</aside>}
    <div className={`${styles.workspace} ${!compact && !hidden ? styles.withSidebar : ''}`}>
      <main id="content" tabIndex={-1} className={styles.main}>
        <Suspense fallback={<p className="muted">{t('shell.loading')}</p>}>
          <Outlet context={{ directories, config, volumes } satisfies ShellData} />
        </Suspense>
      </main>
      {banner}
    </div>
    {news.dialog}
    {settings !== null && <SettingsDialog target={settings} onNavigate={openSettings} onClose={() => openSettings(null)} />}
  </div>
}
