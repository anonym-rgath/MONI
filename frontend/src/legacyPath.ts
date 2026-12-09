// German paths and query parameters up to 2.x (3.0 renamed them): old bookmarks and links lead to the English page.
const PATHS: [string, string][] = [
  ['/login/zweiter-faktor', '/login/second-factor'],
  ['/einrichtung/zwei-faktor', '/setup/two-factor'],
  ['/einrichtung', '/setup'],
  ['/alarme/verlauf', '/alerts/history'],
  ['/alarme/regeln', '/alerts/rules'],
  ['/alarme/kanaele', '/alerts/channels'],
  ['/alarme', '/alerts'],
  ['/verwaltung/server', '/admin/servers'],
  ['/verwaltung/benutzer', '/admin/users'],
  ['/verwaltung/rollen', '/admin/roles'],
  ['/verwaltung/tokens', '/admin/tokens'],
  ['/verwaltung/audit', '/admin/audit'],
  ['/verwaltung/anmeldung', '/admin/sso'],
  ['/verwaltung', '/admin'],
  ['/konto/sicherheit', '/account/security'],
  ['/konto/einstellungen', '/account/settings'],
  ['/konto', '/account'],
  ['/login', '/login'],
]
const TABS: Record<string, string> = { container: 'containers', dateisysteme: 'file-systems', netzwerk: 'network', alarme: 'alerts' }
const PARAMS: Record<string, string> = { abgelaufen: 'expired', weiter: 'next', koppeln: 'pair', abmeldung: 'signout' }

const path = (p: string): string | null => {
  const [, id, old] = /^\/server\/([^/]+)\/([^/]+)\/?$/.exec(p) ?? []
  const tab = old && TABS[old]
  if (id && tab) return `/server/${id}/${tab}`
  return PATHS.find(([old]) => p === old || p === `${old}/`)?.[1] ?? null
}

export function legacyPath(pathname: string, search: string): string {
  const target = path(pathname)
  if (!target) return '/'
  const query = new URLSearchParams()
  for (const [key, value] of new URLSearchParams(search)) {
    const name = PARAMS[key] ?? key
    if (name === 'next') {
      const [p = '', q = ''] = value.split('?')
      const inner = path(p)
      query.set(name, inner ? legacyPath(p, q ? `?${q}` : '') : value)
    } else query.set(name, name === 'signout' && value === 'offen' ? 'pending' : value)
  }
  const q = query.toString()
  return q ? `${target}?${q}` : target
}
