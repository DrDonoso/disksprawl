import { useId, useState } from 'react'
import { Dialog, Heading, Modal, ModalOverlay, ToggleButton, ToggleButtonGroup } from 'react-aria-components'
import { errorMessage } from '../api/client'
import type { FileInspection } from '../api/hooks'
import type { FileInspectionOut } from '../api/schema.gen'
import { useI18n } from '../i18n'
import { formatBytes, formatDateTime, formatRelative } from '../lib/format'
import { useNow } from '../lib/hooks'
import { Icon } from './Icon'
import { Bar, Notice } from './ui'
import dialog from './SettingsDialog.module.css'
import styles from './FileInspectionDialog.module.css'

const PAGE_SIZE = 5

function mountedPath(folder: string, name: string) {
  return name ? `${folder.replace(/\/$/, '')}/${name}` : folder
}

function FileTable({ result, limit }: { result: FileInspectionOut; limit: number }) {
  const { t } = useI18n()
  const [start, setStart] = useState(0)
  const [clipboard, setClipboard] = useState<{ path: string; copied: boolean } | null>(null)
  const count = Math.min(result.files.length, limit)
  const end = Math.min(start + PAGE_SIZE, count)
  const largest = result.files[0].size
  const measure = t(`form.measures.${result.measure}.name`)

  async function copy(name: string) {
    const path = mountedPath(result.mounted_path, name)
    try {
      await navigator.clipboard.writeText(path)
      setClipboard({ path, copied: true })
    } catch {
      // The Clipboard API can be denied or unavailable on a local HTTP installation.
      setClipboard({ path, copied: false })
    }
  }

  function page(offset: number) {
    setClipboard(null)
    setStart(offset)
  }

  return <>
    <table className={styles.files} aria-label={t('inspection.title')}>
      <thead><tr>
        <th scope="col">{t('inspection.file')}</th>
        <th scope="col" aria-sort="descending">{measure} <Icon name="down" size={15} /></th>
        <th scope="col">{t('inspection.modified')}</th>
        <th scope="col">{t('inspection.action')}</th>
      </tr></thead>
      <tbody>
        {result.files.slice(start, end).map(file => <tr key={file.name}>
          <th scope="row">
            <div className={styles.file}>
              {file.extension && <span className={styles.extension} aria-hidden="true">{file.extension}</span>}
              <bdi>{file.name}</bdi>
            </div>
            {!file.can_copy && <p className="muted small">{t('inspection.escaped')}</p>}
          </th>
          <td>
            <div className={styles.size}>
              <span className={styles.track} aria-hidden="true">
                <span style={{ width: `${largest ? 100 * file.size / largest : 0}%` }} />
              </span>
              <span><span className={styles.mobileLabel}>{measure}: </span>{formatBytes(file.size)}</span>
            </div>
          </td>
          <td>
            <span className={styles.mobileLabel}>{t('inspection.modified')}: </span>
            <time dateTime={file.modified_at}>{formatDateTime(file.modified_at)}</time>
          </td>
          <td>
            <button type="button" className={styles.copy} disabled={!file.can_copy}
              aria-label={t('inspection.copyName', { name: file.name })} onClick={() => void copy(file.name)}>
              <Icon name="copy" size={17} />{t('inspection.copy')}
            </button>
          </td>
        </tr>)}
      </tbody>
    </table>
    {clipboard && (clipboard.copied
      ? <p role="status" className="small">{t('inspection.copied')} <code>{clipboard.path}</code></p>
      : <Notice error>
        <label className="field">{t('inspection.manual')}
          <textarea className="input mono" readOnly value={clipboard.path} onFocus={event => event.target.select()} />
        </label>
      </Notice>)}
    <div className={styles.row}>
      <span className="small muted" role="status">{t('inspection.range', { start: start + 1, end, count })}</span>
      {count > PAGE_SIZE && <div className={styles.actions}>
        <button type="button" className="button quiet small" disabled={!start} onClick={() => page(start - PAGE_SIZE)}>
          <Icon name="back" size={16} />{t('inspection.previous')}
        </button>
        <button type="button" className="button quiet small" disabled={end === count} onClick={() => page(end)}>
          {t('inspection.next')}<Icon name="chevron" size={16} />
        </button>
      </div>}
    </div>
  </>
}

export function FileInspectionDialog({ inspection, root, onRefresh, onClose }: {
  inspection: FileInspection
  root: string
  onRefresh: () => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const title = useId()
  const now = useNow()
  const [limit, setLimit] = useState(20)
  const result = inspection.status === 'ready' ? inspection.result : null
  const loading = inspection.status === 'loading'
  const action = t(loading ? 'common.cancel' : result ? 'inspection.refresh' : 'common.retry')
  return <ModalOverlay isOpen isDismissable className={`${dialog.overlay} ${styles.overlay}`}
    onOpenChange={open => { if (!open) onClose() }}>
    <Modal className={`${dialog.modal} ${styles.modal}`} data-wide="true">
      <Dialog className={`${dialog.dialog} ${styles.dialog}`} aria-labelledby={title}>
        <header className={styles.header}>
          <Heading slot="title" id={title}>{t('inspection.title')}</Heading>
          <div className={styles.actions}>
            <button type="button" className={`button secondary small ${result ? styles.refresh : ''}`}
              aria-label={action} title={action} onClick={loading ? onClose : onRefresh}>
              {!loading && <Icon name="scan" size={17} />}
              <span>{action}</span>
            </button>
            <button type="button" className="icon-button" aria-label={t('common.close')} onClick={onClose}>
              <Icon name="close" />
            </button>
          </div>
        </header>
        <p className="muted">
          {t('inspection.mounted')} <code dir="ltr">{result?.mounted_path ?? mountedPath(root, inspection.target.path)}</code>
          {result && <> · <time dateTime={result.inspected_at} title={formatDateTime(result.inspected_at)}>
            {t('inspection.inspected', { time: formatRelative(result.inspected_at, now) })}
          </time></>}
        </p>
        <div className={styles.row}>
          <p className={styles.scope}>
            <strong><Icon name="shield" size={17} />{t('inspection.readOnly')}</strong>
            {t('inspection.live')}
          </p>
          {result && result.files.length > 0 && <div className={styles.actions}>
            <span className="small muted">{t('inspection.top')}</span>
            <ToggleButtonGroup className="segmented" aria-label={t('inspection.top')} selectionMode="single"
              disallowEmptySelection selectedKeys={[limit]}
              onSelectionChange={keys => setLimit(keys.has(100) ? 100 : keys.has(50) ? 50 : 20)}>
              {[20, 50, 100].map(n => <ToggleButton key={n} id={n}>{n}</ToggleButton>)}
            </ToggleButtonGroup>
          </div>}
        </div>
        {loading && <>
          <p role="status">{t('inspection.loading')}</p>
          <Bar value={null} label={t('inspection.loading')} level="progress" />
        </>}
        {inspection.status === 'error' && <Notice error>{errorMessage(inspection.error)}</Notice>}
        {result && result.error_count > 0 && <Notice>{t('inspection.partial', { count: result.error_count })}</Notice>}
        {result && !result.files.length && !result.error_count && <p role="status">{t('inspection.empty')}</p>}
        {result && result.files.length > 0 && <FileTable key={limit} result={result} limit={limit} />}
        <p className="small muted">{t('inspection.privacy')}</p>
      </Dialog>
    </Modal>
  </ModalOverlay>
}
