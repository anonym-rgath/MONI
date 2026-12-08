# Moni 2.2 Schritt 1 – Neuer Aufbau der Manager-Oberfläche – Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Der Manager bekommt Seitenleiste, einheitliche Kopfzeile, eine neue Übersicht (Kennzahlen, Diagramm über alle Server, Servertabelle) und ein Serverdetail mit Reitern als Routen – mit den Daten, die es heute schon gibt – und wird als `2.2.0-rc.1` veröffentlicht.

**Architecture:** Umbau der bestehenden React-Seiten. `Rahmen.tsx` wird zum Layout aus `Seitenleiste` und Inhaltsbereich; eine neue Komponente `Seitenkopf` ersetzt die handgebauten Kopfzeilen von Übersicht, Serverdetail, Alarme, Verwaltung und Konto. Das Serverdetail wird zur Layout-Route mit Unterrouten je Reiter, der Zeitraum liegt im Layout und geht per Outlet-Kontext an die Reiter. Kein neues Framework, keine neue Abhängigkeit.

**Tech Stack:** React 19, react-router 8, TanStack Query, Tailwind 4 (Tokens aus `frontend/src/stil/tokens.css`), Recharts, Vitest + Testing Library + msw, Playwright (E2E mit axe).

**Spec:** `docs/superpowers/specs/2026-12-08-moni-2-2-redesign-netzwerk-design.md` (Abschnitte 2 „Oberfläche“, 5, 6 „Oberfläche“, 7 Schritt 1). Entwürfe: Design-Leinwand „Moni Manager Redesign“ (Übersicht, Serverdetail).

## Global Constraints

- Alle Farben nur in `frontend/src/stil/tokens.css`, alle Texte nur in `frontend/src/texte/de.ts`.
- Schriften bleiben IBM Plex Sans (Text) und JetBrains Mono (Zahlen, Utility `num`); Statusfarben `ok`/`warn`/`crit` aus den Tokens.
- Keine Verläufe, Leuchteffekte, Emoji; Gewichte 400/500, 600 nur selten (UI-Audit vom 2026-12-02).
- Barrierefreiheit: axe im E2E ohne Verstöße (WCAG 2.2 AA), volle Tastaturbedienung, Kontrast 4,5:1, Ziele ≥ 44 px auf Touch, echte `<a>`/`<button>`.
- Jede heutige Ansicht und Aktion bleibt erreichbar (Anti-Ziel „Verlust von Funktionen“).
- Neue Abhängigkeiten nur, wenn unvermeidbar, exakt gepinnt und mindestens 14 Tage alt (dieser Plan braucht keine).
- Helle und dunkle Darstellung bleiben wählbar (`DarstellungWahl`), beide mit derselben Struktur.
- Backend und API bleiben unverändert.
- Prüfen vor jedem Commit: `cd frontend && npm run lint && npm run typecheck && npx vitest run`.

## Review Focus

1. **Betrachter-Rolle:** Ein Betrachter sieht weder „Verwaltung“ noch „Server koppeln“, weder in der Seitenleiste noch in Kopfzeilen (Test in Task 1 und Task 3).
2. **Keine Server:** Seitenleiste zeigt in der Gruppe „Server“ einen Leerhinweis, die Übersicht ihren Leerzustand ohne leere Tabelle oder Diagramm (Test in Task 1 und Task 3).
3. **Viele Server:** Bei mehr als 8 Servern zeigt das Übersichtsdiagramm nur die 8 dringlichsten und nennt „+ n weitere“; die Seitenleiste bleibt scrollbar statt die Seite zu sprengen (Test in Task 3).
4. **Schmaler Bildschirm (390 px):** Seitenleiste nur über einen Menüknopf mit `aria-expanded`, kein waagrechtes Scrollen der Seite (Test in Task 1, Sichtprüfung in Task 6).
5. **Direkter Link auf einen Reiter eines unbekannten Servers** (`/server/999/netzwerk`) zeigt „Server nicht gefunden“ wie heute `/server/999` (Test in Task 4).

---

### Task 1: Seitenleiste und Rahmen

**Files:**
- Create: `frontend/src/ui/Seitenleiste.tsx`
- Modify: `frontend/src/ui/Rahmen.tsx` (Layout: Seitenleiste + `<main>`), `frontend/src/texte/de.ts` (Gruppe `rahmen`)
- Modify: `frontend/src/seiten/uebersicht/Serverkarte.tsx` → `MARKE` nach `frontend/src/seiten/uebersicht/marke.ts` verschieben (Serverkarte entfällt in Task 3; `Serverdetail.tsx` importiert dann `MARKE` aus `marke.ts`)
- Test: `frontend/src/ui/Rahmen.test.tsx`

**Interfaces:**
- Consumes: `useServer()`, `useAlarme()` (`api/abfragen.ts`), `zustand()`/`sortiere()` (`seiten/uebersicht/dringlichkeit.ts`), `useSitzung()`, `DarstellungWahl`.
- Produces: `export function Seitenleiste({ offen, onSchliessen }: { offen: boolean; onSchliessen: () => void })`; `export const MARKE` in `marke.ts` (unveränderter Inhalt). `Rahmen` behält seine Signatur `({ children })`.

Aufbau der Seitenleiste (von oben nach unten, wie Entwurf „Übersicht“):
1. Logo `moni` (wie heute, ohne Versionsnummer).
2. Suchfeld „Server suchen“ (filtert die Gruppe „Server“ nach Name, ohne Groß/Klein); `⌘K`/`Strg+K` setzt den Fokus darauf (Listener auf dem Suchfeld-Container per `useEffect` am `document`, entfernt beim Unmount).
3. `nav` „Hauptnavigation“: Übersicht, Alarme mit Zähler offener Alarme (nur Zahl > 0, wie heute).
4. Gruppe „Server“: je Server ein Link `/server/:id` mit Statuspunkt (Farbe aus `MARKE[zustand].ton`, dazu `sr-only`-Text des Zustands), Name, rechts Art („Manager“, „mTLS“, „Token“); für Admins darunter „Server koppeln“ (`/verwaltung/server?koppeln=1`). Ohne Server: Text `rahmen.keineServer`.
5. Für Admins: Knopf „Verwaltung“ (`aria-expanded`, `aria-controls`), darunter `nav` mit `aria-label` `verwaltung.navLabel` und den fünf heutigen Links. Aufgeklappt, wenn die Route mit `/verwaltung` beginnt oder der Nutzer aufklappt.
6. Unten: Name/Rolle als Link `/konto`, `DarstellungWahl`, Knopf „Abmelden“.

Unter `md` (768 px) ist die Seitenleiste ausgeblendet; eine schmale Kopfzeile in `Rahmen` zeigt Logo und Menüknopf „Menü“ (`aria-expanded`, `aria-controls="seitenleiste"`). Offen liegt die Seitenleiste als Ebene über dem Inhalt; Escape und jeder Navigationsklick schließen sie (`onSchliessen`).

- [ ] **Step 1: Failing tests in `Rahmen.test.tsx`**

```tsx
test('Seitenleiste zeigt Server mit Zustand und Art', async () => {
  // msw: zwei Server (pi4gath lokal ok, srv-rg token kritisch)
  await zeigeRahmen(sitzungAdmin)
  const gruppe = await screen.findByRole('list', { name: 'Server' })
  expect(within(gruppe).getByRole('link', { name: /pi4gath.*OK/ })).toHaveAttribute('href', '/server/1')
  expect(within(gruppe).getByRole('link', { name: /srv-rg.*Kritisch/ })).toBeInTheDocument()
})
test('Suche filtert die Server und Strg+K fokussiert sie', async () => { /* tippen "srv" → nur srv-rg; keyboard('{Control>}k{/Control}') → Suchfeld fokussiert */ })
test('Verwaltung klappt auf und ist auf /verwaltung/... offen', async () => { /* Knopf aria-expanded false→true; zeigeRahmen auf /verwaltung/tokens → true, Link „API-Tokens“ aria-current=page */ })
test('Betrachter sieht weder Verwaltung noch Server koppeln', async () => { /* sitzungBetrachter → queryByRole('button',{name:'Verwaltung'}) null, queryByRole('link',{name:'Server koppeln'}) null */ })
test('ohne Server ein Hinweis statt leerer Liste', async () => { /* msw [] → getByText(t('rahmen.keineServer')) */ })
test('Menüknopf öffnet und Escape schließt die Seitenleiste', async () => { /* button 'Menü' aria-expanded false→true→(Escape) false */ })
```
Bestehende Tests in `Rahmen.test.tsx` (Alarmzähler, Profil, Abmelden) bleiben und werden an die neue Lage angepasst, nicht gelöscht.

- [ ] **Step 2:** `cd frontend && npx vitest run src/ui/Rahmen.test.tsx` → FAIL (keine Seitenleiste).
- [ ] **Step 3:** `marke.ts` anlegen (Inhalt von `MARKE`), Importe umstellen; `Seitenleiste.tsx` und neuen `Rahmen.tsx` bauen; Texte in `de.ts` (`rahmen.suchen`, `rahmen.serverGruppe`, `rahmen.keineServer`, `rahmen.menue`, `rahmen.verwaltung` vorhanden, `rahmen.serverArt*`).
- [ ] **Step 4:** Tests grün; dazu `npx vitest run` (alle), Lint, Typecheck.
- [ ] **Step 5:** Commit `feat(ui): Seitenleiste mit Servern, Suche und aufklappbarer Verwaltung`

### Task 2: Seitenkopf für alle Seiten

**Files:**
- Create: `frontend/src/ui/Seitenkopf.tsx`, Test `frontend/src/ui/Seitenkopf.test.tsx`
- Modify: `frontend/src/seiten/alarme/Alarme.tsx`, `frontend/src/seiten/verwaltung/Verwaltung.tsx` (Reiter-`nav` entfällt, die Links sind jetzt in der Seitenleiste), `frontend/src/seiten/konto/Konto.tsx`
- Test: `frontend/src/seiten/verwaltung/verwaltung.test.tsx`, `frontend/src/seiten/alarme/alarme.test.tsx` anpassen

**Interfaces:**
- Produces:
  ```ts
  export interface Brotkrume { text: string; to?: string }      // letzte ohne `to` = aktuelle Seite
  export interface Reiter { to: string; text: string; end?: boolean; zusatz?: string } // zusatz: Zähler in mono
  export function Seitenkopf(p: { titel: ReactNode; brotkrumen?: Brotkrume[]; reiter?: Reiter[]; reiterLabel?: string; aktionen?: ReactNode; unter?: ReactNode }): JSX.Element
  ```
- `titel` landet in `<h1 tabIndex={-1}>` (Fokusziel von `FokusNachWechsel` bleibt erhalten); Brotkrumen in `nav aria-label={t('rahmen.brotkrumen')}`, letzte mit `aria-current="page"`; Reiter als `NavLink` in `nav aria-label={reiterLabel}`; `aktionen` rechts, umbrechend; `unter` (z. B. Zustand/Meta-Zeile) unter dem Titel.

- [ ] **Step 1: Failing test `Seitenkopf.test.tsx`**: rendert Brotkrumen (Link + aktuelle Seite mit `aria-current`), genau ein `h1` mit `tabIndex=-1`, Reiter mit `aria-current="page"` auf der aktiven Route, Aktionen sichtbar.
- [ ] **Step 2:** Test läuft rot.
- [ ] **Step 3:** `Seitenkopf` bauen; Alarme (Reiter Offen/Verlauf/Regeln/Kanäle wie heute, `reiterLabel` `alarme.navLabel`), Verwaltung (Brotkrumen „Verwaltung / <Seite>“, kein Reiter), Konto (Titel) umstellen. In `verwaltung.test.tsx` sucht der Bereichs-Test die fünf Links jetzt in der Seitenleiste (`navigation` mit Name `verwaltung.navLabel`), Erwartungen sonst unverändert.
- [ ] **Step 4:** alle Frontend-Tests grün.
- [ ] **Step 5:** Commit `feat(ui): einheitlicher Seitenkopf mit Brotkrumen und Reitern`

### Task 3: Neue Übersicht

**Files:**
- Create: `frontend/src/seiten/uebersicht/Kennzahlleiste.tsx`, `frontend/src/seiten/uebersicht/Servertabelle.tsx`, `frontend/src/seiten/uebersicht/Lastdiagramm.tsx`
- Modify: `frontend/src/seiten/uebersicht/Uebersicht.tsx`; Delete: `frontend/src/seiten/uebersicht/Serverkarte.tsx` (nach Task 1 nur noch ohne `MARKE`)
- Test: `frontend/src/seiten/uebersicht/uebersicht.test.tsx` (Karten-Tests werden zu Tabellen-Tests, Abdeckung bleibt)

**Interfaces:**
- Consumes: `Seitenkopf` (Task 2), `MARKE` (`marke.ts`), `Statusmarke`, `sortiere`/`zustand`/`brauchtAufmerksamkeit`/`offeneAlarme`, `Aufmerksamkeit` (bleibt als Hinweis über der Tabelle, nur bei Problemen), `verlaufOptionen`, `punkteDerSerie`/`zusammenfuehren` (`seiten/server/verlaufsdaten.ts`), `BEREICHE` (`seiten/server/Verlauf.tsx`), `Zeitraum`.
- Produces: `Kennzahlleiste({ server, alarme, jetzt })`, `Servertabelle({ server, alarme, jetzt })` (sortiert, Filter-Chips „Alle n“/„Probleme n“ als `aria-pressed`-Knöpfe), `Lastdiagramm({ server, bereichMs })` mit `MAX_LINIEN = 8`.

Inhalte:
- Kopf: Titel „Übersicht“, unter dem Titel die heutige Zeile `uebersicht.kopf` („n Server · aktualisiert vor …“), Aktionen: `Zeitraum` (Standard 24 Std., gilt für das Diagramm) und für Admins „Server koppeln“.
- Kennzahlen: Server (Anzahl; darunter „alle erreichbar“ oder „n brauchen Aufmerksamkeit“), Offene Alarme (Anzahl `state === 'firing'`), Container (Summe `summary.containers_running` / `containers_total`, „keine Daten“, wenn bei keinem Server vorhanden), Zuletzt aktualisiert (`vor(...)` aus `servers.dataUpdatedAt`).
- Diagramm „CPU-Auslastung“: je Server eine Linie aus `moni_host_cpu_usage_percent` im gewählten Zeitraum; erste Linie Akzent, weitere in neutralen Stufen mit Strichmustern (wie `Diagramm.tsx`, D11); eigene Legende; mehr als 8 Server → die 8 ersten nach `sortiere`, Text „+ n weitere“.
- Tabelle: Spalten Name (Link mit Name und Art, z. B. „Manager · lokal“ – der E2E-Test klickt diesen Text), Status (`Statusmarke`), CPU, RAM, Speicher (Ort im `title`), Container (`laufen/gesamt`), Zuletzt; fehlende Werte „keine Daten“; Stumm/Deaktiviert wie heute als Status.

- [ ] **Step 1: Failing tests** (`uebersicht.test.tsx`), u. a.:
  - `Tabelle sortiert nach Dringlichkeit und verlinkt Name samt Art` (`getByRole('link', { name: /Manager · lokal/ })` → `href="/server/1"`).
  - `Filter Probleme zeigt nur Server mit Aufmerksamkeitsbedarf` (Knopf `aria-pressed`).
  - `Kennzahlen zählen Server, offene Alarme und Container` (Werte aus msw-Fixtures; ohne summary „keine Daten“).
  - `Diagramm zeigt höchstens 8 Server und nennt den Rest` (10 Server → 8 Legenden-Einträge, Text „+ 2 weitere“).
  - `ohne Server: Leerzustand, keine Tabelle, kein Diagramm`.
  - `Betrachter sieht keinen Knopf Server koppeln`.
  - Bestehende Tests zu „keine Daten statt NaN“, Schwellen, Stummschaltung bleiben sinngemäß (auf Tabellenzeilen).
- [ ] **Step 2:** rot.
- [ ] **Step 3:** Komponenten bauen, `Uebersicht.tsx` umstellen, `Serverkarte.tsx` löschen.
- [ ] **Step 4:** alle Frontend-Tests grün.
- [ ] **Step 5:** Commit `feat(ui): Übersicht mit Kennzahlen, Lastdiagramm und Servertabelle`

### Task 4: Serverdetail mit Reitern als Routen

**Files:**
- Modify: `frontend/src/App.tsx` (Route `server/:id` wird Layout mit Unterrouten), `frontend/src/seiten/server/Serverdetail.tsx`, `frontend/src/seiten/server/Verlauf.tsx` (CPU über die volle Breite), `frontend/src/seiten/server/Container.tsx` (Vorschau-Modus)
- Create: `frontend/src/seiten/server/Reiter.tsx` (die fünf Reiter-Inhalte), Test-Ergänzungen in `frontend/src/seiten/server/serverdetail.test.tsx`

**Interfaces:**
- Routen: `server/:id` (Index = Überblick), `server/:id/container`, `server/:id/dateisysteme`, `server/:id/netzwerk`, `server/:id/alarme`; alle unter dem lazy geladenen `Serverdetail` (Layout mit `<Outlet context={kontext} />`).
- Produces: `export interface ServerKontext { id: number; snapshot: Snapshot | undefined; bereich: BereichId; setBereich: (b: BereichId) => void; bereichMs: number }`, `export const useServerKontext = () => useOutletContext<ServerKontext>()`; `Container({ …, vorschau?: number })` zeigt mit `vorschau` nur die ersten n Zeilen und einen Link „Alle n ansehen“ auf `container`.
- Layout: `Seitenkopf` mit Brotkrumen „Übersicht / <Name>“, Titel mit `Statusmarke`, Meta-Zeile (Art, zuletzt gesehen) und Problemzeile wie heute in `unter`, Aktionen = heutige `Aktionen` (Admin), Reiter (Container mit Anzahl als `zusatz`). Der Zeitraum steht im Überblick und Netzwerk-Reiter über den Diagrammen und bleibt beim Reiterwechsel erhalten.
- Überblick: `Kennzahlen`, `Verlauf` (CPU volle Breite, darunter RAM, Netzwerk, Temperatur im Raster), `Container` mit `vorschau={5}`. Container-Reiter: `Container` vollständig. Dateisysteme: `Dateisysteme`. Netzwerk: Netzwerk-Diagramm aus `Verlauf` plus Tabelle `Netzwerk`. Alarme: offene Alarme dieses Servers (`offeneAlarme(server, alarme)` aus `dringlichkeit.ts`) und sein Verlauf (`useAlarmVerlauf(id)`), Link „Alle Alarme“.

- [ ] **Step 1: Failing tests** (`serverdetail.test.tsx`):
  - `Reiter sind Links mit aria-current und behalten den Zeitraum` (auf 7 Tage stellen, Reiter Netzwerk, zurück zu Überblick → 7 Tage `aria-pressed`).
  - `Direktaufruf /server/1/dateisysteme zeigt nur die Dateisysteme`.
  - `Überblick zeigt höchstens 5 Container und verlinkt auf alle`.
  - `Unbekannter Server auch im Reiter: /server/999/netzwerk → „Server nicht gefunden“`.
  - `Alarme-Reiter zeigt nur Alarme dieses Servers`.
  - Bestehende Serverdetail-Tests laufen weiter (ggf. Pfad auf den passenden Reiter).
- [ ] **Step 2:** rot.
- [ ] **Step 3:** Routen, Layout, `Reiter.tsx`, `Verlauf`-Raster (`col-span-full` für CPU), `Container`-Vorschau umsetzen.
- [ ] **Step 4:** alle Frontend-Tests grün.
- [ ] **Step 5:** Commit `feat(ui): Serverdetail mit Reitern als Routen`

### Task 5: E2E, Darstellung und Doku

**Files:**
- Modify: `frontend/e2e/smoke.spec.ts` (Navigation: „Verwaltung“ ist jetzt ein Knopf, die Unterseiten Links in der Seitenleiste; Serverdetail-Reiter einmal öffnen und mit axe prüfen), `frontend/src/stil/tokens.css` (nur falls Kontrast oder Seitenleisten-Fläche es verlangen: eigener Token `--sidebar`), `README.md` und `docs/` nur wo sie die Oberfläche beschreiben (`grep -rn "oben\|Leiste\|Karte" docs README.md` prüfen)
- Test: E2E läuft in der CI gegen den echten Stack

- [ ] **Step 1:** `smoke.spec.ts` anpassen: Verwaltung über `getByRole('button', { name: 'Verwaltung' })` aufklappen, dann Link „Server“; zusätzlich Seiten `Serverdetail: Netzwerk` und `Serverdetail: Container` in die axe-Schleife (hell und dunkel).
- [ ] **Step 2:** Lokal: Manager-Image bauen und mit Testkonto rendern (Vorgehen wie beim UI-Audit am 2026-12-02: Wegwerf-Container, `scripts/ci/_moni.py setup_admin`, Playwright-Screenshots) – Übersicht, Serverdetail, Verwaltung, mobil 390 px, hell und dunkel; mit den Entwürfen vergleichen, Abweichungen beheben.
- [ ] **Step 3:** Doku an den neuen Aufbau anpassen, `python3 scripts/ci/check_docs.py` grün.
- [ ] **Step 4:** Commit `test(e2e): neuer Aufbau mit axe in beiden Darstellungen` (und `docs:` falls Doku geändert).

### Task 6: Release-Kandidat 2.2.0-rc.1

**Files:**
- Modify: `backend/moni/__init__.py`, `frontend/package.json`, `frontend/package-lock.json` (Zeilen 3 und 9), `compose.agent.yaml`, `compose.manager.yaml`, `CHANGELOG.md`, `docs/api/openapi-*.json`

- [ ] **Step 1:** Version in den fünf Quellen auf `2.2.0-rc.1`, CHANGELOG-Abschnitt `[2.2.0-rc.1] – <Datum>` („Neuer Aufbau der Oberfläche“, Liste der sichtbaren Änderungen, „keine Migration“), OpenAPI neu erzeugen (Befehle in `docs/api.md`).
- [ ] **Step 2:** `python3 scripts/ci/check_version.py v2.2.0-rc.1`, `check_docs.py`, Backend-Suite, Frontend komplett, beide Images bauen, Smoke, Trivy.
- [ ] **Step 3:** PR öffnen; nach grüner CI und Zustimmung des Betreibers mergen; den Tag `v2.2.0-rc.1` setzt der Betreiber.
- [ ] **Step 4:** Release-Lauf prüfen (Pre-release, nur Tag `2.2.0-rc.1`, `latest` unverändert, cosign), dann rc in der lokalen Testumgebung ausprobieren.
