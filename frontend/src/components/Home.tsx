import { Navigate, useLocation, useOutletContext } from 'react-router'
import { errorMessage } from '../api/client'
import { useI18n } from '../i18n'
import { Dashboard } from './Dashboard'
import { Icon } from './Icon'
import { useSettingsTarget, type ShellData } from './Shell'
import { Notice } from './ui'
import styles from './Home.module.css'

/** The server overview, or a welcome that leads to adding the first directory. */
export function Home() {
  const { t } = useI18n()
  const { directories, config, volumes } = useOutletContext<ShellData>()
  const { search, hash } = useLocation()
  const [, openSettings] = useSettingsTarget()
  if (directories.isPending) return <p className="muted">{t('shell.loading')}</p>
  if (directories.error) return <Notice error>{errorMessage(directories.error)} <button type="button"
    className="button secondary small" onClick={() => void directories.refetch()}>{t('common.retry')}</button></Notice>
  const first = directories.data.items[0]
  if (first) {
    // Older links could target the first directory's explorer through the root URL.
    const params = new URLSearchParams(search)
    if (['scan', 'from', 'view', 'path'].some(key => params.has(key))) {
      return <Navigate to={{ pathname: `/directories/${first.directory.id}`, search, hash }} replace />
    }
    if (config.isPending) return <p className="muted">{t('shell.loading')}</p>
    if (config.error) return <Notice error>{errorMessage(config.error)} <button type="button"
      className="button secondary small" onClick={() => void config.refetch()}>{t('common.retry')}</button></Notice>
    return <Dashboard items={directories.data.items} volumes={volumes} settings={config.data} />
  }
  return <section className={`card ${styles.welcome}`}>
    <img src="/icon.svg" alt="" width={64} height={64} />
    <h1>{t('home.title')}</h1>
    <p>{t('home.intro')}</p>
    <ol className={styles.steps}>
      <li>{t('home.steps.mount')}</li>
      <li aria-current="step"><strong>{t('home.next')}</strong> {t('home.steps.add')}</li>
      <li>{t('home.steps.scan')}</li>
    </ol>
    <button type="button" className="button" onClick={() => openSettings('new')}>
      <Icon name="plus" size={18} />{t('home.add')}
    </button>
  </section>
}

export function NotFound() {
  const { t } = useI18n()
  return <Notice error>{t('shell.notFound')}</Notice>
}
