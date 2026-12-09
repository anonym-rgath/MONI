import { useBenutzer } from '../../api/abfragen'
import { t, type TextSchluessel } from '../../texte/en'
import { Hinweis } from '../../ui/Hinweis'
import { Ladezustand } from '../../ui/Ladezustand'
import { fehlertext } from '../../ui/Meldungen'

// Die zwei festen Rollen des Backends (admin, viewer); Rechte wie in den Routen geprüft.
const ROLLEN: { rolle: 'admin' | 'viewer'; name: TextSchluessel; text: TextSchluessel; darf: TextSchluessel[] }[] = [
  { rolle: 'admin', name: 'verwaltung.rolleAdmin', text: 'verwaltung.rolleAdminText',
    darf: ['verwaltung.darfLesen', 'verwaltung.darfServer', 'verwaltung.darfAlarme', 'verwaltung.darfBenutzer', 'verwaltung.darfTokens', 'verwaltung.darfAudit'] },
  { rolle: 'viewer', name: 'verwaltung.rolleBetrachter', text: 'verwaltung.rolleBetrachterText',
    darf: ['verwaltung.darfLesen', 'verwaltung.darfKonto'] },
]

export function Rollen() {
  const liste = useBenutzer()
  return (
    <div className="flex flex-col gap-4">
      {liste.isError && <Hinweis art="fehler">{fehlertext(liste.error)}</Hinweis>}
      {liste.isPending && <Ladezustand text={t('verwaltung.laden')} />}
      <div className="grid gap-4 md:grid-cols-2">
        {ROLLEN.map((r) => {
          const mitglieder = liste.data?.filter((b) => b.role === r.rolle) ?? []
          return (
            <section key={r.rolle} aria-labelledby={`rolle-${r.rolle}`} className="flex flex-col gap-3 karte p-5">
              <h2 id={`rolle-${r.rolle}`} className="m-0 text-base font-semibold">{t(r.name)}</h2>
              <p className="m-0 text-sm text-muted">{t(r.text)}</p>
              <h3 className="m-0 text-sm font-semibold">{t('verwaltung.rolleDarf')}</h3>
              <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm">
                {r.darf.map((d) => <li key={d}>{t(d)}</li>)}
              </ul>
              {liste.data && (
                <>
                  <h3 className="m-0 text-sm font-semibold">{t('verwaltung.rolleMitglieder', { anzahl: mitglieder.length })}</h3>
                  {mitglieder.length === 0
                    ? <p className="m-0 text-sm text-muted">{t('verwaltung.rolleNiemand')}</p>
                    : <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                        {mitglieder.map((b) => <li key={b.id}>{b.name || b.email}</li>)}
                      </ul>}
                </>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}
