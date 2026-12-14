import { t } from '../strings/en'

// Skeleton for cards; aria-busy plus text for screen readers.
export function Loading({ text = t('overview.loading') }: { text?: string }) {
  return (
    <div aria-busy="true" className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-4">
      <p className="sr-only">{text}</p>
      {[0, 1, 2].map((i) => <div key={i} aria-hidden="true" className="h-52 motion-safe:animate-pulse card" />)}
    </div>
  )
}
