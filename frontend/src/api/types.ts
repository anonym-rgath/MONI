// Hand-written from the manager API responses (backend/moni/**). Unknown fields are optional.
export type Stage = 'none' | 'mfa' | 'enroll' | 'full'
export type ApiRole = 'admin' | 'viewer'

export interface SessionUser {
  id: number
  email: string
  name: string
  role: ApiRole
  kind: 'local' | 'oidc'
  totp_enabled: boolean
  appearance?: 'auto' | 'light' | 'dark' // since 3.0; older managers do not send them
}
export interface Session {
  stage: Exclude<Stage, 'none'>
  csrf_token: string
  status_page?: boolean // false: switched off by an admin
  two_factor_required: boolean // false: a local account may skip the 2FA setup at sign-in
  user: SessionUser
}

interface ServerSummary {
  cpu_percent: number | null
  memory_percent: number | null
  temperature_max_c: number | null
  filesystem_max: { mountpoint: string; percent: number } | null
  containers_running: number | null
  containers_total: number | null
  network_bytes_per_second?: number | null // from 2.2
}
export interface Server {
  id: number
  name: string
  url: string | null
  is_local: boolean
  enabled: boolean
  status: 'unknown' | 'ok' | 'unreachable' | 'error'
  failures: number
  last_error: string | null
  last_seen: string | null
  header_names: string[]
  warnings: number
  agent_version: string | null
  security: string | null
  cert_not_after: string | null
  muted_until: string | null
  tags: string[]
  parent_id: number | null // depends on this server
  connection?: 'pull' | 'push' // push: the agent sends to the manager
  os_family?: 'linux' | 'windows' | null
  update_available?: boolean | null // agent older than the manager; null: unknown or the manager itself
  update_command?: string | null // only in the single fetch, Linux agents installed from the manager
  summary?: ServerSummary | null
  agent_info?: Record<string, unknown> | null // only in the single fetch
}

export interface TcpCounter { established: number; listen: number; time_wait: number; close_wait: number; other: number }
export interface Snapshot {
  timestamp: string
  host?: {
    cpu?: { usage_percent?: number | null; cores?: number | null }
    load?: { load1?: number | null; load5?: number | null; load15?: number | null }
    memory?: { total_bytes?: number | null; used_bytes?: number | null; usage_percent?: number | null; swap_used_bytes?: number | null }
    os?: { family?: string; name?: string | null } | null // only from newer agents
    uptime_seconds?: number | null
    process_count?: number | null
    temperature?: { zones?: { name?: string; id?: string; celsius?: number | null }[] }
    filesystems?: { mountpoint?: string; device?: string; fstype?: string; total_bytes?: number | null; used_bytes?: number | null; usage_percent?: number | null; inodes_usage_percent?: number | null }[]
    disks?: { device?: string; read_bytes_per_second?: number | null; write_bytes_per_second?: number | null; busy_percent?: number | null }[] | null
    services?: { name?: string; running?: boolean }[] | null // watched services (MONI_WATCH_SERVICES)
    watched_processes?: { name?: string; count?: number | null }[] | null
    // pending package updates (apt hosts) and the restart flag; null where the host does not provide it, missing from older agents
    updates?: { pending?: number | null; security?: number | null; reboot_required?: boolean | null } | null
    script_checks?: { name?: string; status?: 'ok' | 'warning' | 'critical' | 'unknown'; text?: string; duration_seconds?: number; ran_at?: string }[] | null // MONI_CHECKS_DIR
    // packets, errors, drops: cumulative, only from agent 2.2
    network?: { interface?: string; rx_bytes?: number | null; tx_bytes?: number | null; rx_packets?: number | null; tx_packets?: number | null; rx_errors?: number | null; tx_errors?: number | null; rx_dropped?: number | null; tx_dropped?: number | null }[]
    tcp?: TcpCounter | null
  }
  containers?: {
    id?: string
    name?: string
    image?: string
    status?: string
    health?: string | null
    cpu_percent?: number | null
    memory_usage_bytes?: number | null
    memory_limit_bytes?: number | null
    restart_count?: number | null
    uptime_seconds?: number | null
    tcp?: TcpCounter | null
  }[]
  docker?: { reachable?: boolean; container_count?: number } | null // null: Docker switched off on the agent
  warnings?: unknown[]
}

// raw: [ts, value]; otherwise [ts, min, avg, max]
export type HistoryPoint = [string, ...(number | null)[]]
export interface History {
  resolution: 'raw' | '1m' | '1h'
  step_seconds?: number | null // set when thinned; points are then [ts, min, avg, max] even for raw
  series: { labels: Record<string, string>; points: HistoryPoint[] }[]
}

export type Severity = 'warning' | 'critical'
export interface Alert {
  rule: { id: number; name: string }
  server: { id: number; name: string }
  labels: Record<string, string>
  state: 'pending' | 'firing'
  severity: Severity
  value: number | null
  since: string | null
  muted: boolean
  key: string
  suppressed_by: 'muted' | 'maintenance' | 'dependency' | null
  acknowledged: { by: string; at: string | null; comment: string | null } | null
  flapping_since?: string | null // keeps firing and resolving: changes go to the history only (not from older managers)
}
export interface MaintenanceWindow {
  id: number
  name: string
  server_id: number | null
  tag: string | null
  weekdays: number[] // 0 Monday ... 6 Sunday
  start: string // HH:MM
  duration_minutes: number
  timezone: string
  enabled: boolean
  active: boolean
  created_at: string | null
  updated_at: string | null
}
export interface HistoryEntry {
  id: number
  ts: string | null
  rule_id: number
  rule_name: string
  server_id: number
  server_name: string
  labels: Record<string, string>
  event: string
  severity: Severity | null
  value: number | null
  threshold: number | null
  reason: string | null
  muted: boolean
}
export interface Page<T> { entries: T[]; next_before: number | null }

export interface Rule {
  id: number
  name: string
  metric: string
  func: string
  window_seconds: number | null
  op: '>' | '>=' | '<' | '<='
  warning: number | null
  critical: number | null
  for_seconds: number
  key_labels: string[]
  label_filter: Record<string, string>
  require_prior_ok: boolean
  notify_missing: boolean
  server_id: number | null
  server_tag: string | null
  enabled: boolean
  created_at: string | null
  updated_at: string | null
}
export type CheckKind = 'http' | 'tcp' | 'ping' | 'dns'
export interface CheckConfig {
  expected_status?: string
  keyword?: string | null
  verify_tls?: boolean
  follow_redirects?: boolean
  tls?: boolean
  record_type?: string
  server?: string | null
  expected?: string | null
}
export interface Check {
  id: number
  name: string
  kind: CheckKind
  target: string
  config: CheckConfig
  interval_seconds: number
  timeout_seconds: number
  server_id: number | null
  enabled: boolean
  created_at: string
  updated_at: string
  last_run: string | null
  last_ok: boolean | null
  last_seconds: number | null
  last_error: string | null
  cert_not_after: string | null
  cert_days_left: number | null
  status: 'up' | 'down' | 'pending' | 'disabled'
  uptime_24h: number | null
  uptime_30d: number | null
}
export type ChannelKind = 'webhook' | 'email' | 'ntfy' | 'telegram' | 'discord' | 'slack' | 'teams' | 'pushover' | 'gotify'
export interface Channel {
  id: number
  name: string
  kind: ChannelKind | string
  config: Record<string, unknown>
  min_severity: Severity
  enabled: boolean
  created_at: string | null
  secret_set: boolean
  url_hint: string | null
}

export interface Users {
  id: number
  email: string
  name: string
  role: ApiRole
  kind: 'local' | 'oidc'
  totp_enabled: boolean
  disabled: boolean
  locked: boolean
  oidc_bound: boolean
  oidc_issuer: string | null // N2: the only allowed provider before the first sign-in
  created_at: string
  last_login: string | null
  enroll_until: string | null // N8: deadline for the 2FA setup, null with active 2FA or without a deadline
  enroll_expired: boolean
}
export interface Token {
  id: string
  name: string
  scope: 'read' | 'admin'
  created_at: string
  expires_at: string | null
  created_by: string | null // email; null = created via CLI or before 2.1
  last_used_at: string | null
  token?: string // only in the POST response (D5: never into the cache)
}
export interface AgentToken {
  id: string
  name: string | null
  scope: string | null
  created_at: string | null
  expires_at: string | null
  token?: string
}
export interface Enrollment {
  id: number
  name: string
  url: string
  os: 'linux' | 'windows'
  created_by: string | null
  created_at: string
  expires_at: string
}
export interface NewEnrollment extends Enrollment {
  filename: string
  script: string
}
export interface AuditEntry {
  id: number
  ts: string
  actor: string | null
  action: string
  target: string | null
  ip: string | null
  details: Record<string, unknown> | unknown[] | null // a list: the changed fields (rule and channel updates)
}
export interface OidcProvider {
  id: string
  label: string
  issuer?: string
  client_id?: string
  client_secret_set?: boolean
}
export interface OidcConfig { public_url: string | null; providers: OidcProvider[] }

// GET /servers/{id}/availability: minutes with stored data per bucket (15 min); since = window start or the time the server was added.
export interface Availability { from: string; to: string; since: string; bucket_seconds: number; minutes_per_bucket: [string, number][] }
// GET /servers/{id}/forecast: linear growth over the last `days` days per file system.
export interface DiskForecast {
  mountpoint: string | null
  labels: Record<string, string>
  size_bytes: number
  used_bytes: number
  percent: number
  enough_data: boolean
  growth_bytes_per_day: number | null
  days_until_full: number | null
  full_at: string | null
}
export interface Forecast { days: number; filesystems: DiskForecast[] }

// GET /servers/{id}/logs: last lines, fetched on demand and not stored
export interface LogLines {
  kind: 'container' | 'service'
  name: string
  lines: { time: string | null; stream: 'stdout' | 'stderr' | null; priority: number | null; text: string }[]
}

// GET /reports/monthly
export interface MonthlyReport {
  month: string
  timezone: string
  from: string
  to: string
  availability_from: string
  servers: { id: number; name: string; enabled: boolean; availability_percent: number | null; minutes_counted: number; minutes_with_data: number; alerts: { critical: number; warning: number } }[]
  checks: { id: number; name: string; kind: string; server: string | null; enabled: boolean; success_percent: number | null }[]
}

// GET /status (signed in) and GET /status/public (without sign-in: no id and no public flag)
export type ComponentState = 'up' | 'down' | 'maintenance' | 'unknown'
export interface StatusEntry {
  id?: number; name: string; state: ComponentState; uptime_percent: number | null; days: (number | null)[]; public?: boolean
  mode?: 'all' | 'any' // groups only
  members?: { kind: 'server' | 'check'; id: number; name: string; state: ComponentState }[] // groups, signed in only
}
export interface StatusPage {
  title: string
  updated_at: string
  overall: 'operational' | 'degraded' | 'outage' | 'maintenance' | 'unknown'
  days: string[]
  groups?: StatusEntry[] // not from older managers
  servers: StatusEntry[]
  checks: StatusEntry[]
  public?: boolean
}
// GET/PUT /status-page (admin)
export interface StatusGroup { name: string; mode: 'all' | 'any'; servers: number[]; checks: number[]; public: boolean }
export interface StatusPageSettings { enabled?: boolean; public: boolean; title: string; servers: number[]; checks: number[]; groups?: StatusGroup[] }
