import type { ReactNode } from 'react'
import { useLocation } from 'react-router'
import { t, type StringKey } from '../../strings/en'
import { PageHeader } from '../../ui/PageHeader'
import { useTitle } from '../../ui/useTitle'
import { ACCESS, isAccess } from './access'

// Frame of all administration pages (admins only, the route is protected): page header with breadcrumbs; the section navigation lives in the sidebar.
// Users and single sign-on share one heading and are its tabs; the window title still names the tab.
export function Admin({ title, children }: { title: StringKey; children: ReactNode }) {
  const access = isAccess(useLocation().pathname)
  const text = t(access ? 'pages.access' : title)
  useTitle(t(title))
  return (
    <>
      <PageHeader title={text} breadcrumbs={[{ text: t('frame.admin') }, { text }]}
        tab={access ? ACCESS.map((a) => ({ to: a.to, text: t(a.text) })) : undefined} tabLabel={t('admin.accessLabel')} />
      {children}
    </>
  )
}
