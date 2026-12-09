import type { ReactNode } from 'react'
import { useAlerts } from '../../api/queries'
import { useSession } from '../../auth/Session'
import { t } from '../../strings/en'
import { PageHeader, type Tabs } from '../../ui/PageHeader'

// Frame of all alert pages: header with section tabs (real routes, aria-current via NavLink).
export function Alerts({ children }: { children: ReactNode }) {
  const { user } = useSession()
  const alerts = useAlerts().data
  const isOpen = alerts?.filter((a) => a.state === 'firing').length
  const tab: Tabs[] = [
    { to: '/alarme', end: true, text: isOpen === undefined ? t('alerts.navOpen') : t('alerts.navOpenCount', { n: isOpen }) },
    { to: '/alarme/verlauf', text: t('alerts.navHistory') },
    { to: '/alarme/regeln', text: t('alerts.navRules') },
    ...(user?.role === 'admin' ? [{ to: '/alarme/kanaele', text: t('alerts.navChannels') }] : []),
  ]
  return (
    <>
      <PageHeader title={t('frame.alerts')} tabLabel={t('alerts.navLabel')} tab={tab} />
      {children}
    </>
  )
}
