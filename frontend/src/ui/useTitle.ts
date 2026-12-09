import { useEffect } from 'react'
import { t } from '../strings/en'

// Page title following the pattern "Section – Moni" (D9).
export function useTitle(section: string) {
  useEffect(() => { document.title = `${section} – ${t('app.title')}` }, [section])
}
