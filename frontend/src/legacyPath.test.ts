import { describe, expect, test } from 'vitest'
import { legacyPath } from './legacyPath'

// German paths up to 2.x: bookmarks and old links lead to the English page (3.0).
describe('legacyPath', () => {
  test.each([
    ['/verwaltung/rollen', '', '/admin/roles'],
    ['/verwaltung', '', '/admin'],
    ['/verwaltung/server', '?koppeln=1', '/admin/servers?pair=1'],
    ['/verwaltung/anmeldung', '', '/admin/sso'],
    ['/alarme/kanaele', '', '/alerts/channels'],
    ['/alarme', '', '/alerts'],
    ['/konto/einstellungen', '', '/account/settings'],
    ['/server/7/dateisysteme', '', '/server/7/file-systems'],
    ['/server/7/container', '', '/server/7/containers'],
    ['/server/7/netzwerk', '?range=1h', '/server/7/network?range=1h'],
    ['/einrichtung/zwei-faktor', '', '/setup/two-factor'],
    ['/login/zweiter-faktor', '?weiter=%2Fkonto', '/login/second-factor?next=%2Faccount'],
    ['/login', '?abgelaufen=1&weiter=%2Falarme%2Fregeln', '/login?expired=1&next=%2Falerts%2Frules'],
  ])('%s%s -> %s', (path, search, expected) => {
    expect(legacyPath(path, search)).toBe(expected)
  })

  test('unknown paths go to the overview', () => {
    expect(legacyPath('/gibts-nicht', '')).toBe('/')
    expect(legacyPath('/verwaltungx', '')).toBe('/')
  })
})
