import { useId, useState } from 'react'
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components'
import { Link, useSearchParams } from 'react-router'
import { ApiError, errorMessage, fieldMessage, query } from '../api/client'
import { usePinScan, useRetentionChange } from '../api/hooks'
import type { DirectorySummaryOut, RetainedScanOut, ScanReferenceOut } from '../api/schema.gen'
import { useI18n } from '../i18n'
import { formatBytes, formatDateTime } from '../lib/format'
import { Icon } from './Icon'
import { Notice } from './ui'
import dialog from './SettingsDialog.module.css'
import styles from './ScanPins.module.css'

export function RetentionWarning({ change, name }: {
  change: ReturnType<typeof useRetentionChange>; name?: string | null
}) {
  const { t } = useI18n()
  const id = useId()
  const impact = change.data?.impact
  const request = change.variables
  if (!impact || !request) return null
  return <ModalOverlay isOpen isDismissable className={dialog.overlay}
    onOpenChange={open => { if (!open) change.reset() }}>
    <Modal className={dialog.confirm}>
      <Dialog role="alertdialog" className={dialog.dialog} aria-labelledby={id} aria-describedby={`${id}-loss`}>
        <Heading slot="title" id={id} className={styles.heading}>
          {name ? t('retention.unpinTitle', { name }) : t('retention.confirmTitle')}
        </Heading>
        {change.data?.stale && <Notice>{t('retention.changed')}</Notice>}
        <p id={`${id}-loss`}>{t('retention.loss', { count: impact.count })}</p>
        <div className={dialog.rowActions}>
          <button type="button" className="button secondary" onClick={() => change.reset()}>{t('common.cancel')}</button>
          <button type="button" className="button danger"
            onClick={() => change.mutate({ ...request, confirmation: impact.confirmation })}>
            {t(name ? 'retention.discardPin' : 'retention.discard')}
          </button>
        </div>
      </Dialog>
    </Modal>
  </ModalOverlay>
}

export function PinList({ items, directories, onEdit }: {
  items: ScanReferenceOut[]; directories: DirectorySummaryOut[]; onEdit?: (scan: ScanReferenceOut) => void
}) {
  const { t, locale } = useI18n()
  const [params] = useSearchParams()
  const days = params.get('days')
  const [filter, setFilter] = useState('')
  const byId = new Map(directories.map(item => [item.directory.id, item]))
  const search = filter.trim().toLocaleLowerCase(locale)
  const visible = items.filter(item => !search || [item.pin_name, byId.get(item.directory_id)?.directory.name]
    .some(name => name?.toLocaleLowerCase(locale).includes(search)))
  if (!items.length) return <p className="muted small">{t('retention.empty')}</p>
  return <>
    {(items.length > 1 || filter) && <input type="search" className="input" value={filter}
      aria-label={t('retention.find')} placeholder={t('retention.find')}
      onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }}
      onChange={event => setFilter(event.target.value)} />}
    {!visible.length && <p role="status" className="muted small">{t('retention.noMatches')}</p>}
    <ul className={styles.pins}>
      {visible.map(scan => {
        const directory = byId.get(scan.directory_id)
        const latest = directory?.last_scan?.id
        const path = `/directories/${scan.directory_id}`
        return <li key={scan.id}>
          <span className={styles.label}>
            <Icon name="pin" size={15} />{directory?.directory.name} · {formatDateTime(scan.finished_at)}
          </span>
          <strong>{scan.pin_name}</strong>
          <span className="small muted">{formatBytes(scan.total_bytes)} · {t('retention.noExpiry')}</span>
          <div className={styles.links}>
            <Link to={`${path}${query({ scan: scan.id, days })}#contents`}>{t('retention.open')}</Link>
            {latest && latest !== scan.id &&
              <Link to={`${path}${query({ view: 'changes', from: scan.id, days })}#contents`}>{t('retention.compare')}</Link>}
            {onEdit && scan.pin_name && <button type="button" className="button secondary small"
              aria-label={t('retention.editName', { name: scan.pin_name })} onClick={() => onEdit(scan)}>
              <Icon name="edit" size={15} />{t('common.edit')}
            </button>}
          </div>
        </li>
      })}
    </ul>
  </>
}

export function PinDialog({ scan, maps, onClose }: {
  scan: ScanReferenceOut; maps: RetainedScanOut[]; onClose: () => void
}) {
  const { t } = useI18n()
  const id = useId()
  const [target, setTarget] = useState(scan.id)
  const [name, setName] = useState(scan.pin_name ?? '')
  const pin = usePinScan()
  const unpin = useRetentionChange(onClose)
  const busy = pin.isPending || unpin.isPending
  const error = pin.error ?? unpin.error
  const field = error instanceof ApiError ? fieldMessage(error.fields.name) : null
  const editing = scan.pin_name !== null
  const changed = maps.find(item => item.id === target)?.pin_name !== scan.pin_name
  return <ModalOverlay isOpen isDismissable={!busy} className={dialog.overlay}
    onOpenChange={open => { if (!open) onClose() }}>
    <Modal className={dialog.confirm}>
      <Dialog className={dialog.dialog} aria-labelledby={id}>
        <Heading slot="title" id={id}>{t(editing ? 'retention.edit' : 'retention.pin')}</Heading>
        <form className={styles.editor} onSubmit={event => {
          event.preventDefault()
          pin.mutate({ id: target, name }, { onSuccess: onClose })
        }}>
          {editing ? <p>{formatDateTime(scan.finished_at)} · {formatBytes(scan.total_bytes)}</p> :
            <div className="field">
              <label htmlFor={`${id}-scan`}>{t('retention.choose')}</label>
              <select id={`${id}-scan`} value={target} disabled={busy} onChange={event => setTarget(Number(event.target.value))}>
                {changed && <option value={target} disabled>{t('retention.unavailable')}</option>}
                {maps.filter(item => !item.pin_name).map(item =>
                  <option key={item.id} value={item.id}>{formatDateTime(item.finished_at)} · {formatBytes(item.total_bytes)}</option>)}
              </select>
            </div>}
          <div className="field">
            <label htmlFor={`${id}-name`}>{t('retention.name')}</label>
            <input type="text" id={`${id}-name`} value={name} required maxLength={60} disabled={busy}
              aria-invalid={Boolean(field)} onChange={event => setName(event.target.value)} />
            {field && <span role="alert" className="field-error">{field}</span>}
          </div>
          <p className="small muted">{t(editing ? 'retention.unpinHelp' : 'retention.pinnedHelp')}</p>
          {changed && !busy && <Notice error>{t('retention.refreshPin')}</Notice>}
          {error && !field && <Notice error>{errorMessage(error)}</Notice>}
          <div className={dialog.rowActions}>
            <button type="submit" className="button" disabled={busy || changed || !name.trim() || name === scan.pin_name}>
              {t(pin.isPending ? 'common.saving' : editing ? 'common.save' : 'retention.pin')}
            </button>
            <button type="button" className="button quiet" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
            {editing && <button type="button" className="button danger" disabled={busy || changed}
              onClick={() => unpin.mutate({ target: scan.id })}>{t('retention.unpin')}</button>}
          </div>
        </form>
        <RetentionWarning change={unpin} name={scan.pin_name} />
      </Dialog>
    </Modal>
  </ModalOverlay>
}
