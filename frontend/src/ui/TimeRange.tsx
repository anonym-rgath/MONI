// Button group for a choice; the chosen button carries aria-pressed (D11).
export function TimeRange<T extends string>({ label, options, value, onChoose }: { label: string; options: { id: T; text: string }[]; value: T; onChoose: (id: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1 rounded-[10px] bg-surface-2 p-[3px]">
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChoose(o.id)}
          className="min-h-11 cursor-pointer rounded-lg px-3 text-sm text-muted sm:min-h-9 aria-pressed:bg-segment-on aria-pressed:font-medium aria-pressed:text-text aria-pressed:shadow-[0_0_0_1px_var(--card-border),0_1px_2px_var(--card-shadow)]">
          {o.text}
        </button>
      ))}
    </div>
  )
}
