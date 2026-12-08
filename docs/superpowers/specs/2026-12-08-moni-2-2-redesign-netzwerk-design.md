# Moni 2.2 – Neuer Aufbau der Oberfläche und Netzwerküberwachung

Stand: 2026-12-08. Entwürfe: Design-Leinwand „Moni Manager Redesign“ (Übersicht, Serverdetail).

## 1. Absicht und Warum

Der Manager wirkt heute statisch und dicht: eine Leiste oben mit drei Punkten, Inhalte als gleich große Karten
untereinander. Der Betreiber möchte einen moderneren, aufgeräumten Aufbau wie in gängigen Monitoring-Werkzeugen
(Vorbild: LangSmith-Dashboard): mehr Struktur, alles Wichtige auf einen Blick, mehr Möglichkeiten zum Klicken, die
Navigation links.

Gleichzeitig soll Moni mehr über den Netzwerkverkehr sagen: wie viel und wie sauber Daten fließen, welcher
Container wie viel überträgt, und wer von außen auf die Dienste zugreift.

## 2. Ziele

**Oberfläche**
- Seitenleiste links mit Suche, Hauptpunkten (Übersicht, Alarme mit Zähler), Gruppe „Server“ (jeder Server mit
  Live-Statuspunkt, „Server koppeln“) und einem Oberpunkt „Verwaltung“, der aufklappt und nur Admins zeigt. Unten
  Profil mit Darstellung, Konto und Abmelden.
- Jede Seite: Brotkrumen, Titel mit Reitern, rechts Zeitraum und Hauptaktion.
- Übersicht: Kennzahl-Karten (Server, offene Alarme, Container, Abruf), ein großes Diagramm über alle Server,
  Servertabelle mit Filter-Chips.
- Serverdetail: Reiter Überblick, Container, Dateisysteme, Netzwerk, Alarme. Überblick mit Kennzahl-Karten, einem
  großen CPU-Diagramm mit Warnschwelle und Vergrößern, kleineren Diagrammen für RAM und Netzwerk, Container-Tabelle.
- Helle Darstellung nach den Entwürfen, die dunkle bleibt wählbar und erhält dieselbe Struktur.
- Auf schmalen Bildschirmen klappt die Seitenleiste in ein Menü; Tabellen scrollen in ihrem Kasten.

**Netzwerk – Stufe 1: Kennzahlen**
- Je Schnittstelle zusätzlich Pakete, Fehler und verworfene Pakete (empfangen und gesendet).
- Verkehr je Container wird als Verlauf gespeichert (heute nur als Momentwert erfasst, nicht gespeichert).
- Anzahl der TCP-Verbindungen nach Zustand und lauschende Sockets (Zählwerte, keine Adressen).
- Standardalarme für Schnittstellen-Fehler und verworfene Pakete.
- Reiter „Netzwerk“ im Serverdetail zeigt das alles.

**Netzwerk – Stufe 3: Anfragen von außen**
- Eingehende Web-Anfragen je öffentlichem Hostnamen: Anzahl, Statuscode-Klassen, Top-Länder, von Cloudflare
  blockierte Anfragen, im gewählten Zeitraum.
- Quelle zuerst die Cloudflare-API (Analytics), weil beim Betreiber aller Verkehr von außen über Cloudflare läuft.
- Eigener Bereich in der Seitenleiste („Zugriffe“) und je Server, wenn ein Hostname einem Server zugeordnet ist.

## 3. Nicht-Ziele (diese Version)

- Stufe 2 (Liste offener Verbindungen mit IP-Adressen) und jedes Mitschneiden einzelner Verbindungen.
- Auswertung des Traefik-Zugriffslogs (später als zweite Quelle für Stufe 3 möglich).
- Frei gestaltbare Dashboards, Drag-and-drop von Karten.
- Änderungen an mTLS, Kopplung, Anmeldung.

## 4. Anti-Ziele

- Neue Rechte für Agent oder Manager: kein Host-Netzwerk, keine Capabilities, kein Kernel-Tracing.
  `cap_drop: ALL` und das schreibgeschützte Dateisystem bleiben.
- Personenbezogene Daten speichern: Stufe 3 speichert keine einzelnen IP-Adressen, nur von Cloudflare
  zusammengefasste Zahlen.
- Ein Cloudflare-Token mit Schreibrechten oder Zugriff auf mehr als die nötigen Zonen.
- Verlust von Funktionen der heutigen Oberfläche (jede heutige Ansicht und Aktion hat einen Platz im neuen Aufbau).
- Zurück zum KI-Look: keine Verläufe, Leuchteffekte, Emoji (Ergebnis des UI-Audits vom 2026-12-02 bleibt gültig).

## 5. Rahmenbedingungen

- Schriften und Statusfarben bleiben (IBM Plex Sans, JetBrains Mono für Zahlen, ok/warn/crit aus den Tokens).
  Alle Farben weiter nur in `frontend/src/stil/tokens.css`, alle Texte in `frontend/src/texte/de.ts`.
- Barrierefreiheit wie bisher: axe-Prüfung im E2E-Test ohne Verstöße, Tastaturbedienung, Kontrast 4,5:1.
- Neue Abhängigkeiten nur, wenn unvermeidbar, exakt gepinnt und mindestens 14 Tage alt.
- Agent und Manager einer Hauptversion bleiben kompatibel: ein Manager 2.2 zeigt die neuen Netzwerkwerte nur, wenn
  der Agent sie liefert; ein Agent 2.1 funktioniert weiter (Werte „keine Daten“).
- Snapshot-Schema: neue Felder nur ergänzend; die Schema-Version steigt nur, wenn alte Manager sonst scheitern.

## 6. Entscheidungen

**Oberfläche**
- Umsetzung als Umbau der bestehenden React-Seiten, kein neues UI-Framework. `Rahmen.tsx` wird zur Seitenleiste;
  Seiten bekommen eine gemeinsame Kopfzeile (Brotkrumen, Titel, Reiter, Aktionen).
- Reiter im Serverdetail sind eigene Routen (`/server/:id/container` usw.), damit Links und Zurück funktionieren.
- Die Servertabelle der Übersicht ersetzt die Serverkarten; die Dringlichkeitssortierung und der Hinweis „braucht
  Aufmerksamkeit“ bleiben (als Filter-Chip „Probleme“ und als Hinweisleiste über der Tabelle).

**Runde 2 (Rückmeldung zu 2.2.0-rc.1, Entwürfe „Vorschlag 2“ auf der Design-Leinwand, Richtung am 08.12. bestätigt)**
- Die Seitenleiste bleibt, wie sie ist. Die Darstellungswahl (Auto/Hell/Dunkel) verschwindet aus der Seitenleiste und
  steht nur noch im Konto; die Anmeldeseite behält ihre eigene Wahl, weil dort noch kein Konto erreichbar ist.
- Das Konto bekommt drei Reiter als eigene Routen: Persönliche Daten (`/konto`: Name, E-Mail, Rolle, Kontoart),
  Sicherheit (`/konto/sicherheit`: Passwort, Zwei-Faktor, Wiederherstellungscodes; bei OIDC der Hinweis) und
  Einstellungen (`/konto/einstellungen`: Darstellung als drei Vorschaukacheln). Jeder Bereich: links Titel und ein
  Satz Erklärung, rechts eine Karte. Der Benutzerblock unten in der Seitenleiste führt ins Konto.
- Karten: weicher Rand (Schatten-Ring statt harter Linie), Radius 16 px, an einer Stelle definiert (Tailwind-Utility),
  Farben weiter nur aus den Tokens, auch für den dunklen Modus.
- Zeitraum-Wahl als Segment-Schalter in der Kopfzeile, gilt für die ganze Seite (Übersicht und Serverdetail).
- Diagramme: Fläche mit schwacher Füllung unter einer geglätteten Linie, nur eine dezente Hilfslinie, Achsen ohne
  Striche, aktueller Wert groß im Kartenkopf mit Durchschnitt und Spitze daneben, beim Überfahren senkrechte Linie,
  Punkte und eine Infobox mit Uhrzeit und allen Werten. Die zweite und weitere Reihen bleiben zusätzlich gestrichelt
  (keine Unterscheidung nur über Farbe).
- Übersicht: ein Diagramm mit Umschalter CPU/RAM (Speicher und Netzwerk über alle Server kommen mit Stufe 1);
  Servertabelle mit Mini-Kurve für CPU und Balken für RAM und Speicher.
- Die Netzwerk-Kennzahl in der Kennzahlleiste aus dem Entwurf kommt erst mit Stufe 1.

**Stufe 1**
- Quelle `/proc/1/net/dev` (schon gelesen) für Pakete, Fehler, Verwerfungen; `/proc/1/net/sockstat` und
  `sockstat6` für Verbindungszahlen. Beides funktioniert mit den heutigen Rechten (auf srv-rg geprüft).
- `/proc/1/net/…` zeigt nur den Netzwerk-Namensraum des Hosts. Container-Verbindungen zählen dort nicht mit: je
  Container liest Moni `/proc/<PID>/net/sockstat`, die PID steht in der Docker-Inspect-Antwort, die Moni schon holt.
  Ein Container im Host-Netzwerk wird nicht doppelt gezählt.
- Neue Metriken (Namen dem Builder überlassen, im Stil von `metrics_model.py`), Container-`rx_bytes`/`tx_bytes`
  werden in `flatten()` aufgenommen.
- Standardalarme: Fehler- und Verwerfungsrate je Schnittstelle über einer Schwelle für 5 Minuten (Schwellen dem
  Builder überlassen, mit Begründung im PR).

**Stufe 3**
- Der Manager fragt die Cloudflare-GraphQL-Analytics-API ab, im selben Takt wie die Verdichtung (nicht alle 15 s),
  und speichert stündliche Summen je Hostname in der vorhandenen Zeitreihen-Datenbank.
- Einrichtung in der Verwaltung: Cloudflare-Token (verschlüsselt gespeichert wie Agent-Tokens), Zonen werden aus dem
  Token gelesen, Hostnamen auswählbar. Ohne Token bleibt der Bereich ausgeblendet.
- Ausgehende Verbindung zu `api.cloudflare.com` läuft durch die vorhandene Zielprüfung (`netguard`).

## 7. Reihenfolge und Releases

1. **2.2.0-rc**: neuer Aufbau (Seitenleiste, Kopfzeile, Übersicht, Serverdetail mit Reitern) mit den heutigen Daten.
   **2.2.0-rc.2**: Runde 2 (Konto, Karten, Diagramme) und die offenen Punkte aus dem Review von rc.1.
2. Stufe 1 (Agent und Manager), danach Release 2.2.0.
3. Stufe 3 als 2.3.0, weil eine neue Ausgangsverbindung und Einrichtung dazukommen.

Jeder Schritt mit eigenem Plan, Tests und Gegenprobe, gerendertem Vorher/Nachher und rc-Probelauf.

## 8. Dem Builder überlassen

Genaue Metrik-Namen, Schwellen der neuen Alarme, Aufteilung in Komponenten, die Darstellung der Zugriffs-Statistik
(Diagramm oder Tabelle), Abfrage-Intervall der Cloudflare-API innerhalb der Grenzen ihres Kontingents.

## 9. Offen für den Betreiber

- Name des Bereichs für Stufe 3: „Zugriffe“ (Vorschlag) oder anders.
- Ob die Zuordnung Hostname → Server automatisch (über die Agent-URL) oder nur von Hand erfolgen soll.
