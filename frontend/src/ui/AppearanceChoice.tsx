import { t } from '../strings/en'
import { useAppearance, type AppearanceChoice } from './Appearance'

const CHOICES: { choice: AppearanceChoice; text: 'frame.auto' | 'frame.light' | 'frame.dark' }[] = [
  { choice: 'auto', text: 'frame.auto' },
  { choice: 'light', text: 'frame.light' },
  { choice: 'dark', text: 'frame.dark' },
]

export function AppearancePicker() {
  const { choice, set } = useAppearance()
  return (
    <div role="group" aria-label={t('frame.appearance')} className="flex gap-0.5 rounded-[9px] border border-control p-[3px]">
      {CHOICES.map((o) => (
        <button
          key={o.choice}
          type="button"
          aria-pressed={choice === o.choice}
          onClick={() => set(o.choice)}
          className="min-h-8.5 cursor-pointer rounded-md px-2.5 text-[0.8125rem] font-medium text-muted aria-pressed:bg-surface-2 aria-pressed:text-text"
        >
          {t(o.text)}
        </button>
      ))}
    </div>
  )
}
