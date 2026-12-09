import type { Rule } from '../../api/types'
import { t, type StringKey } from '../../strings/en'
import { formatValue, isState, labelName, metricName } from '../../strings/metrics'
import { duration } from '../../ui/Time'

const COMPARISON: Record<Rule['op'], StringKey> = {
  '>': 'alerts.compareGreater', '>=': 'alerts.compareGreaterEqual', '<': 'alerts.compareLess', '<=': 'alerts.compareLessEqual',
}

// "Fires when …": plain text from metric, function and comparison. Yes/no metrics as a state, never as a number with a threshold (P6-R8).
export function condition(r: Rule): string {
  const what = metricName(r.metric)
  if (isState(r.metric)) return t('alerts.conditionState', { what, state: formatValue(r.metric, 0) })
  const text = r.func === 'increase' && r.window_seconds
    ? t('alerts.conditionIncrease', { what, timeWindow: duration(r.window_seconds), comparison: t(COMPARISON[r.op]) })
    : t('alerts.conditionValue', { what, comparison: t(COMPARISON[r.op]) })
  const per = r.key_labels.map(labelName).join(', ')
  return per ? t('alerts.conditionPer', { text, labels: per }) : text
}

export const thresholdText = (r: Rule, value: number | null) =>
  value == null ? '–' : isState(r.metric) ? t('alerts.onEntry') : formatValue(r.metric, value)
