import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

// Zugangsdaten nur aus der Umgebung (CI), nie ausgeben.
const { MONI_EMAIL, MONI_PASSWORD, MONI_RECOVERY } = process.env
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

async function axe(page: Page, wo: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations.map((v) => `${wo}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target.join(' ')}`)).toEqual([])
}

// CSP-Verstöße gehen sofort an Node und überstehen so Neuladen und Seitenwechsel.
async function csp(page: Page): Promise<string[]> {
  const verstoesse: string[] = []
  await page.exposeBinding('__meldeCsp', (_, v: string) => void verstoesse.push(v))
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      ;(window as unknown as { __meldeCsp: (v: string) => void }).__meldeCsp(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`)
    })
  })
  return verstoesse
}

test('Die Erfassung meldet einen absichtlichen CSP-Verstoß', async ({ page }) => {
  const verstoesse = await csp(page)
  await page.route('https://csp-probe.invalid/', (r) =>
    r.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': "script-src 'none'" }, body: '<script>1</script>' }),
  )
  await page.goto('https://csp-probe.invalid/')
  await expect.poll(() => verstoesse.length).toBeGreaterThan(0)
})

test('Oberfläche läuft unter der CSP, per Tastatur und ohne axe-Verstöße', async ({ page }) => {
  if (!MONI_EMAIL || !MONI_PASSWORD || !MONI_RECOVERY) throw new Error('MONI_EMAIL, MONI_PASSWORD and MONI_RECOVERY are missing')
  const konsole: string[] = []
  page.on('console', (m) => {
    // einzig erwartet: das 401 der ersten Sitzungsabfrage vor der Anmeldung
    const erwartet401 = m.text().includes('401') && m.location().url.endsWith('/api/v1/auth/session')
    if (m.type() === 'error' && !erwartet401) konsole.push(m.text())
  })
  page.on('pageerror', (e) => konsole.push(e.message))
  const verstoesse = await csp(page)

  // Anmeldung
  await page.goto('/')
  await page.getByLabel('Email address').fill(MONI_EMAIL!)
  await page.getByLabel('Password').fill(MONI_PASSWORD!)
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Use a recovery code instead' }).click()
  await page.getByLabel('Recovery code').fill(MONI_RECOVERY!)
  await page.getByRole('button', { name: 'Sign in' }).click()

  // Übersicht mit dem lokalen Server
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
  await expect(page.getByRole('main').getByText('Manager · local')).toBeVisible()

  // Tastatur: erster Tab-Stopp ist der Sprunglink, Enter springt in main
  await page.reload() // frischer Fokus-Startpunkt (nach dem Routenwechsel steht der Fokus auf der H1)
  await expect(page.getByRole('main').getByText('Manager · local')).toBeVisible()
  await page.keyboard.press('Tab')
  const sprunglink = page.getByRole('link', { name: 'Skip to content' })
  await expect(sprunglink).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('main'))).toBe(true)

  // "Administration" ist ein Aufklappknopf; zugeklappt sind die Links nicht sichtbar
  const verwaltung = (link: string, h1: string) => ({ wo: `Verwaltung: ${h1}`, oeffnen: async () => {
    const knopf = page.getByRole('button', { name: 'Administration', exact: true })
    if ((await knopf.getAttribute('aria-expanded')) !== 'true') await knopf.click()
    await page.getByRole('navigation', { name: 'Administration sections' }).getByRole('link', { name: link, exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: h1 })).toBeVisible()
  } })

  // Reiter des Serverdetails (Routen unter /server/:id)
  const reiter = (link: string | RegExp, pfad: RegExp, wo: string) => ({ wo: `Serverdetail: ${wo}`, oeffnen: async () => {
    await page.getByRole('navigation', { name: 'Server sections' }).getByRole('link', { name: link }).click()
    await expect(page).toHaveURL(pfad)
    await expect(page.getByText('This page could not be loaded.')).toHaveCount(0)
  } })

  // Serverdetail mit Diagrammen
  const seiten = [
    { wo: 'Overview', oeffnen: async () => { await page.getByRole('link', { name: 'Overview', exact: true }).first().click(); await expect(page.getByRole('main').getByText('Manager · local')).toBeVisible() } },
    {
      wo: 'Serverdetail',
      oeffnen: async () => {
        await page.getByRole('main').getByText('Manager · local').click()
        await expect(page).toHaveURL(/\/server\/\d+$/)
        // Standardansicht 24 Std.: "auto" fällt auf frischer Installation auf Rohpunkte zurück (P6-R14)
        await expect(page.getByRole('button', { name: '24 h' })).toHaveAttribute('aria-pressed', 'true')
        const bilder = page.locator('figure [role="img"]')
        await expect(bilder.first()).toBeVisible()
        await expect(bilder.first().locator('svg').first()).toBeVisible()
        await expect(page.getByText('This page could not be loaded.')).toHaveCount(0)
      },
    },
    reiter('Network', /\/server\/\d+\/netzwerk$/, 'Network'),
    reiter(/^Containers/, /\/server\/\d+\/container$/, 'Containers'),
    { wo: 'Alerts', oeffnen: async () => { await page.getByRole('link', { name: 'Alerts' }).first().click(); await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible() } },
    // nur lesen: Konto (samt erstem Schritt von "Change authenticator", der noch keinen Code verbraucht) und die Verwaltung
    {
      wo: 'Account',
      oeffnen: async () => {
        await page.locator('aside a[href="/konto"]').click()
        await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible()
      },
    },
    {
      wo: 'Account: settings',
      oeffnen: async () => {
        await page.getByRole('navigation', { name: 'Account sections' }).getByRole('link', { name: 'Settings' }).click()
        await expect(page).toHaveURL(/\/konto\/einstellungen$/)
      },
    },
    {
      wo: 'Account: security',
      oeffnen: async () => {
        await page.getByRole('navigation', { name: 'Account sections' }).getByRole('link', { name: 'Security' }).click()
        await expect(page).toHaveURL(/\/konto\/sicherheit$/)
      },
    },
    {
      wo: 'Account: change authenticator',
      oeffnen: async () => {
        await page.getByRole('button', { name: 'Change authenticator' }).click()
        await expect(page.getByLabel('Current code')).toBeVisible()
      },
    },
    {
      wo: 'Administration: pair server',
      oeffnen: async () => {
        await page.locator('aside').getByRole('link', { name: 'Pair server', exact: true }).click()
        await expect(page.getByRole('heading', { level: 1, name: 'Manage servers' })).toBeVisible()
        // der Link öffnet den modalen Kopplungs-Dialog; offen blockiert er alle weiteren Klicks
        const dialog = page.getByRole('dialog', { name: 'Pair server' })
        await expect(dialog).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
      },
    },
    verwaltung('Users', 'Users'),
    verwaltung('User roles', 'User roles'),
    verwaltung('API tokens', 'API tokens'),
    verwaltung('Audit log', 'Audit log'),
    verwaltung('Single sign-on', 'Single sign-on'),
  ]
  for (const theme of ['Light', 'Dark']) {
    // Die Darstellungswahl gibt es nur noch im Konto
    await page.locator('aside a[href="/konto"]').click()
    await page.getByRole('navigation', { name: 'Account sections' }).getByRole('link', { name: 'Settings' }).click()
    await page.getByRole('radio', { name: theme, exact: true }).check()
    for (const s of seiten) {
      await s.oeffnen()
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme === 'Light' ? 'light' : 'dark')
      await axe(page, `${s.wo} (${theme})`)
    }
  }

  expect(konsole).toEqual([])

  // Abmelden
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page).toHaveURL(/\/login/)

  expect(verstoesse).toEqual([]) // über alle Seitenladungen, auch Anmeldeseite und Neuladen
})
