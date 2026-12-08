import type { ReactNode } from 'react'

// Überschrift plus scrollbarer, per Tastatur erreichbarer Bereich (role="region", benannt über die Überschrift).
export function Tabelle({ id, titel, unter, kopf, aktion, children }: { id: string; titel: string; unter?: string; kopf: string[]; aktion?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id={id} className="m-0 text-[1.0625rem] font-medium">{titel}</h2>
          {unter && <p className="m-0 text-sm text-muted">{unter}</p>}
        </div>
        {aktion}
      </div>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollbarer Bereich muss per Tastatur erreichbar sein (WCAG 2.1.1) */}
      <div role="region" aria-labelledby={id} tabIndex={0} className="overflow-x-auto karte">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-border text-muted">
              {kopf.map((k) => <th key={k} scope="col" className="px-4 py-2.5 font-medium whitespace-nowrap">{k}</th>)}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </section>
  )
}

// umbrechen: lange Werte ohne Leerzeichen (Pfade) brechen um, statt die Tabelle zu verbreitern
export const Zeilenkopf = ({ children, umbrechen = false }: { children: ReactNode; umbrechen?: boolean }) => <th scope="row" className={`px-4 py-2.5 font-medium ${umbrechen ? 'break-all' : 'whitespace-nowrap'}`}>{children}</th>
export const Zelle = ({ children, num = false, colSpan }: { children: ReactNode; num?: boolean; colSpan?: number }) => (
  <td colSpan={colSpan} className={`px-4 py-2.5 ${num ? 'num whitespace-nowrap' : ''}`}>{children}</td>
)
