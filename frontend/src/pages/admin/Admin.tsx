import type { ReactNode } from 'react'
import { useLocation } from 'react-router'
import { t, type StringKey } from '../../strings/en'
import { Page } from '../../ui/PageHeader'
import { useTitle } from '../../ui/useTitle'
import { sectionOf } from './sections'

// Frame of all administration pages (admins only, the route is protected): the shared page header; the section navigation lives in the sidebar.
// Pages of one section (sections.ts) share its heading and are its tabs; the window title still names the tab.
export function Admin({ title, intro, children }: { title: StringKey; intro: StringKey; children: ReactNode }) {
  const section = sectionOf(useLocation().pathname)
  useTitle(t(title))
  return (
    <Page title={t(section?.title ?? title)} intro={t(intro)} tab={section?.tabs.map((a) => ({ to: a.to, text: t(a.text), end: true }))} tabLabel={section && t(section.label)}>
      {children}
    </Page>
  )
}
