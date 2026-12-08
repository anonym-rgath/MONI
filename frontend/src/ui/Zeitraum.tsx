// Knopfgruppe für eine Auswahl; der gewählte Knopf trägt aria-pressed (D11).
export function Zeitraum<T extends string>({ label, optionen, wert, onWahl }: { label: string; optionen: { id: T; text: string }[]; wert: T; onWahl: (id: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1 rounded-[10px] bg-surface-2 p-[3px]">
      {optionen.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === wert} onClick={() => onWahl(o.id)}
          className="min-h-11 cursor-pointer rounded-lg px-3 text-sm text-muted sm:min-h-9 aria-pressed:bg-segment-an aria-pressed:font-medium aria-pressed:text-text aria-pressed:shadow-[0_0_0_1px_var(--karte-rand),0_1px_2px_var(--karte-schatten)]">
          {o.text}
        </button>
      ))}
    </div>
  )
}
