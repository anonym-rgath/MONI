// Button group for a choice; the chosen button carries aria-pressed (D11).
export function TimeRange<T extends string>({ label, options, value, onChoose }: { label: string; options: { id: T; text: string }[]; value: T; onChoose: (id: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-0.5 rounded-xl bg-surface-2 p-0.75 shadow-[inset_0_0_0_1px_var(--card-border)]">
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChoose(o.id)}
          className="feedback min-h-11 cursor-pointer rounded-lg px-3 text-meta font-medium text-muted hover:text-text sm:min-h-8 aria-pressed:bg-segment-on aria-pressed:text-text aria-pressed:shadow-[0_0_0_1px_var(--card-border),0_2px_6px_var(--raised-shadow)]">
          {o.text}
        </button>
      ))}
    </div>
  )
}
