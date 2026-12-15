import { t, type StringKey } from '../strings/en'
import { Notice } from './Notice'

// N6: http:// sends tokens or alert contents in plain text; without an explicit checkbox the browser does not submit the form.
export function PlainTextWarning({ url, text, confirmed, onChange }: { url: string; text: StringKey; confirmed: boolean; onChange: (v: boolean) => void }) {
  if (!/^\s*http:\/\//i.test(url)) return null
  return (
    <>
      <Notice kind="error">{t(text)}</Notice>
      <label className="flex min-h-11 cursor-pointer items-center gap-3">
        <input type="checkbox" required checked={confirmed} onChange={(e) => onChange(e.target.checked)} className="size-5 accent-[var(--primary)]" />
        {t('form.plainTextConfirm')}
      </label>
    </>
  )
}
