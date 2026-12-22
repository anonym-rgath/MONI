// For settings that apply at once (design system "Switch"); forms with a save button use a checkbox.
export function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3">
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)}
        className="feedback relative h-6 w-10 shrink-0 cursor-pointer appearance-none rounded-full border border-control bg-track before:absolute before:top-0.75 before:left-0.75 before:size-4 before:rounded-full before:bg-control checked:border-primary checked:bg-primary checked:before:left-4.75 checked:before:bg-on-primary" />
      {label}
    </label>
  )
}
