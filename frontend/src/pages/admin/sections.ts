import type { StringKey } from '../../strings/en'

// Menu entries of the administration with several pages: one heading, one tab per page. The first tab is the entry's address.
export const SECTIONS: { title: StringKey; label: StringKey; tabs: { to: string; text: StringKey }[] }[] = [
  { title: 'pages.access', label: 'admin.accessLabel', tabs: [{ to: '/admin/users', text: 'pages.users' }, { to: '/admin/sso', text: 'pages.sso' }] },
  { title: 'statusPage.title', label: 'statusPage.sectionLabel', tabs: [{ to: '/admin/status-page', text: 'statusPage.tabState' }, { to: '/admin/status-page/public', text: 'statusPage.tabPublic' }] },
]
export const sectionOf = (pathname: string) => SECTIONS.find((s) => s.tabs.some((a) => a.to === pathname))
