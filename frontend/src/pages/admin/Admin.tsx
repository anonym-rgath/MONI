import type { ReactNode } from 'react'
import { useLocation } from 'react-router'
import { t, type StringKey } from '../../strings/en'
import { Page } from '../../ui/PageHeader'
import { useTitle } from '../../ui/useTitle'
import { ACCESS, isAccess } from './access'

// Frame of all administration pages (admins only, the route is protected): the shared page header; the section navigation lives in the sidebar.
// Users and single sign-on share one heading and are its tabs; the window title still names the tab.
export function Admin({ title, intro, children }: { title: StringKey; intro: StringKey; children: ReactNode }) {
  const access = isAccess(useLocation().pathname)
  const text = t(access ? 'pages.access' : title)
  useTitle(t(title))
  return (
    <Page title={text} intro={t(intro)} tab={access ? ACCESS.map((a) => ({ to: a.to, text: t(a.text) })) : undefined} tabLabel={t('admin.accessLabel')}>
      {children}
    </Page>
  )
}
