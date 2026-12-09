import type { ReactNode } from 'react'
import { t, type StringKey } from '../../strings/en'
import { PageHeader } from '../../ui/PageHeader'
import { useTitle } from '../../ui/useTitle'

// Frame of all administration pages (admins only, the route is protected): page header with breadcrumbs; the section navigation lives in the sidebar.
export function Admin({ title, children }: { title: StringKey; children: ReactNode }) {
  const text = t(title)
  useTitle(text)
  return (
    <>
      <PageHeader title={text} breadcrumbs={[{ text: t('frame.admin') }, { text }]} />
      {children}
    </>
  )
}
