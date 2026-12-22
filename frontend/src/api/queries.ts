import { QueryClient, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ApiError, api } from './client'
import type { MaintenanceWindow, AgentToken, Availability, Check, Forecast, Alert, AuditEntry, Enrollment, Users, Channel, OidcConfig, Rule, Page, Server, Snapshot, Token, History, HistoryEntry } from './types'

export const queryKeys = {
  session: ['session'] as const,
  setup: ['setup'] as const,
  oidcProviders: ['oidc-providers'] as const,
  oidcConfig: ['oidc-config'] as const, // administration; oidcProviders belongs to the sign-in page (different response)
  users: ['users'] as const,
  twoFactorPolicy: ['two-factor-policy'] as const,
  tokens: ['tokens'] as const,
  audit: ['audit'] as const,
  agentTokens: (id: number) => ['agent-tokens', id] as const,
  enrollments: ['agent-enrollments'] as const,
  info: ['info'] as const,
  server: ['server'] as const,
  singleServer: (id: number) => ['server', id] as const,
  snapshot: (id: number) => ['server', id, 'snapshot'] as const,
  availability: (id: number) => ['server', id, 'availability'] as const,
  forecast: (id: number) => ['server', id, 'forecast'] as const,
  alerts: ['alerts'] as const,
  rules: ['rules'] as const,
  checks: ['checks'] as const,
  maintenance: ['maintenance'] as const,
  channels: ['channels'] as const,
  reminder: ['reminder'] as const,
  alertHistory: (serverId: number | null) => ['alerts', 'history', serverId] as const, // under ['alerts']: rule changes reload it too
  history: (id: number, metric: string, label: string, rangeMs: number) => ['server', id, 'history', metric, label, rangeMs] as const,
}

// D7: live data every 15 s, never in a hidden tab; only network errors are retried (at most twice).
const LIVE_MS = 15_000

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (n, e) => e instanceof ApiError && e.status === 0 && n < 2,
        refetchOnWindowFocus: true,
        refetchIntervalInBackground: false,
      },
    },
  })
}

export const useServer = () => useQuery({ queryKey: queryKeys.server, queryFn: () => api.get<Server[]>('/servers'), refetchInterval: LIVE_MS })
export const useSingleServer = (id: number) =>
  useQuery({ queryKey: queryKeys.singleServer(id), queryFn: () => api.get<Server>(`/servers/${id}`), refetchInterval: LIVE_MS })
export const useSnapshot = (id: number) =>
  useQuery({ queryKey: queryKeys.snapshot(id), queryFn: () => api.get<Snapshot>(`/servers/${id}/snapshot`), refetchInterval: LIVE_MS })
export const useAlerts = () => useQuery({ queryKey: queryKeys.alerts, queryFn: () => api.get<Alert[]>('/alerts'), refetchInterval: LIVE_MS })
// The running version; it changes only with an update of the manager.
export const useInfo = () => useQuery({ queryKey: queryKeys.info, queryFn: () => api.get<{ version: string }>('/info'), staleTime: 5 * 60_000 })
// Thresholds for the overview alert rows; they rarely change, so no polling.
export const useRules = () => useQuery({ queryKey: queryKeys.rules, queryFn: () => api.get<Rule[]>('/alert-rules'), staleTime: 60_000 })

export const useMaintenance = () => useQuery({ queryKey: queryKeys.maintenance, queryFn: () => api.get<MaintenanceWindow[]>('/maintenance-windows'), refetchInterval: 60_000 })
export const useChecks = () => useQuery({ queryKey: queryKeys.checks, queryFn: () => api.get<Check[]>('/checks'), refetchInterval: LIVE_MS })

// D7: history every 60 s. The window is computed at fetch time so it moves along and the key stays stable.
const HISTORY_MS = 60_000
// More points than a chart has pixels only cost transfer and drawing: the manager thins to min/avg/max per window.
const HISTORY_POINTS = 800
// Sparkline and load chart use the same metric: same query key, so the sparkline comes from the cache.
export const CPU_METRIC = 'moni_host_cpu_usage_percent'
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
export const historyOptions = (id: number, metric: string, label: string | undefined, rangeMs: number) => ({
  queryKey: queryKeys.history(id, metric, label ?? '', rangeMs),
  queryFn: () => {
    const bis = Date.now()
    return api.get<History>(`/servers/${id}/history`, { metric, from: iso(bis - rangeMs), to: iso(bis), resolution: 'auto', label: label ? [label] : undefined, max_points: HISTORY_POINTS })
  },
  refetchInterval: HISTORY_MS,
})

// Derived from days of history: they change slowly, so every 5 minutes is enough.
const INSIGHT_MS = 300_000
export const useAvailability = (id: number) =>
  useQuery({ queryKey: queryKeys.availability(id), queryFn: () => api.get<Availability>(`/servers/${id}/availability`, { days: 30 }), refetchInterval: INSIGHT_MS, staleTime: INSIGHT_MS })
export const useForecast = (id: number) =>
  useQuery({ queryKey: queryKeys.forecast(id), queryFn: () => api.get<Forecast>(`/servers/${id}/forecast`), refetchInterval: INSIGHT_MS, staleTime: INSIGHT_MS })

const HISTORY_PAGE = 50
// Paging with before=next_before; the server filter is part of the key, so a change starts again at the first page.
export const useAlertHistory = (serverId: number | null) =>
  useInfiniteQuery({
    queryKey: queryKeys.alertHistory(serverId),
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => api.get<Page<HistoryEntry>>('/alerts/history', { limit: HISTORY_PAGE, before: pageParam, server_id: serverId ?? undefined }),
    getNextPageParam: (last) => last.next_before ?? undefined,
    refetchOnWindowFocus: false, // a focus change would otherwise reload all paged pages
  })
// Admins only; the channels page is protected, GET never returns secrets (only secret_set and url_hint).
export const useChannels = () => useQuery({ queryKey: queryKeys.channels, queryFn: () => api.get<Channel[]>('/alert-channels') })
export const useReminder = () => useQuery({ queryKey: queryKeys.reminder, queryFn: () => api.get<{ remind_minutes: number; flap_firings?: number }>('/alert-settings') })

// Administration (admins only; the routes are protected). None of the lists contains secrets.
export const useTwoFactorPolicy = () => useQuery({ queryKey: queryKeys.twoFactorPolicy, queryFn: () => api.get<{ required: boolean }>('/two-factor-policy') })
export const useUsers = () => useQuery({ queryKey: queryKeys.users, queryFn: () => api.get<Users[]>('/users') })
export const useTokens = () => useQuery({ queryKey: queryKeys.tokens, queryFn: () => api.get<Token[]>('/tokens') })
export const useAgentTokens = (id: number) => useQuery({ queryKey: queryKeys.agentTokens(id), queryFn: () => api.get<AgentToken[]>(`/servers/${id}/agent-tokens`) })
// Waiting agent installations: polled like the server list, an agent that registered itself disappears from here.
export const useEnrollments = () => useQuery({ queryKey: queryKeys.enrollments, queryFn: () => api.get<Enrollment[]>('/agent-enrollments'), refetchInterval: LIVE_MS })
export const useOidcConfig = () => useQuery({ queryKey: queryKeys.oidcConfig, queryFn: () => api.get<OidcConfig>('/auth/oidc/providers') })
const AUDIT_PAGE = 50
// category and q filter on the server, so "Load older" keeps paging within the filter.
export const useAudit = (filter: { category?: string; q?: string } = {}) =>
  useInfiniteQuery({
    queryKey: [...queryKeys.audit, filter.category ?? null, filter.q ?? ''],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => api.get<Page<AuditEntry>>('/audit', { limit: AUDIT_PAGE, before: pageParam, category: filter.category, q: filter.q || undefined }),
    placeholderData: (previous) => previous, // typing in the search keeps the table instead of flashing "loading"
    getNextPageParam: (last) => last.next_before ?? undefined,
    refetchOnWindowFocus: false, // as with the alert history
  })
