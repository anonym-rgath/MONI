import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router'
import { Protected } from './auth/Guard'
import { SessionProvider } from './auth/Session'
import { Setup } from './pages/signin/Setup'
import { Login } from './pages/signin/Login'
import { TwoFactorRoute } from './pages/signin/TwoFactorSetup'
import { SecondFactor } from './pages/signin/SecondFactor'
import { Account, AccountDetails, AccountSettings, AccountSecurity } from './pages/account/Account'
import { Alerts } from './pages/alerts/Alerts'
import { Channels } from './pages/alerts/Channels'
import { Open } from './pages/alerts/Open'
import { Rules } from './pages/alerts/Rules'
import { History } from './pages/alerts/History'
import { Overview } from './pages/overview/Overview'
import { SsoProviders } from './pages/admin/SsoProviders'
import { Audit } from './pages/admin/Audit'
import { Users } from './pages/admin/Users'
import { Roles } from './pages/admin/Roles'
import { Server } from './pages/admin/Servers'
import { Tokens } from './pages/admin/Tokens'
import { Admin } from './pages/admin/Admin'
import { AppearanceProvider } from './ui/Appearance'
import { FocusOnNavigate } from './ui/FocusOnNavigate'
import { t } from './strings/en'
import { ErrorBoundary } from './ui/ErrorBoundary'
import { Loading } from './ui/Loading'
import { Frame } from './ui/Frame'
import { legacyPath } from './legacyPath'

// Recharts lives only here; the page loads on demand so the main bundle stays small.
const ServerDetail = lazy(() => import('./pages/server/ServerDetail').then((m) => ({ default: m.ServerDetail })))
// The tab contents share one chunk (Tabs.tsx pulls in the charts); the layout part loads them through Outlet.
const tab = (name: 'Summary' | 'ContainersTab' | 'FileSystemsTab' | 'NetworkTab' | 'AlertsTab') =>
  lazy(() => import('./pages/server/Tabs').then((m) => ({ default: m[name] })))
const Summary = tab('Summary')
const ContainersTab = tab('ContainersTab')
const FileSystemsTab = tab('FileSystemsTab')
const NetworkTab = tab('NetworkTab')
const AlertsTab = tab('AlertsTab')

// Unknown paths: German paths from 2.x lead to their English page, everything else to the overview.
const Fallback = () => {
  const { pathname, search } = useLocation()
  return <Navigate to={legacyPath(pathname, search)} replace />
}

// All routes from D9. The outer error boundary is the last one, mainly for the sign-in pages without a frame.
export function AppRoutes() {
  return (
    <ErrorBoundary>
      <Routes>
        <Route path="login" element={<Protected stage="none"><Login /></Protected>} />
        <Route path="setup" element={<Protected stage="none"><Setup /></Protected>} />
        <Route path="login/second-factor" element={<Protected stage="mfa"><SecondFactor /></Protected>} />
        <Route path="setup/two-factor" element={<TwoFactorRoute />} />
        <Route element={<Protected stage="full"><Frame><Outlet /></Frame></Protected>}>
          <Route index element={<Overview />} />
          <Route path="server/:id" element={<ErrorBoundary><Suspense fallback={<Loading text={t('server.loading')} />}><ServerDetail /></Suspense></ErrorBoundary>}>
            <Route index element={<Summary />} />
            <Route path="containers" element={<ContainersTab />} />
            <Route path="file-systems" element={<FileSystemsTab />} />
            <Route path="network" element={<NetworkTab />} />
            <Route path="alerts" element={<AlertsTab />} />
          </Route>
          <Route path="alerts" element={<Alerts><Open /></Alerts>} />
          <Route path="alerts/history" element={<Alerts><History /></Alerts>} />
          <Route path="alerts/rules" element={<Alerts><Rules /></Alerts>} />
          <Route path="alerts/channels" element={<Protected stage="full" requiredRole="admin"><Alerts><Channels /></Alerts></Protected>} />
          <Route path="admin" element={<Protected stage="full" requiredRole="admin"><Outlet /></Protected>}>
            <Route index element={<Navigate to="users" replace />} />
            <Route path="servers" element={<Admin title="pages.manageServers"><Server /></Admin>} />
            <Route path="users" element={<Admin title="pages.users"><Users /></Admin>} />
            <Route path="roles" element={<Admin title="pages.roles"><Roles /></Admin>} />
            <Route path="tokens" element={<Admin title="pages.tokens"><Tokens /></Admin>} />
            <Route path="audit" element={<Admin title="pages.audit"><Audit /></Admin>} />
            <Route path="sso" element={<Admin title="pages.sso"><SsoProviders /></Admin>} />
          </Route>
          <Route path="account" element={<Account />}>
            <Route index element={<AccountDetails />} />
            <Route path="security" element={<AccountSecurity />} />
            <Route path="settings" element={<AccountSettings />} />
          </Route>
        </Route>
        <Route path="*" element={<Fallback />} />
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
