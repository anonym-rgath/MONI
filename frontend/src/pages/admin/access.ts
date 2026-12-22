// Pages behind the menu entry Users & access, one tab each.
export const ACCESS = [
  { to: '/admin/users', text: 'pages.users' },
  { to: '/admin/sso', text: 'pages.sso' },
] as const
export const isAccess = (pathname: string) => ACCESS.some((a) => a.to === pathname)
