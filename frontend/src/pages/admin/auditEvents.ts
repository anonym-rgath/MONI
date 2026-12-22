import type { AuditEntry } from '../../api/types'
import type { IconName } from '../../ui/Icon'
import type { Tone } from '../../ui/StatusBadge'
import { en, t, type StringKey } from '../../strings/en'

// Readable audit entries: event name, area, tone, affected object and details as text (D5: everything stays text).
export type Category = 'signin' | 'users' | 'servers' | 'alerting' | 'tokens' | 'system'
// Same groups as backend moni/auth/audit.py CATEGORIES (server-side filter).
export const CATEGORIES: { id: Category | null; label: StringKey }[] = [
  { id: null, label: 'audit.catAll' },
  { id: 'signin', label: 'audit.catSignin' },
  { id: 'users', label: 'audit.catUsers' },
  { id: 'servers', label: 'audit.catServers' },
  { id: 'alerting', label: 'audit.catAlerting' },
  { id: 'tokens', label: 'audit.catTokens' },
  { id: 'system', label: 'audit.catSystem' },
]

const SIGNIN = new Set(['logout', 'oidc.login', 'oidc.failure', 'recovery_code.used'])
const PROBLEM = new Set(['login.failure', 'login.locked', 'oidc.failure', 'mfa.failure', 'password.failure', 'access.denied', 'access.token_rejected', 'agent_cert.renewal_failed'])
const NOTICE = new Set(['check.deleted', 'maintenance.deleted', 'login.enroll_expired', 'recovery_code.used', 'totp.reset', 'totp.policy_changed', 'password.reset', 'user.deleted', 'server.removed', 'token.revoked', 'agent_token.revoked', 'agent_enrollment.revoked'])

function category(action: string): Category | null {
  if (action.startsWith('login.') || action.startsWith('access.') || action.startsWith('mfa.') || SIGNIN.has(action)) return 'signin'
  const head = action.split('.')[0]
  if (['user', 'password', 'totp', 'recovery_codes', 'setup'].includes(head!)) return 'users'
  if (['server', 'agent_token', 'agent_cert', 'agent_enrollment', 'check'].includes(head!)) return 'servers'
  if (['rule', 'channel', 'alerting', 'alert', 'maintenance'].includes(head!)) return 'alerting'
  if (head === 'token') return 'tokens'
  if (action === 'oidc.config_changed' || head === 'secret' || head === 'system' || head === 'audit' || head === 'config' || head === 'status_page') return 'system'
  return null
}

const ICON: Record<Category, IconName> = { signin: 'key', users: 'users', servers: 'server', alerting: 'bell', tokens: 'link', system: 'shield' }
export const icon = (action: string): IconName => ICON[category(action) ?? 'system']

export function tone(e: AuditEntry): Tone {
  if (PROBLEM.has(e.action)) return 'crit'
  if (NOTICE.has(e.action)) return 'warn'
  if (e.action === 'channel.tested' && e.details && !Array.isArray(e.details) && e.details.ok === false) return 'crit'
  return 'neutral'
}

// Known events get a readable name; unknown ones (newer manager) keep their technical name.
export function label(action: string): string {
  const key = action.replace(/\./g, '_')
  return key in en.audit.event ? t(`audit.event.${key}` as StringKey) : action
}

// "user:a@b" → a@b; tokens, CLI, setup and unknown callers in words.
export function actor(raw: string | null): string {
  if (!raw || raw === 'anonymous') return t('audit.actorAnonymous')
  if (raw.startsWith('user:')) return raw.slice(5)
  if (raw.startsWith('token:')) return t('audit.actorToken', { id: raw.slice(6) })
  if (raw === 'cli') return t('audit.actorCli')
  if (raw === 'setup') return t('audit.actorSetup')
  if (raw === 'system') return t('audit.actorSystem')
  if (raw === 'enrollment') return t('audit.actorEnrollment')
  return raw
}

// Kind of the affected object, from the event.
export function targetKind(action: string): string | null {
  const head = action.split('.')[0]!
  if (category(action) === 'signin' || category(action) === 'users') return t('audit.kindUser')
  if (['server', 'agent_token', 'agent_cert', 'agent_enrollment'].includes(head)) return t('audit.kindServer')
  if (head === 'rule') return t('audit.kindRule')
  if (head === 'check') return t('audit.kindCheck')
  if (head === 'channel') return t('audit.kindChannel')
  if (head === 'alert') return t('audit.kindAlert')
  if (head === 'maintenance') return t('audit.kindMaintenance')
  if (head === 'token') return t('audit.kindToken')
  if (head === 'alerting' || head === 'status_page') return t('audit.kindSettings')
  if (action === 'oidc.config_changed') return t('audit.kindProvider')
  return null
}

// The person acted on their own account (sign-in, password, 2FA): no need to repeat the address.
export const isSelf = (e: AuditEntry) => !!e.target && e.actor === `user:${e.target}`

const KEYS: Record<string, StringKey> = {
  method: 'audit.dMethod', required: 'audit.dRequired', until: 'audit.dUntil', role: 'audit.dRole', kind: 'audit.dKind', token_id: 'audit.dTokenId', url: 'audit.dUrl',
  security: 'audit.dSecurity', os: 'audit.dOs', manager_url: 'audit.dManagerUrl', enrolled_by: 'audit.dEnrolledBy', header_names: 'audit.dHeaderNames', enabled: 'audit.dEnabled', ok: 'audit.dOk', provider: 'audit.dProvider',
  deleted: 'audit.dDeleted', scope: 'audit.dScope', reason: 'audit.dReason', disabled: 'audit.dDisabled', name: 'audit.dName',
  public_url: 'audit.dPublicUrl', remind_minutes: 'audit.dRemindMinutes', device: 'audit.dDevice', version: 'audit.dVersion',
  previous: 'audit.dPrevious', path: 'audit.dPath', rows: 'audit.dRows', category: 'audit.dCategory', q: 'audit.dQuery', bound: 'audit.dBound',
  min_severity: 'audit.dMinSeverity', comment: 'audit.dComment', tags: 'audit.dTags', parent_id: 'audit.dParent', warning: 'audit.dWarning', lines: 'audit.dLines', critical: 'audit.dCritical',
}
const name = (k: string) => (KEYS[k] ? t(KEYS[k]) : k)
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?Z$/

function value(key: string, v: unknown): string | null {
  if (v === null || v === undefined) return null
  if (key === 'ok' && typeof v === 'boolean') return t(v ? 'audit.ok' : 'audit.failed')
  if (typeof v === 'boolean') return t(v ? 'audit.yes' : 'audit.no')
  if (typeof v === 'string' && ISO.test(v)) return new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' }).format(Date.parse(v))
  if (Array.isArray(v)) return v.length === 0 ? null : v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(', ')
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

// Details as label/value pairs; a bare list (rule and channel updates) means the changed fields. Empty values are left out.
export function details(d: AuditEntry['details'] | unknown[]): { key: string; label: string; text: string }[] {
  if (!d) return []
  if (Array.isArray(d)) {
    const text = value('', d)
    return text ? [{ key: 'changed', label: t('audit.changed'), text }] : []
  }
  const { changes, ...rest } = d
  // {"changes": {field: {"from", "to"}}}: one pair per field, "old → new"; secret fields only as "changed"
  const diff = changes && typeof changes === 'object' && !Array.isArray(changes)
    ? Object.entries(changes as Record<string, unknown>).map(([k, c]) => {
      const x = (c ?? {}) as { from?: unknown; to?: unknown; hidden?: boolean }
      const text = x.hidden ? t('audit.hidden') : `${value(k, x.from) ?? t('admin.none')} → ${value(k, x.to) ?? t('admin.none')}`
      return { key: `changes.${k}`, label: name(k), text }
    })
    : []
  return [...diff, ...Object.entries(changes !== undefined && diff.length === 0 ? d : rest).flatMap(([k, v]) => {
    const text = value(k, v)
    return text === null ? [] : [{ key: k, label: name(k), text }]
  })]
}

// Day heading: today, yesterday or the date in words.
export function dayLabel(ms: number, now: number): string {
  const d = new Date(ms).toDateString()
  if (d === new Date(now).toDateString()) return t('audit.today')
  if (d === new Date(now - 86_400_000).toDateString()) return t('audit.yesterday')
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(ms)
}
export const timeOfDay = (ms: number) => new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' }).format(ms)
