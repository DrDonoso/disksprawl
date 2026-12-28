import { useCallback, useEffect, useRef, useState } from 'react'
import { Dialog, Heading, Modal, ModalOverlay, Tab, TabList, TabPanel, Tabs } from 'react-aria-components'
import { useBeforeUnload, useBlocker, useNavigate } from 'react-router'
import { errorMessage } from '../api/client'
import { useDirectories, useOrderDirectories, useScanNow } from '../api/hooks'
import { useI18n } from '../i18n'
import { scheduleText } from '../lib/schedule'
import { AppearanceSettings } from './AppearanceSettings'
import { DirectoryForm } from './DirectoryForm'
import { GeneralSettings } from './GeneralSettings'
import { GrowthRules } from './GrowthRules'
import { Icon } from './Icon'
import { NotificationSettings } from './NotificationSettings'
import { Notice } from './ui'
import styles from './SettingsDialog.module.css'

const TABS = ['directories', 'general', 'notifications', 'appearance'] as const
type TabKey = (typeof TABS)[number]

/** What the settings dialog shows: a tab, the form of a new directory, or of an existing one. */
export type SettingsTarget = TabKey | 'new' | number

export function isSettingsTab(value: unknown): value is TabKey {
  return TABS.some(tab => tab === value)
}

function DirectoryList({ onNavigate }: { onNavigate: (target: SettingsTarget) => void }) {
  const { t } = useI18n()
  const directories = useDirectories()
  const order = useOrderDirectories()
  const items = directories.data?.items ?? []
  function move(index: number, offset: number) {
    const ids = items.map(item => item.directory.id)
    const [moved] = ids.splice(index, 1)
    ids.splice(index + offset, 0, moved)
    order.mutate(ids)
  }
  return <div className={styles.list}>
    <div className={styles.listHead}>
      <p className="muted">{t('settings.directoriesIntro')}</p>
      <button type="button" className="button" onClick={() => onNavigate('new')}><Icon name="plus" size={16} />{t('settings.add')}</button>
    </div>
    {directories.error && <Notice error>{errorMessage(directories.error)}</Notice>}
    {order.error && <Notice error>{errorMessage(order.error)}</Notice>}
    {items.length === 0 && directories.data && <p className="muted">{t('sidebar.empty')}</p>}
    <ul className={styles.rows}>
      {items.map(({ directory }, index) => {
        return <li key={directory.id} className={styles.row}>
          <div className={styles.rowText}>
            <strong>{directory.name}</strong>
            <span className="mono small muted">{directory.path}</span>
            <span className="small muted">
              {scheduleText(directory.cron)}
              {' · '}{t(`engines.${directory.engine}.name`)}
              {!directory.enabled && <> · {t('settings.paused')}</>}
            </span>
          </div>
          <div className={styles.rowActions}>
            <button type="button" className="icon-button" disabled={index === 0 || order.isPending}
              aria-label={t('settings.moveUp', { name: directory.name })} onClick={() => move(index, -1)}>
              <Icon name="up" size={18} />
            </button>
            <button type="button" className="icon-button" disabled={index === items.length - 1 || order.isPending}
              aria-label={t('settings.moveDown', { name: directory.name })} onClick={() => move(index, 1)}>
              <Icon name="down" size={18} />
            </button>
            <button type="button" className="button secondary small" onClick={() => onNavigate(directory.id)}
              aria-label={t('settings.editName', { name: directory.name })}>
              <Icon name="edit" size={16} />{t('common.edit')}
            </button>
          </div>
        </li>
      })}
    </ul>
  </div>
}

/** ⚙ Settings: directories, general settings, notifications and browser appearance. */
export function SettingsDialog({ target, onNavigate, onClose }: {
  target: SettingsTarget
  onNavigate: (target: SettingsTarget) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const tab = isSettingsTab(target) ? target : 'directories'
  const [lastDirectory, setLastDirectory] = useState<SettingsTarget>('directories')
  const directory = tab === 'directories' ? target : lastDirectory
  const dirty = useRef({ directory: false, general: false })
  const directoryDirty = useCallback((value: boolean) => { dirty.current.directory = value }, [])
  const generalDirty = useCallback((value: boolean) => { dirty.current.general = value }, [])
  const [ruleDirty, setRuleDirty] = useState(false)
  const scan = useScanNow()
  const [created, setCreated] = useState<number | null>(null)
  useEffect(() => {
    if (tab === 'directories') {
      setLastDirectory(target)
      if (target === 'directories') directoryDirty(false)
    }
  }, [tab, target, directoryDirty])

  // Keep drafts when switching tabs, but not when closing the dialog.
  const blocker = useBlocker(({ nextLocation }) => {
    const next = new URLSearchParams(nextLocation.search).get('settings')
    if (!next) return dirty.current.general || dirty.current.directory || ruleDirty
    if (isSettingsTab(next) && next !== 'directories') return false
    return dirty.current.directory && next !== String(directory)
  })
  useBeforeUnload(event => {
    if (dirty.current.directory || dirty.current.general || ruleDirty) event.preventDefault()
  })

  function done(saved: number | null, startScan = false) {
    if (saved === null || directory !== 'new') {
      onNavigate('directories')
      return
    }
    const open = () => navigate(`/directories/${saved}`)
    setCreated(saved)
    if (startScan) {
      scan.mutate(saved, { onSuccess: open })
    } else void open()
  }

  return <ModalOverlay isOpen isDismissable onOpenChange={open => { if (!open) onClose() }} className={styles.overlay}>
    <Modal className={styles.modal} data-wide={tab !== 'directories'}>
      <Dialog className={styles.dialog} aria-labelledby="settings-title">
        <div className={styles.titleBar}>
          <Heading slot="title" id="settings-title">{t('settings.title')}</Heading>
          <button type="button" className="icon-button" aria-label={t('common.close')} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <Tabs selectedKey={tab} onSelectionChange={key => {
          if (isSettingsTab(key)) onNavigate(key === 'directories' ? directory : key)
        }}>
          <TabList aria-label={t('settings.title')} className={styles.tabs}>
            {TABS.map(item => <Tab key={item} id={item} className={styles.tab}>{t(`settings.tabs.${item}`)}</Tab>)}
          </TabList>
          <TabPanel id="directories" shouldForceMount className={styles.panel}>
            {created !== null
              ? <div className={styles.list}>
                {scan.error
                  ? <Notice error>{t('form.savedScanFailed')} {errorMessage(scan.error)}</Notice>
                  : <p role="status">{t(scan.isPending ? 'directory.queued' : 'form.saved')}</p>}
                <button className="button" type="button" onClick={() => void navigate(`/directories/${created}`)}>{t('form.openSaved')}</button>
              </div>
              : directory === 'new' || typeof directory === 'number'
                ? <DirectoryForm key={String(directory)} id={directory === 'new' ? null : directory}
                  onDirty={directoryDirty} onDone={done} onDeleted={() => void navigate('/')} />
                : <DirectoryList onNavigate={onNavigate} />}
          </TabPanel>
          <TabPanel id="general" shouldForceMount className={styles.panel}><GeneralSettings onDirty={generalDirty} /></TabPanel>
          <TabPanel id="notifications" shouldForceMount={ruleDirty} className={styles.panel}>
            <NotificationSettings />
            <GrowthRules onDirty={setRuleDirty} />
          </TabPanel>
          <TabPanel id="appearance" className={styles.panel}><AppearanceSettings /></TabPanel>
        </Tabs>
        {blocker.state === 'blocked' && <ModalOverlay isOpen isDismissable className={styles.overlay}
          onOpenChange={open => { if (!open) blocker.reset() }}>
          <Modal className={styles.confirm}>
            <Dialog className={styles.dialog} role="alertdialog" aria-labelledby="discard-title">
              <Heading slot="title" id="discard-title">{t('settings.discardTitle')}</Heading>
              <p>{t('settings.discardWarning')}</p>
              <div className={styles.rowActions}>
                <button type="button" className="button" onClick={() => blocker.reset()}>{t('settings.stay')}</button>
                <button type="button" className="button danger" onClick={() => blocker.proceed()}>{t('settings.discard')}</button>
              </div>
            </Dialog>
          </Modal>
        </ModalOverlay>}
      </Dialog>
    </Modal>
  </ModalOverlay>
}
