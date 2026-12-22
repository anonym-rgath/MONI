import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

// Credentials only from the environment (CI), never print them.
const { MONI_EMAIL, MONI_PASSWORD, MONI_RECOVERY } = process.env
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

async function axe(page: Page, where: string) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  expect(violations.map((v) => `${where}: ${v.id} (${v.nodes.length}) ${v.nodes[0]?.target.join(' ')}`)).toEqual([])
}

// CSP violations go straight to Node and so survive reloads and page changes.
async function csp(page: Page): Promise<string[]> {
  const cspViolations: string[] = []
  await page.exposeBinding('__reportCsp', (_, v: string) => void cspViolations.push(v))
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      ;(window as unknown as { __reportCsp: (v: string) => void }).__reportCsp(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`)
    })
  })
  return cspViolations
}

test('the capture reports a deliberate CSP violation', async ({ page }) => {
  const cspViolations = await csp(page)
  await page.route('https://csp-probe.invalid/', (r) =>
    r.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': "script-src 'none'" }, body: '<script>1</script>' }),
  )
  await page.goto('https://csp-probe.invalid/')
  await expect.poll(() => cspViolations.length).toBeGreaterThan(0)
})

test('the UI runs under the CSP, by keyboard and without axe violations', async ({ page }) => {
  if (!MONI_EMAIL || !MONI_PASSWORD || !MONI_RECOVERY) throw new Error('MONI_EMAIL, MONI_PASSWORD and MONI_RECOVERY are missing')
  const consoleErrors: string[] = []
  page.on('console', (m) => {
    // the only expected one: the 401 of the first session query before sign-in
    const expected401 = m.text().includes('401') && m.location().url.endsWith('/api/v1/auth/session')
    if (m.type() === 'error' && !expected401) consoleErrors.push(m.text())
  })
  page.on('pageerror', (e) => consoleErrors.push(e.message))
  const cspViolations = await csp(page)

  // Sign-in
  await page.goto('/')
  await page.getByLabel('Email address').fill(MONI_EMAIL!)
  await page.getByLabel('Password').fill(MONI_PASSWORD!)
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Use a recovery code instead' }).click()
  await page.getByLabel('Recovery code').fill(MONI_RECOVERY!)
  await page.getByRole('button', { name: 'Sign in' }).click()

  // overview with the local server
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible()
  await expect(page.getByRole('main').getByText('Manager · local')).toBeVisible()

  // the running version is always in the sidebar
  await expect(page.locator('#sidebar').getByText(/^moni \d+\.\d+/)).toBeInViewport()

  // Motion is feedback only: with prefers-reduced-motion nothing fades, slides or turns. The rest of the test runs that way,
  // so axe never measures the contrast of a half-faded color.
  const moving = () => page.evaluate(() => ['#sidebar', '#sidebar a', '#sidebar .turn', 'main button']
    .filter((q) => getComputedStyle(document.querySelector(q)!).transitionDuration.split(', ').some((d) => parseFloat(d) > 0)))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  expect(await moving()).toEqual(['#sidebar a', '#sidebar .turn', 'main button']) // the sidebar itself slides on phones only
  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await moving()).toEqual([])

  // keyboard: the first tab stop is the skip link, Enter jumps into main
  await page.reload() // fresh focus starting point (after the route change focus is on the H1)
  await expect(page.getByRole('main').getByText('Manager · local')).toBeVisible()
  await page.keyboard.press('Tab')
  const skipLink = page.getByRole('link', { name: 'Skip to content' })
  await expect(skipLink).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('main'))).toBe(true)

  // "Administration" is a disclosure button; collapsed, the links are not visible
  const admin = (link: string, h1: string) => ({ where: `Administration: ${h1}`, open: async () => {
    const button = page.getByRole('button', { name: 'Administration', exact: true })
    if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click()
    await page.getByRole('navigation', { name: 'Administration sections' }).getByRole('link', { name: link, exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: h1 })).toBeVisible()
  } })

  // tabs of Users & access
  const accessTab = (link: string, path: RegExp) => ({ where: `Administration: ${link}`, open: async () => {
    await page.getByRole('navigation', { name: 'Users & access sections' }).getByRole('link', { name: link }).click()
    await expect(page).toHaveURL(path)
  } })

  // server detail tabs (routes under /server/:id)
  const tab = (link: string | RegExp, path: RegExp, where: string) => ({ where: `Server detail: ${where}`, open: async () => {
    await page.getByRole('navigation', { name: 'Server sections' }).getByRole('link', { name: link }).click()
    await expect(page).toHaveURL(path)
    await expect(page.getByText('This page could not be loaded.')).toHaveCount(0)
  } })

  // server detail with charts
  const pages = [
    { where: 'Overview', open: async () => { await page.getByRole('link', { name: 'Overview', exact: true }).first().click(); await expect(page.getByRole('main').getByText('Manager · local')).toBeVisible() } },
    {
      where: 'Server detail',
      open: async () => {
        await page.getByRole('main').getByText('Manager · local').click()
        await expect(page).toHaveURL(/\/server\/\d+$/)
        // default view 24 h: "auto" falls back to raw points on a fresh install (P6-R14)
        await expect(page.getByRole('button', { name: '24 h' })).toHaveAttribute('aria-pressed', 'true')
        const images = page.locator('figure [role="img"]')
        await expect(images.first()).toBeVisible()
        await expect(images.first().locator('svg').first()).toBeVisible()
        await expect(page.getByText('This page could not be loaded.')).toHaveCount(0)
      },
    },
    tab('Network', /\/server\/\d+\/network$/, 'Network'),
    tab(/^Containers/, /\/server\/\d+\/containers$/, 'Containers'),
    { where: 'Alerts', open: async () => { await page.getByRole('link', { name: 'Alerts' }).first().click(); await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible() } },
    // read only: account (including the first step of "Change authenticator", which uses no code yet) and the administration
    {
      where: 'Account',
      open: async () => {
        await page.locator('aside a[href="/account"]').click()
        await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible()
      },
    },
    {
      where: 'Account: settings',
      open: async () => {
        await page.getByRole('navigation', { name: 'Account sections' }).getByRole('link', { name: 'Settings' }).click()
        await expect(page).toHaveURL(/\/account\/settings$/)
      },
    },
    {
      where: 'Account: security',
      open: async () => {
        await page.getByRole('navigation', { name: 'Account sections' }).getByRole('link', { name: 'Security' }).click()
        await expect(page).toHaveURL(/\/account\/security$/)
      },
    },
    {
      where: 'Account: change authenticator',
      open: async () => {
        await page.getByRole('button', { name: 'Change authenticator' }).click()
        await expect(page.getByLabel('Current code')).toBeVisible()
      },
    },
    {
      where: 'Administration: pair server',
      open: async () => {
        await page.locator('aside').getByRole('link', { name: 'Pair server', exact: true }).click()
        await expect(page.getByRole('heading', { level: 1, name: 'Servers' })).toBeVisible()
        // the link opens the modal pairing dialog; while open it blocks all further clicks
        const dialog = page.getByRole('dialog', { name: 'Pair server' })
        await expect(dialog).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
      },
    },
    admin('Servers', 'Servers'),
    admin('Users & access', 'Users & access'),
    accessTab('Single sign-on', /\/admin\/sso$/),
    admin('API tokens', 'API tokens'),
    admin('Audit log', 'Audit log'),
  ]
  for (const theme of ['Light', 'Dark']) {
    // The appearance choice now exists only in the account
    await page.locator('aside a[href="/account"]').click()
    await page.getByRole('navigation', { name: 'Account sections' }).getByRole('link', { name: 'Settings' }).click()
    await page.getByRole('radio', { name: theme, exact: true }).check()
    for (const s of pages) {
      await s.open()
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme === 'Light' ? 'light' : 'dark')
      await axe(page, `${s.where} (${theme})`)
    }
  }

  expect(consoleErrors).toEqual([])

  // Sign out
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page).toHaveURL(/\/login/)

  expect(cspViolations).toEqual([]) // across all page loads, including the sign-in page and reloads
})
