import { t } from '../../strings/en'
import { lokal } from '../../ui/Time'

export const zeitpunkt = (iso: string | null) => (iso ? lokal(Date.parse(iso), Date.now()) : t('verwaltung.ohne'))
export const tag = (iso: string | null) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(Date.parse(iso)) : t('verwaltung.ohne'))
