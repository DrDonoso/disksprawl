import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components'
import { useI18n } from '../i18n'
import { DEMO_REPOSITORY_URL } from './config'
import styles from './demo.module.css'

const WELCOME_KEY = 'disksprawl_demo_welcomed'

function firstVisit(): boolean {
  try {
    return sessionStorage.getItem(WELCOME_KEY) !== '1'
  } catch {
    return true
  }
}

function Welcome({ onClose }: { onClose: () => void }) {
  const { t } = useI18n()
  const navigate = useNavigate()
  return <ModalOverlay isOpen isDismissable onOpenChange={open => { if (!open) onClose() }} className={styles.overlay}>
    <Modal className={styles.modal}>
      <Dialog className={styles.dialog}>
        <Heading slot="title">{t('demo.welcome.title')}</Heading>
        <p>{t('demo.welcome.intro')}</p>
        <p>{t('demo.welcome.data')}</p>
        <div className={styles.actions}>
          <button type="button" className="button" autoFocus onClick={onClose}>{t('demo.welcome.explore')}</button>
          <button type="button" className="button secondary" onClick={() => {
            onClose()
            void navigate('/directories/1?view=changes')
          }}>{t('demo.welcome.changes')}</button>
          <button type="button" className="button secondary" onClick={() => {
            onClose()
            void navigate('/directories/3')
          }}>{t('demo.welcome.backups')}</button>
        </div>
      </Dialog>
    </Modal>
  </ModalOverlay>
}

/** A slim bar at the bottom of every page; its height is published as --demo-banner-height. */
function Banner({ onWelcome }: { onWelcome: () => void }) {
  const { t } = useI18n()
  const banner = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const element = banner.current
    if (!element) return
    const root = document.documentElement
    const publish = () => root.style.setProperty('--demo-banner-height', `${element.offsetHeight}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(element)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--demo-banner-height')
    }
  }, [])
  return <aside ref={banner} className={styles.banner} aria-label={t('demo.banner.label')}>
    <p>{t('demo.banner.text')}</p>
    <button type="button" onClick={onWelcome}>{t('demo.banner.guide')}</button>
    <a href={DEMO_REPOSITORY_URL} target="_blank" rel="noopener noreferrer" aria-label={t('demo.banner.sourceLabel')}>
      {t('demo.banner.source')}
    </a>
  </aside>
}

/** Everything the public demo adds to the app: the banner and the welcome dialog. */
export default function DemoChrome() {
  const [open, setOpen] = useState(firstVisit)
  function dismiss() {
    setOpen(false)
    try {
      sessionStorage.setItem(WELCOME_KEY, '1')
    } catch {
      console.warn('The demo welcome preference could not be stored.')
    }
  }
  useEffect(() => {
    document.documentElement.dataset.demo = 'true'
    return () => { delete document.documentElement.dataset.demo }
  }, [])
  return <>
    <Banner onWelcome={() => setOpen(true)} />
    {open && <Welcome onClose={dismiss} />}
  </>
}
