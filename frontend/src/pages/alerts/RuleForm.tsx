import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { queryKeys, useServer } from '../../api/queries'
import { api } from '../../api/client'
import type { Rule } from '../../api/types'
import { t } from '../../strings/en'
import { METRICS } from '../../strings/metrics'
import { Field } from '../../ui/Field'
import { Form } from '../../ui/Form'
import { Selection, Section, Checkbox, commaList, rows } from './fields'
import { allTags } from '../../ui/tags'

type Payload = Omit<Rule, 'id' | 'created_at' | 'updated_at'>
const OPERATORS = [['>', 'alerts.opGreater'], ['>=', 'alerts.opGreaterEqual'], ['<', 'alerts.opLess'], ['<=', 'alerts.opLessEqual']] as const

const amount = (s: string) => (s.trim() === '' ? null : Number(s))
// Key order does not matter (label_filter comes from the API unsorted).
const norm = (v: unknown) => JSON.stringify(v, (_, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x))

// Lines "key=value" to an object; null for a line without an equals sign.
function filterObject(text: string): { obj: Record<string, string> } | { row: string } {
  const obj: Record<string, string> = {}
  for (const z of rows(text)) {
    const i = z.indexOf('=')
    if (i < 1) return { row: z }
    obj[z.slice(0, i).trim()] = z.slice(i + 1).trim()
  }
  return { obj }
}

export function RuleForm({ rule, onDone }: { rule: Rule | null; onDone: () => void }) {
  const qc = useQueryClient()
  const server = useServer().data ?? []
  const [name, setName] = useState(rule?.name ?? '')
  const [metric, setMetric] = useState(rule?.metric ?? 'moni_host_cpu_usage_percent')
  const [func, setFunc] = useState(rule?.func === 'increase' ? 'increase' : 'value')
  const [timeWindow, setTimeWindow] = useState(rule?.window_seconds ? String(rule.window_seconds / 60) : '')
  const [op, setOp] = useState<Rule['op']>(rule?.op ?? '>=')
  const [warning, setWarning] = useState(rule?.warning == null ? '' : String(rule.warning))
  const [critical, setCritical] = useState(rule?.critical == null ? '' : String(rule.critical))
  const [duration, setDuration] = useState(rule ? String(rule.for_seconds / 60) : '0')
  const [labels, setLabels] = useState(rule?.key_labels.join(', ') ?? '')
  const [filter, setFilter] = useState(Object.entries(rule?.label_filter ?? {}).map(([k, v]) => `${k}=${v}`).join('\n'))
  const [previousOk, setPreviousOk] = useState(rule?.require_prior_ok ?? false)
  const [missing, setMissing] = useState(rule?.notify_missing ?? false)
  // One field for the scope: '' all servers, 's:<id>' one server, 't:<tag>' servers with a tag.
  const [scope, setScope] = useState(rule?.server_id != null ? `s:${rule.server_id}` : rule?.server_tag ? `t:${rule.server_tag}` : '')
  const tags = allTags(server)
  const [active, setActive] = useState(rule?.enabled ?? true)
  const [filterError, setFilterError] = useState<string>()

  async function send() {
    const f = filterObject(filter)
    setFilterError('row' in f ? t('alerts.fFilterError', { row: f.row }) : undefined)
    if ('row' in f) return
    const fresh: Payload = {
      name: name.trim(), metric, func, window_seconds: func === 'increase' && timeWindow.trim() !== '' ? Math.round(Number(timeWindow) * 60) : null, op,
      warning: amount(warning), critical: amount(critical), for_seconds: Math.round(Number(duration || 0) * 60), key_labels: commaList(labels),
      label_filter: f.obj, require_prior_ok: previousOk, notify_missing: missing,
      server_id: scope.startsWith('s:') ? Number(scope.slice(2)) : null, server_tag: scope.startsWith('t:') ? scope.slice(2) : null, enabled: active,
    }
    if (!rule) await api.post('/alert-rules', fresh)
    else {
      // PATCH only with changed fields; without a change the request is skipped (the API requires at least one field).
      const changed = Object.fromEntries(Object.entries(fresh).filter(([k, v]) => norm(v) !== norm(rule[k as keyof Payload])))
      if (Object.keys(changed).length > 0) await api.patch(`/alert-rules/${rule.id}`, changed)
    }
    await Promise.all([qc.invalidateQueries({ queryKey: queryKeys.rules }), qc.invalidateQueries({ queryKey: queryKeys.alerts })])
    onDone()
  }

  return (
    <Form onSubmit={send} submit={t('alerts.save')}>
      <Field label={t('alerts.fName')} value={name} onChange={(e) => setName(e.target.value)} required maxLength={64} />
      <Selection label={t('alerts.fMetric')} value={metric} onChange={(e) => setMetric(e.target.value)}>
        {Object.entries(METRICS).map(([id, m]) => <option key={id} value={id}>{`${m.name} (${id})`}</option>)}
      </Selection>
      <Selection label={t('alerts.fFunction')} value={func} onChange={(e) => setFunc(e.target.value)}>
        <option value="value">{t('alerts.fFunctionValue')}</option>
        <option value="increase">{t('alerts.fFunctionIncrease')}</option>
      </Selection>
      {func === 'increase' && <Field label={t('alerts.fWindow')} notice={t('alerts.fWindowHint')} type="number" step="any" min={1} max={1440} value={timeWindow} onChange={(e) => setTimeWindow(e.target.value)} required />}
      <Selection label={t('alerts.fCondition')} value={op} onChange={(e) => setOp(e.target.value as Rule['op'])}>
        {OPERATORS.map(([value, text]) => <option key={value} value={value}>{t(text)}</option>)}
      </Selection>
      <Field label={t('alerts.fWarning')} notice={t('alerts.fThresholdsHint')} type="number" step="any" value={warning} onChange={(e) => setWarning(e.target.value)} />
      <Field label={t('alerts.fCritical')} type="number" step="any" value={critical} onChange={(e) => setCritical(e.target.value)} />
      <Field label={t('alerts.fDuration')} notice={t('alerts.fDurationHint')} type="number" step="any" min={0} max={1440} value={duration} onChange={(e) => setDuration(e.target.value)} />
      <Field label={t('alerts.fLabels')} notice={t('alerts.fLabelsHint')} value={labels} onChange={(e) => setLabels(e.target.value)} autoComplete="off" spellCheck={false} />
      <Section label={t('alerts.fFilter')} notice={t('alerts.fFilterHint')} error={filterError} value={filter} onChange={(e) => setFilter(e.target.value)} spellCheck={false} />
      <Checkbox label={t('alerts.fPreviousOk')} checked={previousOk} onChange={setPreviousOk} />
      <Checkbox label={t('alerts.fNotifyMissing')} checked={missing} onChange={setMissing} />
      <Selection label={t('alerts.fServer')} value={scope} onChange={(e) => setScope(e.target.value)}>
        <option value="">{t('alerts.allServers')}</option>
        <optgroup label={t('alerts.scopeServers')}>
          {server.map((s) => <option key={s.id} value={`s:${s.id}`}>{s.name}</option>)}
        </optgroup>
        {tags.length > 0 && <optgroup label={t('alerts.scopeTags')}>
          {tags.map((tag) => <option key={tag} value={`t:${tag}`}>{t('alerts.scopeTag', { tag })}</option>)}
        </optgroup>}
      </Selection>
      <Checkbox label={t('alerts.fActive')} checked={active} onChange={setActive} />
    </Form>
  )
}

