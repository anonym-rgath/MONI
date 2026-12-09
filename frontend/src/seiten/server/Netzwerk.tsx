import { useQueries } from '@tanstack/react-query'
import { verlaufOptionen } from '../../api/abfragen'
import type { Snapshot, TcpZaehler, Verlauf } from '../../api/typen'
import { t } from '../../texte/de'
import { formatWert } from '../../texte/metriken'
import { Leerzustand } from '../../ui/Leerzustand'
import { Tabelle, Zeilenkopf, Zelle } from '../../ui/Tabelle'
import { istZahl } from './Kennzahlen'
import { punkteDerSerie, rateDerSerie, zuwachs } from './verlaufsdaten'

const FENSTER_MS = 10 * 60_000 // genug Rohpunkte für zwei Abstände, aber klein
const nv = t('server.nv')
const je = (w: number | undefined) => (w === undefined ? nv : `${formatWert('moni_network_receive_bytes', w)}/s`)
const zahl = (w: number | undefined) => (w === undefined ? nv : formatWert('moni_tcp_connections', w))

const serieVon = (daten: Verlauf | undefined, schluessel: string, name: string | undefined) => {
  const serie = daten?.series.find((s) => s.labels[schluessel] === name)
  return serie ? punkteDerSerie(serie.points) : undefined
}
// Letzte Rate aus den beiden jüngsten Punkten
const letzte = (daten: Verlauf | undefined, schluessel: string, name: string | undefined) => {
  const p = serieVon(daten, schluessel, name)
  return p ? rateDerSerie(p).at(-1)?.avg : undefined
}
// Zuwachs im Fenster; fehlt eine Seite ganz, bleibt der Wert unbekannt statt 0
const summe = (a: number | undefined, b: number | undefined) => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0))

export function Netzwerk({ serverId, snapshot }: { serverId: number; snapshot: Snapshot | undefined }) {
  // Je Zähler eine Abfrage für alle Interfaces bzw. Container
  const metriken = ['moni_network_receive_bytes', 'moni_network_transmit_bytes', 'moni_network_receive_packets', 'moni_network_transmit_packets', 'moni_network_receive_errors', 'moni_network_transmit_errors', 'moni_network_receive_drops', 'moni_network_transmit_drops', 'moni_container_network_receive_bytes', 'moni_container_network_transmit_bytes']
  const abfragen = useQueries({ queries: metriken.map((m) => verlaufOptionen(serverId, m, undefined, FENSTER_MS)) })
  const [rx, tx, rxP, txP, rxF, txF, rxV, txV, crx, ctx] = abfragen.map((a) => a.data)
  const delta = (daten: Verlauf | undefined, name: string | undefined) => { const p = serieVon(daten, 'interface', name); return p ? zuwachs(p) : undefined }
  // Virtuelle Schnittstellen ohne jeden Verkehr (bond0, tunl0 …) verdecken sonst die echten
  const liste = (snapshot?.host?.network ?? []).filter((n) => !(istZahl(n.rx_bytes) && istZahl(n.tx_bytes) && n.rx_bytes + n.tx_bytes === 0))
  const pakete = (name: string | undefined) => { const a = letzte(rxP, 'interface', name), b = letzte(txP, 'interface', name); return a === undefined || b === undefined ? undefined : a + b }

  const tcpZeilen: [string, string, TcpZaehler][] = [
    ...(snapshot?.host?.tcp ? [['__host', t('server.tcpHost'), snapshot.host.tcp] as [string, string, TcpZaehler]] : []),
    ...(snapshot?.containers ?? []).flatMap((c) => (c.status === 'running' && c.tcp && c.name ? [[`c:${c.name}`, c.name, c.tcp] as [string, string, TcpZaehler]] : [])),
  ]
  // Laufende Container aus dem Snapshot plus alle Namen mit Verlauf
  const containerNamen = [...new Set([...(snapshot?.containers ?? []).filter((c) => c.status === 'running').map((c) => c.name), ...(crx?.series ?? []).map((s) => s.labels.name), ...(ctx?.series ?? []).map((s) => s.labels.name)].filter((n): n is string => !!n))].sort()
  const hatVerkehr = containerNamen.some((n) => letzte(crx, 'name', n) !== undefined || letzte(ctx, 'name', n) !== undefined)

  return (
    <>
      {liste.length === 0 ? <Leerzustand text={t('server.keineSchnittstellen')} /> : (
        <Tabelle id="netzwerk-h" titel={t('server.netzwerk')} kopf={[t('server.schnittstelle'), t('server.empfangenJeS'), t('server.gesendetJeS'), t('server.paketeJeS'), t('server.fehler10'), t('server.verworfen10'), t('server.gesamt')]}>
          {liste.map((n, i) => (
            <tr key={`${n.interface}-${i}`} className="border-b border-border last:border-0">
              <Zeilenkopf>{n.interface ?? nv}</Zeilenkopf>
              <Zelle num>{je(letzte(rx, 'interface', n.interface))}</Zelle>
              <Zelle num>{je(letzte(tx, 'interface', n.interface))}</Zelle>
              <Zelle num>{zahl(pakete(n.interface))}</Zelle>
              <Zelle num>{zahl(summe(delta(rxF, n.interface), delta(txF, n.interface)))}</Zelle>
              <Zelle num>{zahl(summe(delta(rxV, n.interface), delta(txV, n.interface)))}</Zelle>
              <Zelle num>{istZahl(n.rx_bytes) && istZahl(n.tx_bytes) ? formatWert('moni_network_receive_bytes', n.rx_bytes + n.tx_bytes) : nv}</Zelle>
            </tr>
          ))}
        </Tabelle>
      )}
      {tcpZeilen.length === 0 ? <Leerzustand text={t('server.tcpLeer')} /> : (
        <Tabelle id="tcp-h" titel={t('server.tcpTitel')} kopf={[t('server.tcpQuelle'), t('server.tcpAufgebaut'), t('server.tcpLauschend'), t('server.tcpTimeWait'), t('server.tcpCloseWait'), t('server.tcpAndere')]}>
          {tcpZeilen.map(([key, name, z]) => (
            <tr key={key} className="border-b border-border last:border-0">
              <Zeilenkopf>{name}</Zeilenkopf>
              {[z.established, z.listen, z.time_wait, z.close_wait, z.other].map((w, i) => <Zelle key={i} num>{zahl(istZahl(w) ? w : undefined)}</Zelle>)}
            </tr>
          ))}
        </Tabelle>
      )}
      {!hatVerkehr ? <Leerzustand text={t('server.containerVerkehrLeer')} /> : (
        <Tabelle id="container-verkehr-h" titel={t('server.containerVerkehr')} kopf={[t('server.container'), t('server.empfangenJeS'), t('server.gesendetJeS')]}>
          {containerNamen.map((n) => (
            <tr key={n} className="border-b border-border last:border-0">
              <Zeilenkopf>{n}</Zeilenkopf>
              <Zelle num>{je(letzte(crx, 'name', n))}</Zelle>
              <Zelle num>{je(letzte(ctx, 'name', n))}</Zelle>
            </tr>
          ))}
        </Tabelle>
      )}
    </>
  )
}
