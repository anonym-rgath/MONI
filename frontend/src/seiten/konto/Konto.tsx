import { useQueryClient } from '@tanstack/react-query'
import { useId, useState, type ReactNode } from 'react'
import { Outlet, useLocation } from 'react-router'
import { schluessel } from '../../api/abfragen'
import { api } from '../../api/client'
import type { Session } from '../../api/typen'
import { useSitzung } from '../../auth/Sitzung'
import { t } from '../../texte/de'
import { useDarstellung, type Wahl } from '../../ui/Darstellung'
import { Fehlergrenze } from '../../ui/Fehlergrenze'
import { Feld } from '../../ui/Feld'
import { Formular } from '../../ui/Formular'
import { Hinweis } from '../../ui/Hinweis'
import { fehlertext } from '../../ui/Meldungen'
import { Seitenkopf } from '../../ui/Seitenkopf'
import { useTitel } from '../../ui/useTitel'
import { ZweiFaktorKonto } from './ZweiFaktorKonto'

const WAHLEN: { wahl: Wahl; text: 'rahmen.auto' | 'rahmen.hell' | 'rahmen.dunkel'; vorschau: string }[] = [
  { wahl: 'auto', text: 'rahmen.auto', vorschau: 'bg-linear-to-r from-vorschau-hell from-50% to-vorschau-dunkel to-50%' },
  { wahl: 'hell', text: 'rahmen.hell', vorschau: 'bg-vorschau-hell' },
  { wahl: 'dunkel', text: 'rahmen.dunkel', vorschau: 'bg-vorschau-dunkel' },
]

export function Konto() {
  useTitel(t('seiten.konto'))
  const { user } = useSitzung()
  const { pathname } = useLocation()
  if (!user) return null
  return (
    <>
      <Seitenkopf
        titel={t('seiten.konto')}
        reiter={[
          { to: '/konto', text: t('konto.reiterDaten'), end: true },
          { to: '/konto/sicherheit', text: t('konto.reiterSicherheit') },
          { to: '/konto/einstellungen', text: t('konto.reiterEinstellungen') },
        ]}
        reiterLabel={t('konto.reiterLabel')}
      />
      {/* wie im Serverdetail: Kopf und Reiter bleiben, ein Reiterwechsel setzt die Grenze zurück */}
      <Fehlergrenze key={pathname}><Outlet /></Fehlergrenze>
    </>
  )
}

// Links Titel und Satz, rechts die Karte; auf schmalen Bildschirmen untereinander.
function Bereich({ titel, text, children }: { titel: string; text: string; children: ReactNode }) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-8">
      <div className="flex flex-col gap-1">
        <h2 id={id} className="m-0 text-[1.0625rem] font-medium">{titel}</h2>
        <p className="m-0 text-sm text-muted">{text}</p>
      </div>
      <div className="flex flex-col gap-4 karte p-5">{children}</div>
    </section>
  )
}

const Zeilen = ({ zeilen }: { zeilen: [string, string][] }) => (
  <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2">
    {zeilen.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="m-0">{v}</dd></div>)}
  </dl>
)

export function KontoDaten() {
  const { user } = useSitzung()
  if (!user) return null
  return (
    <>
      <Bereich titel={t('konto.profil')} text={t('konto.profilText')}>
        <Zeilen zeilen={[[t('konto.name'), user.name], [t('konto.email'), user.email]]} />
      </Bereich>
      <Bereich titel={t('konto.zugang')} text={t('konto.zugangText')}>
        <Zeilen zeilen={[
          [t('konto.rolle'), t(user.role === 'admin' ? 'rolle.admin' : 'rolle.betrachter')],
          [t('konto.art'), t(user.kind === 'oidc' ? 'konto.artOidc' : 'konto.artLokal')],
        ]} />
      </Bereich>
    </>
  )
}

export function KontoSicherheit() {
  const { user } = useSitzung()
  if (!user) return null
  if (user.kind === 'oidc') return <Hinweis>{t('konto.oidcHinweis', { anbieter: t('konto.anbieterAllgemein') })}</Hinweis>
  return (
    <>
      <Bereich titel={t('konto.passwortTitel')} text={t('konto.passwortText')}><Passwort /></Bereich>
      <Bereich titel={t('konto.zweiFaktorTitel')} text={t('konto.zweiFaktorText')}><ZweiFaktorKonto aktiv={user.totp_enabled} /></Bereich>
    </>
  )
}

export function KontoEinstellungen() {
  return <Bereich titel={t('konto.darstellungTitel')} text={t('konto.darstellungText')}><Darstellung /></Bereich>
}

function Passwort() {
  const [aktuell, setAktuell] = useState('')
  const [neu, setNeu] = useState('')
  const [fertig, setFertig] = useState(false)
  return (
    <>
      {fertig && <Hinweis>{t('konto.passwortGeaendert')}</Hinweis>}
      <Formular
        absenden={t('konto.passwortTitel')}
        onSubmit={async () => {
          setFertig(false)
          await api.post('/account/password', { current_password: aktuell, new_password: neu })
          setAktuell('')
          setNeu('')
          setFertig(true)
        }}
      >
        <Feld label={t('konto.passwortAktuell')} type="password" autoComplete="current-password" required value={aktuell} onChange={(e) => setAktuell(e.target.value)} />
        <Feld label={t('konto.passwortNeu')} type="password" autoComplete="new-password" required hinweis={t('konto.passwortHinweis')} value={neu} onChange={(e) => setNeu(e.target.value)} />
      </Formular>
    </>
  )
}

function Darstellung() {
  const { wahl, setzen } = useDarstellung()
  const qc = useQueryClient()
  const [meldung, setMeldung] = useState<{ fehler: boolean; text: string } | null>(null)
  async function waehlen(w: Wahl) {
    const vorher = wahl
    setzen(w)
    setMeldung(null)
    try {
      await api.put('/account/darstellung', { darstellung: w })
      qc.setQueryData<Session | null>(schluessel.sitzung, (s) => s && { ...s, user: { ...s.user, darstellung: w } })
      setMeldung({ fehler: false, text: t('konto.darstellungGespeichert') })
    } catch (e) {
      setzen(vorher)
      setMeldung({ fehler: true, text: fehlertext(e) })
    }
  }
  return (
    <>
    <div role="group" aria-label={t('rahmen.darstellung')} className="grid grid-cols-3 gap-3">
      {WAHLEN.map((o) => (
        <label key={o.wahl} className="flex min-h-11 cursor-pointer flex-col gap-2 rounded-lg border border-border p-2 has-checked:border-accent has-checked:ring-2 has-checked:ring-accent has-focus-visible:outline-2 has-focus-visible:outline-accent">
          <span aria-hidden="true" className={`h-12 rounded-md border border-border ${o.vorschau}`} />
          <span className="flex items-center gap-2">
            <input type="radio" name="darstellung" checked={wahl === o.wahl} onChange={() => void waehlen(o.wahl)} className="size-5 accent-accent" />
            {t(o.text)}
          </span>
        </label>
      ))}
    </div>
    {meldung?.fehler && <Hinweis art="fehler">{meldung.text}</Hinweis>}
    <p role="status" className="m-0 min-h-5 text-sm text-muted">{meldung && !meldung.fehler ? meldung.text : ''}</p>
    </>
  )
}
