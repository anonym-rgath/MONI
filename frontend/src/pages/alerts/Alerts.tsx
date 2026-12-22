import type { ReactNode } from 'react'
import { useAlerts } from '../../api/queries'
import { useSession } from '../../auth/Session'
import { t, type StringKey } from '../../strings/en'
import { Page, type Tabs } from '../../ui/PageHeader'

// Frame of all alert pages: header with section tabs (real routes, aria-current via NavLink).
export function Alerts({ intro, children }: { intro: StringKey; children: ReactNode }) {
  const { user } = useSession()
  const alerts = useAlerts().data
  const isOpen = alerts?.filter((a) => a.state === 'firing').length
  const tab: Tabs[] = [
    { to: '/alerts', end: true, text: isOpen === undefined ? t('alerts.navOpen') : t('alerts.navOpenCount', { n: isOpen }) },
    { to: '/alerts/history', text: t('alerts.navHistory') },
    { to: '/alerts/rules', text: t('alerts.navRules') },
    { to: '/alerts/maintenance', text: t('alerts.navMaintenance') },
    ...(user?.role === 'admin' ? [{ to: '/alerts/channels', text: t('alerts.navChannels') }] : []),
  ]
  return (
    <Page title={t('frame.alerts')} intro={t(intro)} tabLabel={t('alerts.navLabel')} tab={tab}>
      {children}
    </Page>
  )
}
