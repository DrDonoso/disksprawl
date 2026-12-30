import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { useVersion, useVersionStatus, useWhatsNew } from '../api/hooks'
import type { WhatsNewOut } from '../api/schema.gen'
import { Icon, type IconName } from '../components/Icon'
import { useI18n } from '../i18n'
import { NOTES, byKind, byMonth, type Note, type NoteKind } from './notes'
import styles from './WhatsNew.module.css'

const NEWS_SHOWN = 6
const BATCH = 500
const KIND_ICONS: Record<NoteKind, IconName> = { new: 'sparkles', improved: 'trending', fixed: 'tool' }

/** Marks notes as read: at once in the cache, then in the API (a failure only means they show again later). */
async function markRead(queryClient: QueryClient, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return
  queryClient.setQueryData<WhatsNewOut>(['whats-new'], previous => ({ seen: [...new Set([...(previous?.seen ?? []), ...ids])].toSorted() }))
  for (let start = 0; start < ids.length; start += BATCH) {
    try {
      await api('/whats-new/seen', 'POST', { ids: ids.slice(start, start + BATCH) })
    } catch {
      console.warn('Read updates could not be saved. They may be shown again on the next visit.')
      return
    }
  }
}

function NoteCard({ note, heading: Level, titleRef }: { note: Note; heading: 'h4' | 'h5'; titleRef?: (element: HTMLElement | null) => void }) {
  const { language, t } = useI18n()
  const text = note[language]
  return <li className={`${styles.note} ${styles[note.kind]}`}>
    <span className={styles.icon}><Icon name={KIND_ICONS[note.kind]} size={18} /></span>
    <div className={styles.text}>
      <span className={styles.kind}>{t(`whatsNew.kinds.${note.kind}`)}</span>
      <Level ref={titleRef} tabIndex={-1} className={styles.title}>{text.title}</Level>
      <p className={styles.body}>{text.body}</p>
    </div>
  </li>
}

type View = 'all' | Note[]

function WhatsNewDialog({ view, version, onClose }: { view: View; version: ReactNode; onClose: () => void }) {
  const { t } = useI18n()
  const title = t('whatsNew.title')
  return <ModalOverlay isOpen isDismissable className={styles.overlay} onOpenChange={open => { if (!open) onClose() }}>
    <Modal className={styles.modal}>
      <Dialog className={styles.dialog} aria-label={title}>
        <div className={styles.titleBar}>
          <Heading slot="title" level={2}>{title}</Heading>
          <button type="button" className="icon-button" aria-label={t('common.close')} onClick={onClose}><Icon name="close" /></button>
        </div>
        <p className={styles.version} role="status">{version}</p>
        <p className="muted">{t(view === 'all' ? 'whatsNew.allIntro' : 'whatsNew.intro')}</p>
        {view === 'all' ? <AllNotes /> : <UnreadNotes notes={view} onClose={onClose} />}
      </Dialog>
    </Modal>
  </ModalOverlay>
}

function UnreadNotes({ notes, onClose }: { notes: Note[]; onClose: () => void }) {
  const { t } = useI18n()
  const [shown, setShown] = useState(NEWS_SHOWN)
  const firstRevealed = useRef<HTMLElement | null>(null)
  const revealedFrom = useRef(-1)
  useEffect(() => {
    if (revealedFrom.current >= 0) firstRevealed.current?.focus()
  }, [shown])
  const hidden = notes.length - shown
  return <>
    <ul className={styles.notes}>
      {notes.slice(0, shown).map((note, index) => <NoteCard key={note.id} note={note} heading="h4"
        titleRef={index === revealedFrom.current ? element => { firstRevealed.current = element } : undefined} />)}
    </ul>
    <div className={styles.footer}>
      {hidden > 0 && <button type="button" className="button secondary" onClick={() => { revealedFrom.current = shown; setShown(shown + NEWS_SHOWN) }}>
        {t('whatsNew.showMore', { count: Math.min(hidden, NEWS_SHOWN) })}
      </button>}
      <button type="button" className="button" onClick={onClose}>{t('whatsNew.gotIt')}</button>
    </div>
  </>
}

function AllNotes() {
  const { locale, t } = useI18n()
  const month = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return <>
    {NOTES.length === 0 && <p className="muted">{t('whatsNew.empty')}</p>}
    {byMonth(NOTES).map(group => <section key={group.month} className={styles.month}>
      <h4 className={styles.monthTitle}>{month.format(new Date(`${group.month}T00:00:00Z`))}</h4>
      <ul className={styles.notes}>{group.notes.map(note => <NoteCard key={note.id} note={note} heading="h5" />)}</ul>
    </section>)}
  </>
}

function useVersionLabel() {
  const { t } = useI18n()
  const installed = useVersion()
  const check = useVersionStatus()
  const version = check.data?.version ?? installed.data?.version
  const label = t('whatsNew.version', { version: version ?? (installed.isPending || check.isPending ? '…' : '—') })
  if (check.isPending) return { label, status: 'checking', text: t('whatsNew.checking') }
  if (check.isSuccess) {
    const { status, latest } = check.data
    if (status !== 'available') return { label, status, text: t(`whatsNew.${status}`) }
    if (latest) return { label, status, text: t('whatsNew.available', { version: latest }) }
  }
  return { label, status: 'unknown', text: t('whatsNew.unknown') }
}

/** The shell owns the dialog even when the menu is hidden or the mobile drawer unmounts. */
export function useWhatsNewDialog({ busy, closeMenu }: { busy: boolean; closeMenu: () => void }) {
  const { t } = useI18n()
  const { label, status, text } = useVersionLabel()
  const queryClient = useQueryClient()
  const answer = useWhatsNew()
  const [view, setView] = useState<View | null>(null)
  const decided = useRef(false)
  const button = useRef<HTMLButtonElement>(null)

  // Only the popup has to wait for other dialogs; a new install can mark everything read at once.
  useEffect(() => {
    const seen = answer.data?.seen
    if (decided.current || seen === undefined || (busy && seen !== null)) return
    decided.current = true
    const unread = NOTES.filter(note => !seen?.includes(note.id))
    if (seen === null) void markRead(queryClient, unread.map(note => note.id))
    else if (unread.length) setView(byKind(unread))
  }, [answer.data, busy, queryClient])

  function openArchive() {
    decided.current = true
    closeMenu()
    setView('all')
  }

  function close() {
    if (!view) return
    const notes = view === 'all' ? NOTES : view
    void markRead(queryClient, notes.filter(note => !answer.data?.seen?.includes(note.id)).map(note => note.id))
    setView(null)
    if (view === 'all') requestAnimationFrame(() => button.current?.focus())
  }

  const title = `${text} · ${t('whatsNew.view')}`
  const dot = <span className={styles.dot} data-status={status} aria-hidden="true" />
  return {
    button: <button ref={button} type="button" className={styles.trigger} title={title}
      aria-label={`${label} · ${title}`} aria-haspopup="dialog" onClick={openArchive}>
      {dot}{label}
    </button>,
    dialog: view && <WhatsNewDialog view={view} version={<>{dot}{label} · {text}</>} onClose={close} />,
  }
}
