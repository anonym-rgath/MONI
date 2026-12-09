import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router'
import { Geschuetzt } from './auth/Guard'
import { SitzungProvider } from './auth/Session'
import { Einrichtung } from './pages/signin/Setup'
import { Login } from './pages/signin/Login'
import { ZweiFaktorRoute } from './pages/signin/TwoFactorSetup'
import { ZweiterFaktor } from './pages/signin/SecondFactor'
import { Konto, KontoDaten, KontoEinstellungen, KontoSicherheit } from './pages/account/Account'
import { Alarme } from './pages/alerts/Alerts'
import { Kanaele } from './pages/alerts/Channels'
import { Offen } from './pages/alerts/Open'
import { Regeln } from './pages/alerts/Rules'
import { Verlauf } from './pages/alerts/History'
import { Uebersicht } from './pages/overview/Overview'
import { Anmeldeanbieter } from './pages/admin/SsoProviders'
import { Audit } from './pages/admin/Audit'
import { Benutzer } from './pages/admin/Users'
import { Rollen } from './pages/admin/Roles'
import { Server } from './pages/admin/Servers'
import { Tokens } from './pages/admin/Tokens'
import { Verwaltung } from './pages/admin/Admin'
import { DarstellungProvider } from './ui/Appearance'
import { FokusNachWechsel } from './ui/FocusOnNavigate'
import { t } from './strings/en'
import { Fehlergrenze } from './ui/ErrorBoundary'
import { Ladezustand } from './ui/Loading'
import { Rahmen } from './ui/Frame'

// Recharts steckt nur hier; die Seite lädt erst bei Bedarf, damit der Hauptteil klein bleibt.
const Serverdetail = lazy(() => import('./pages/server/ServerDetail').then((m) => ({ default: m.Serverdetail })))
// Die Reiter-Inhalte liegen im selben Chunk (Reiter.tsx zieht die Diagramme); der Layout-Teil lädt sie über Outlet nach.
const reiter = (name: 'Ueberblick' | 'ContainerReiter' | 'DateisystemeReiter' | 'NetzwerkReiter' | 'AlarmeReiter') =>
  lazy(() => import('./pages/server/Tabs').then((m) => ({ default: m[name] })))
const Ueberblick = reiter('Ueberblick')
const ContainerReiter = reiter('ContainerReiter')
const DateisystemeReiter = reiter('DateisystemeReiter')
const NetzwerkReiter = reiter('NetzwerkReiter')
const AlarmeReiter = reiter('AlarmeReiter')

// Alle Routen aus D9. Die äußere Fehlergrenze ist die letzte, vor allem für die Anmeldeseiten ohne Rahmen.
export function Routen() {
  return (
    <Fehlergrenze>
      <Routes>
        <Route path="login" element={<Geschuetzt stage="none"><Login /></Geschuetzt>} />
        <Route path="einrichtung" element={<Geschuetzt stage="none"><Einrichtung /></Geschuetzt>} />
        <Route path="login/zweiter-faktor" element={<Geschuetzt stage="mfa"><ZweiterFaktor /></Geschuetzt>} />
        <Route path="einrichtung/zwei-faktor" element={<ZweiFaktorRoute />} />
        <Route element={<Geschuetzt stage="full"><Rahmen><Outlet /></Rahmen></Geschuetzt>}>
          <Route index element={<Uebersicht />} />
          <Route path="server/:id" element={<Fehlergrenze><Suspense fallback={<Ladezustand text={t('server.laden')} />}><Serverdetail /></Suspense></Fehlergrenze>}>
            <Route index element={<Ueberblick />} />
            <Route path="container" element={<ContainerReiter />} />
            <Route path="dateisysteme" element={<DateisystemeReiter />} />
            <Route path="netzwerk" element={<NetzwerkReiter />} />
            <Route path="alarme" element={<AlarmeReiter />} />
          </Route>
          <Route path="alarme" element={<Alarme><Offen /></Alarme>} />
          <Route path="alarme/verlauf" element={<Alarme><Verlauf /></Alarme>} />
          <Route path="alarme/regeln" element={<Alarme><Regeln /></Alarme>} />
          <Route path="alarme/kanaele" element={<Geschuetzt stage="full" rolle="admin"><Alarme><Kanaele /></Alarme></Geschuetzt>} />
          <Route path="verwaltung" element={<Geschuetzt stage="full" rolle="admin"><Outlet /></Geschuetzt>}>
            <Route index element={<Navigate to="benutzer" replace />} />
            <Route path="server" element={<Verwaltung titel="seiten.verwaltungServer"><Server /></Verwaltung>} />
            <Route path="benutzer" element={<Verwaltung titel="seiten.benutzer"><Benutzer /></Verwaltung>} />
            <Route path="rollen" element={<Verwaltung titel="seiten.rollen"><Rollen /></Verwaltung>} />
            <Route path="tokens" element={<Verwaltung titel="seiten.tokens"><Tokens /></Verwaltung>} />
            <Route path="audit" element={<Verwaltung titel="seiten.audit"><Audit /></Verwaltung>} />
            <Route path="anmeldung" element={<Verwaltung titel="seiten.anmeldung"><Anmeldeanbieter /></Verwaltung>} />
          </Route>
          <Route path="konto" element={<Konto />}>
            <Route index element={<KontoDaten />} />
            <Route path="sicherheit" element={<KontoSicherheit />} />
            <Route path="einstellungen" element={<KontoEinstellungen />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Fehlergrenze>
  )
}

export function App() {
  return (
    <DarstellungProvider>
      <BrowserRouter>
        <SitzungProvider>
          <FokusNachWechsel />
          <Routen />
        </SitzungProvider>
      </BrowserRouter>
    </DarstellungProvider>
  )
}
