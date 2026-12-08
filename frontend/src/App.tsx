import { lazy, Suspense } from 'react'
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router'
import { Geschuetzt } from './auth/Waechter'
import { SitzungProvider } from './auth/Sitzung'
import { Einrichtung } from './seiten/anmeldung/Einrichtung'
import { Login } from './seiten/anmeldung/Login'
import { ZweiFaktorRoute } from './seiten/anmeldung/ZweiFaktorEinrichten'
import { ZweiterFaktor } from './seiten/anmeldung/ZweiterFaktor'
import { Konto, KontoDaten, KontoEinstellungen, KontoSicherheit } from './seiten/konto/Konto'
import { Alarme } from './seiten/alarme/Alarme'
import { Kanaele } from './seiten/alarme/Kanaele'
import { Offen } from './seiten/alarme/Offen'
import { Regeln } from './seiten/alarme/Regeln'
import { Verlauf } from './seiten/alarme/Verlauf'
import { Uebersicht } from './seiten/uebersicht/Uebersicht'
import { Anmeldeanbieter } from './seiten/verwaltung/Anmeldeanbieter'
import { Audit } from './seiten/verwaltung/Audit'
import { Benutzer } from './seiten/verwaltung/Benutzer'
import { Rollen } from './seiten/verwaltung/Rollen'
import { Server } from './seiten/verwaltung/Server'
import { Tokens } from './seiten/verwaltung/Tokens'
import { Verwaltung } from './seiten/verwaltung/Verwaltung'
import { DarstellungProvider } from './ui/Darstellung'
import { FokusNachWechsel } from './ui/FokusNachWechsel'
import { t } from './texte/de'
import { Fehlergrenze } from './ui/Fehlergrenze'
import { Ladezustand } from './ui/Ladezustand'
import { Rahmen } from './ui/Rahmen'

// Recharts steckt nur hier; die Seite lädt erst bei Bedarf, damit der Hauptteil klein bleibt.
const Serverdetail = lazy(() => import('./seiten/server/Serverdetail').then((m) => ({ default: m.Serverdetail })))
// Die Reiter-Inhalte liegen im selben Chunk (Reiter.tsx zieht die Diagramme); der Layout-Teil lädt sie über Outlet nach.
const reiter = (name: 'Ueberblick' | 'ContainerReiter' | 'DateisystemeReiter' | 'NetzwerkReiter' | 'AlarmeReiter') =>
  lazy(() => import('./seiten/server/Reiter').then((m) => ({ default: m[name] })))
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
