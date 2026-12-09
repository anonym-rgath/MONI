import { t } from '../../strings/en'
import { local } from '../../ui/Time'

export const instant = (iso: string | null) => (iso ? local(Date.parse(iso), Date.now()) : t('admin.none'))
export const day = (iso: string | null) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(Date.parse(iso)) : t('admin.none'))
