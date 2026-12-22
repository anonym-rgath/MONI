import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router'
import { Protected } from './auth/Guard'
import { SessionProvider } from './auth/Session'
import { Setup } from './pages/signin/Setup'
import { Login } from './pages/signin/Login'
import { TwoFactorRoute } from './pages/signin/TwoFactorSetup'
import { SecondFactor } from './pages/signin/SecondFactor'
import { Account, AccountDetails, AccountSettings, AccountSecurity } from './pages/account/Account'
import { Alerts } from './pages/alerts/Alerts'
import { Channels } from './pages/alerts/Channels'
import { Maintenance } from './pages/alerts/Maintenance'
import { Open } from './pages/alerts/Open'
import { Rules } from './pages/alerts/Rules'
import { History } from './pages/alerts/History'
import { Overview } from './pages/overview/Overview'
import { Checks } from './pages/checks/Checks'
import { Reports } from './pages/reports/Reports'
import { Status } from './pages/status/Status'
import { PublicPage } from './pages/status/PublicPage'
import { PublicStatus } from './pages/status/PublicStatus'
import { SsoProviders } from './pages/admin/SsoProviders'
import { Audit } from './pages/admin/Audit'
import { ImportExport } from './pages/admin/ImportExport'
import { Users } from './pages/admin/Users'
import { Help } from './pages/admin/Help'
import { Server } from './pages/admin/Servers'
import { Tokens } from './pages/admin/Tokens'
import { Admin } from './pages/admin/Admin'
import { AppearanceProvider } from './ui/Appearance'
import { FocusOnNavigate } from './ui/FocusOnNavigate'
import { t } from './strings/en'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { Loading } from './ui/Loading'
import { Frame } from './ui/Frame'

// Recharts lives only here; the page loads on demand so the main bundle stays small.
const ServerDetail = lazy(() => import('./pages/server/ServerDetail').then((m) => ({ default: m.ServerDetail })))
// The tab contents share one chunk (Tabs.tsx pulls in the charts); the layout part loads them through Outlet.
const tab = (name: 'Summary' | 'ContainersTab' | 'FileSystemsTab' | 'NetworkTab' | 'ServicesTab' | 'LogsTab' | 'AlertsTab') =>
  lazy(() => import('./pages/server/Tabs').then((m) => ({ default: m[name] })))
const Summary = tab('Summary')
const ContainersTab = tab('ContainersTab')
const FileSystemsTab = tab('FileSystemsTab')
const NetworkTab = tab('NetworkTab')
const ServicesTab = tab('ServicesTab')
const LogsTab = tab('LogsTab')
const AlertsTab = tab('AlertsTab')

// All routes from D9. The outer error boundary is the last one, mainly for the sign-in pages without a frame.
export function AppRoutes() {
  return (
    <ErrorBoundary>
      <Routes>
        <Route path="login" element={<Protected stage="none"><Login /></Protected>} />
        <Route path="setup" element={<Protected stage="none"><Setup /></Protected>} />
        <Route path="login/second-factor" element={<Protected stage="mfa"><SecondFactor /></Protected>} />
        <Route path="setup/two-factor" element={<TwoFactorRoute />} />
        <Route path="public/status" element={<PublicStatus />} />
        <Route element={<Protected stage="full"><Frame><Outlet /></Frame></Protected>}>
          <Route index element={<Overview />} />
          <Route path="server/:id" element={<ErrorBoundary><Suspense fallback={<Loading text={t('server.loading')} />}><ServerDetail /></Suspense></ErrorBoundary>}>
            <Route index element={<Summary />} />
            <Route path="containers" element={<ContainersTab />} />
            <Route path="file-systems" element={<FileSystemsTab />} />
            <Route path="network" element={<NetworkTab />} />
            <Route path="services" element={<ServicesTab />} />
            <Route path="logs" element={<Protected stage="full" requiredRole="admin"><LogsTab /></Protected>} />
            <Route path="alerts" element={<AlertsTab />} />
          </Route>
          <Route path="checks" element={<Checks />} />
          <Route path="reports" element={<Reports />} />
          <Route path="status" element={<Navigate to="/admin/status-page" replace />} />{/* address until 3.0.x */}
          <Route path="alerts" element={<Alerts intro="alerts.introOpen"><Open /></Alerts>} />
          <Route path="alerts/history" element={<Alerts intro="alerts.introHistory"><History /></Alerts>} />
          <Route path="alerts/rules" element={<Alerts intro="alerts.introRules"><Rules /></Alerts>} />
          <Route path="alerts/maintenance" element={<Alerts intro="alerts.introMaintenance"><Maintenance /></Alerts>} />
          <Route path="alerts/channels" element={<Protected stage="full" requiredRole="admin"><Alerts intro="alerts.introChannels"><Channels /></Alerts></Protected>} />
          <Route path="admin" element={<Protected stage="full" requiredRole="admin"><Outlet /></Protected>}>
            <Route index element={<Navigate to="users" replace />} />
            <Route path="servers" element={<Admin title="pages.servers" intro="admin.introServers"><Server /></Admin>} />
            <Route path="users" element={<Admin title="pages.users" intro="admin.introUsers"><Users /></Admin>} />
            <Route path="roles" element={<Navigate to="/admin/users" replace />} />{/* address until 3.0.x */}
            <Route path="tokens" element={<Admin title="pages.tokens" intro="admin.introTokens"><Tokens /></Admin>} />
            <Route path="audit" element={<Admin title="pages.audit" intro="admin.introAudit"><Audit /></Admin>} />
            <Route path="status-page" element={<Admin title="statusPage.title" intro="statusPage.intro"><Status /></Admin>} />
            <Route path="status-page/public" element={<Admin title="pages.statusPublic" intro="statusPage.introPublic"><PublicPage /></Admin>} />
            <Route path="import-export" element={<Admin title="pages.importExport" intro="config.intro"><ImportExport /></Admin>} />
            <Route path="configuration" element={<Navigate to="/admin/import-export" replace />} />{/* address until 3.0.x */}
            <Route path="help" element={<Admin title="pages.help" intro="help.intro"><Help /></Admin>} />
            <Route path="sso" element={<Admin title="pages.sso" intro="admin.introSso"><SsoProviders /></Admin>} />
          </Route>
          <Route path="account" element={<Account />}>
            <Route index element={<AccountDetails />} />
            <Route path="security" element={<AccountSecurity />} />
            <Route path="settings" element={<AccountSettings />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </ErrorBoundary>
  )
}

export function App() {
  return (
    <AppearanceProvider>
      <BrowserRouter>
        <SessionProvider>
          <FocusOnNavigate />
          <AppRoutes />
        </SessionProvider>
      </BrowserRouter>
    </AppearanceProvider>
  )
}
