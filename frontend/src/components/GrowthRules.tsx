import { useEffect, useId, useRef, useState } from 'react'
import { Switch } from 'react-aria-components'
import { Link } from 'react-router'
import { ApiError, errorMessage, query } from '../api/client'
import { useChangeGrowthRule, useDirectories, useGrowthPreview, useGrowthRules, useTree } from '../api/hooks'
import type { DirectorySummaryOut, GrowthEvaluationOut, GrowthRuleIn, GrowthRuleOut } from '../api/schema.gen'
import { useI18n } from '../i18n'
import { formatBytes, formatDateTime, formatNumber, formatPercent } from '../lib/format'
import { BYTE_UNITS, growthUnit, validAmount } from '../lib/growth'
import { usePush } from '../push/PushContext'
import { IS_DEMO } from '../push/support'
import { Icon } from './Icon'
import { Notice } from './ui'
import formStyles from './DirectoryForm.module.css'
import styles from './GrowthRules.module.css'

type Draft = Omit<GrowthRuleIn, 'amount'> & { amount: string }

function limit(rule: GrowthRuleIn) {
  return rule.unit === '%' ? formatPercent(rule.amount / 100) : `${formatNumber(rule.amount)}\u00a0${rule.unit}`
}

function Dates({ result }: { result: GrowthEvaluationOut }) {
  if (!result.finished_at) return null
  return <span className="small muted">
    {result.from_finished_at && <><time dateTime={result.from_finished_at}>{formatDateTime(result.from_finished_at)}</time> → </>}
    <time dateTime={result.finished_at}>{formatDateTime(result.finished_at)}</time>
  </span>
}

/** Browse one stored level at a time, never the live filesystem picker. */
function StoredFolder({ summary, path, onChange }: {
  summary: DirectorySummaryOut; path: string; onChange: (path: string) => void
}) {
  const { t } = useI18n()
  const id = useId()
  const scan = summary.last_scan
  const tree = useTree(summary.directory.id, path, scan?.id ?? null, Boolean(scan?.has_detail))
  const parts = path ? path.split('/') : []
  const parents = parts.map((_, index) => parts.slice(0, index + 1).join('/'))
  const children = !tree.isPlaceholderData && !tree.error ? tree.data?.children ?? [] : []
  return <div className="field">
    <label htmlFor={id}><Icon name="folder" size={16} />{t('growth.folder')}</label>
    <select id={id} value={path} onChange={event => onChange(event.target.value)} aria-describedby={`${id}-hint`}>
      <option value="">{t('growth.whole')}</option>
      {parents.map(parent => <option key={parent} value={parent}>{parent.replaceAll('/', ' › ')}</option>)}
      {children.map(child => <option key={child.path} value={child.path}>{child.path.replaceAll('/', ' › ')}</option>)}
    </select>
    <span className="field-hint" id={`${id}-hint`}>{t(scan?.has_detail ? 'growth.browse' : 'growth.needScan')}</span>
    {tree.error && <Notice error>{tree.error instanceof ApiError && tree.error.code === 'path_not_found'
      ? t('errors.codes.folder_not_stored') : errorMessage(tree.error)}</Notice>}
  </div>
}

function EvidenceLink({ rule, result }: { rule: GrowthRuleIn; result: GrowthEvaluationOut }) {
  const { t } = useI18n()
  const link = query({
    scan: result.scan_id, view: result.from_scan_id === null ? null : 'changes',
    from: result.from_scan_id, folder: result.folder_id,
  })
  return <Link to={`/directories/${rule.directory_id}${link}#contents`}>
    {t(result.from_scan_id === null ? 'growth.viewScan' : 'directory.viewChanges')} <span aria-hidden="true">→</span>
  </Link>
}

function Preview({ rule, summary }: { rule: GrowthRuleIn; summary: DirectorySummaryOut }) {
  const { t } = useI18n()
  const preview = useGrowthPreview(rule, summary)
  if (preview.error) return <Notice error>{errorMessage(preview.error)}</Notice>
  const result = preview.data
  if (!result) return <p className="muted">{t('shell.loading')}</p>
  const { before, after, status } = result
  if (after === null || (status !== 'exceeded' && status !== 'within')) return <>
    <p>{t(`growth.status.${status}`)}</p>
    <Dates result={result} />
  </>
  const name = rule.path.split('/').at(-1) || summary.directory.name
  return <div className={`card ${styles.message}`}>
    <div className={styles.brand}><img src="/icon.svg" width={20} height={20} alt="" />DiskSprawl</div>
    {status === 'within' ? <strong>{t('growth.status.within')}</strong>
      : before === null ? <strong>{t('growth.sizeTitle', { name })} <span className="delta-up">{formatBytes(after)}</span></strong>
        : <strong>{t('growth.grew', { name })} <span className="delta-up">
          {rule.unit === '%' ? formatPercent((after - before) / before, undefined, 2) : formatBytes(after - before)}
        </span></strong>}
    <p className="small muted">
      {before === null ? formatBytes(after) : t('growth.range', { before: formatBytes(before), after: formatBytes(after) })}
      {' · '}{t('growth.limit', { value: limit(rule) })}
    </p>
    <Dates result={result} />
    <EvidenceLink rule={rule} result={result} />
  </div>
}

export function GrowthRules({ onDirty }: { onDirty?: (dirty: boolean) => void }) {
  const { t } = useI18n()
  const directories = useDirectories()
  const push = usePush()
  const rules = useGrowthRules()
  const change = useChangeGrowthRule()
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const [editing, setEditing] = useState<GrowthRuleOut | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [deleting, setDeleting] = useState<number | null>(null)
  const [saved, setSaved] = useState(false)
  const items = rules.data?.items ?? []
  const options = directories.data?.items ?? []
  const first = options[0]?.directory
  const initial: Draft = editing ? { ...editing.rule, amount: String(editing.rule.amount) } : {
    directory_id: first?.id ?? 0, path: IS_DEMO && first?.path === '/data/media' ? 'Movies' : '',
    condition: 'growth', amount: '25', unit: 'GiB', period: 'previous', enabled: true,
  }
  const form = draft ?? initial
  const dirty = draft !== null && JSON.stringify(form) !== JSON.stringify(initial)
  useEffect(() => { onDirty?.(dirty) }, [dirty, onDirty])
  const body = { ...form, amount: Number(form.amount) }
  const invalid = !validAmount(body.amount, body.unit)
  const selected = options.find(item => item.directory.id === form.directory_id)

  function update(fields: Partial<Draft>) {
    setDraft({ ...form, ...fields })
    setSaved(false)
    change.reset()
  }

  function edit(item: GrowthRuleOut | null) {
    setEditing(item)
    setDraft(null)
    setSaved(false)
    setDeleting(null)
    change.reset()
    heading.current?.focus()
  }

  if (directories.error || rules.error) return <Notice error>{errorMessage(directories.error ?? rules.error)}</Notice>
  if (!directories.data || !rules.data) return <p className="muted">{t('shell.loading')}</p>
  return <section className={styles.section} aria-labelledby={`${id}-title`}>
    <div className={styles.top}>
      <h3 id={`${id}-title`}>{t('growth.title')}</h3>
      <span className={styles.count}>{t('growth.activeCount', { count: items.filter(item => item.rule.enabled).length })}</span>
    </div>
    <p className="muted">{t('growth.intro')}</p>
    {(push?.status === 'off' || (push?.status === 'on' && push.preferences && !push.preferences.growth_alerts))
      && <p className="muted small">{t('growth.optIn')}</p>}
    {change.error && <Notice error>{errorMessage(change.error)}</Notice>}
    {!first ? <Notice>{t('growth.noDirectories')}</Notice> : <div className={styles.columns}>
      <form aria-labelledby={`${id}-editor`} onSubmit={event => {
        event.preventDefault()
        if (!selected || invalid || change.isPending) return
        change.mutate({ id: editing?.id ?? null, rule: body }, {
          onSuccess: () => { edit(null); setSaved(true) },
        })
      }}>
        <fieldset className={`card ${styles.editor}`} disabled={change.isPending}>
          <h4 ref={heading} tabIndex={-1} id={`${id}-editor`}>{t(editing ? 'growth.editTitle' : 'growth.new')}</h4>
          <div className="field">
            <label htmlFor={`${id}-directory`}>{t('growth.directory')}</label>
            <select id={`${id}-directory`} value={form.directory_id}
              onChange={event => update({ directory_id: Number(event.target.value), path: '' })}>
              {options.map(({ directory }) => <option key={directory.id} value={directory.id}>{directory.name}</option>)}
            </select>
          </div>
          {selected ? <StoredFolder summary={selected} path={form.path} onChange={path => update({ path })} />
            : <Notice error>{t('directory.notFound')}</Notice>}
          <div className={styles.condition}>
            <div className="field">
              <label htmlFor={`${id}-condition`}>{t('growth.condition')}</label>
              <select id={`${id}-condition`} value={form.condition} onChange={event => update(event.target.value === 'growth'
                ? { condition: 'growth', period: 'previous' }
                : { condition: 'size', unit: form.unit === '%' ? 'GiB' : form.unit, period: null })}>
                <option value="growth">{t('growth.increase')}</option>
                <option value="size">{t('growth.size')}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${id}-amount`}>{t('growth.amount')}</label>
              <div className={styles.amount}>
                <input id={`${id}-amount`} type="number" min="1" step="1" required value={form.amount}
                  aria-invalid={invalid} aria-describedby={invalid ? `${id}-error` : undefined}
                  onChange={event => update({ amount: event.target.value })} />
                <select aria-label={t('growth.unit')} value={form.unit} onChange={event => {
                  const unit = event.target.value
                  if (growthUnit(unit)) update({ unit })
                }}>
                  {Object.keys(BYTE_UNITS).map(unit => <option key={unit}>{unit}</option>)}
                  {form.condition === 'growth' && <option>%</option>}
                </select>
              </div>
            </div>
          </div>
          {invalid && <span className="field-error" id={`${id}-error`} role="alert">{t('growth.invalid')}</span>}
          {form.condition === 'growth' ? <div className="field">
            <label htmlFor={`${id}-period`}>{t('growth.period')}</label>
            <select id={`${id}-period`} value={form.period ?? 'previous'}
              onChange={event => update({ period: event.target.value === 'week' ? 'week' : 'previous' })}>
              <option value="previous">{t('growth.previous')}</option>
              <option value="week">{t('growth.week')}</option>
            </select>
            {form.period === 'week' && <span className="field-hint">{t('growth.weekHint')}</span>}
          </div> : <p className="field-hint">{t('growth.rearm')}</p>}
          <p className="muted small">{t('growth.safe')}</p>
          <div className={styles.actions}>
            <button type="submit" className="button" disabled={invalid || !selected}>
              <Icon name="check" size={16} />{t('growth.save')}
            </button>
            <button type="button" className="button quiet" onClick={() => edit(null)}>{t('common.cancel')}</button>
          </div>
          {saved && <p role="status">{t('growth.saved')}</p>}
        </fieldset>
      </form>
      <div className={styles.side}>
        <section className={styles.preview} aria-labelledby={`${id}-preview`}>
          <h4 id={`${id}-preview`}>{t('growth.preview')}</h4>
          {selected && !invalid && <Preview rule={body} summary={selected} />}
          <p className="muted small">{t('growth.private')}</p>
        </section>
        <section className={`card ${styles.rules}`} aria-labelledby={`${id}-rules`}>
          <h4 id={`${id}-rules`}>{t('growth.rules')}</h4>
          {!items.length && <p className="muted small">{t('growth.empty')}</p>}
          <ul>{items.map(item => {
            const { rule, evaluation } = item
            const root = options.find(entry => entry.directory.id === rule.directory_id)?.directory.name
            const name = [root, ...rule.path.split('/')].filter(Boolean).join(' › ')
            const busy = change.isPending || editing?.id === item.id
            return <li key={item.id}>
              <div className={styles.top}>
                <strong>{name}</strong>
                <Switch aria-label={t('growth.toggle', { name })} className={formStyles.switch}
                  isDisabled={busy} isSelected={rule.enabled}
                  onChange={enabled => {
                    setSaved(false)
                    change.mutate({ id: item.id, rule: { ...rule, enabled } })
                  }}>
                  <span className={formStyles.track} aria-hidden="true"><span className={formStyles.thumb} /></span>
                  {t(rule.enabled ? 'growth.active' : 'growth.paused')}
                </Switch>
              </div>
              <span className="small">{t(`growth.summary.${rule.period ?? 'size'}`, { value: limit(rule) })}</span>
              {rule.enabled && <>
                <span className={evaluation.status === 'exceeded' ? 'small delta-up' : 'small muted'}>
                  {t(`growth.status.${evaluation.status}`)}
                </span>
                <Dates result={evaluation} />
                {evaluation.status === 'exceeded' && <EvidenceLink rule={rule} result={evaluation} />}
              </>}
              {deleting === item.id ? <div className={styles.actions}>
                <span>{t('growth.confirm')}</span>
                <button type="button" className="button danger small" disabled={busy}
                  onClick={() => change.mutate({ id: item.id, rule: null }, { onSuccess: () => setDeleting(null) })}>
                  {t('common.delete')}
                </button>
                <button type="button" className="button quiet small" onClick={() => setDeleting(null)}>{t('common.cancel')}</button>
              </div> : <div className={styles.actions}>
                <button type="button" className="button secondary small" disabled={busy || dirty}
                  aria-label={t('growth.edit', { name })} onClick={() => edit(item)}>
                  <Icon name="edit" size={15} />{t('common.edit')}
                </button>
                <button type="button" className="button quiet small" disabled={busy}
                  aria-label={t('growth.delete', { name })} onClick={() => { setSaved(false); setDeleting(item.id) }}>
                  <Icon name="trash" size={15} />{t('common.delete')}
                </button>
              </div>}
            </li>
          })}</ul>
        </section>
      </div>
    </div>}
  </section>
}
