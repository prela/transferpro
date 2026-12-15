import { expect, test } from './fixtures/playwright'
import { seedTenant } from './fixtures/seed'
import { hydrated, invite, signIn, signOut, switchLocale, useTheme } from './fixtures/ui'

/**
 * A common password is refused on invitation accept and on the profile
 * change, in both locales and both themes. The copy does not repeat it.
 */
const common = 'qwertyui'
const hr = 'Ova lozinka je prečesta.'
const en = 'This password is too common.'

for (const theme of ['light', 'dark'] as const) {
  test(`a common password is refused in ${theme}, in Croatian and English`, async ({ page }) => {
    const tenant = await seedTenant(`common-${theme}`)
    await useTheme(page, theme)
    await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
    const link = await invite(page, `e2e-common-${theme}@example.test`, 'Vozač')
    await signOut(page)

    const preview = page.waitForResponse(response =>
      response.url().includes('/api/invitations/preview') && response.request().method() === 'POST',
    )
    await page.goto(link)
    await preview
    await hydrated(page)
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /light/)

    await page.getByLabel('Ime').fill('Nova osoba')
    await page.getByLabel('Lozinka').fill(common)
    await page.getByRole('button', { name: 'Otvori račun', exact: true }).click()
    const acceptAlert = page.getByRole('alert')
    await expect(acceptAlert).toContainText(hr)
    await expect(acceptAlert).not.toContainText(common)

    await page.getByRole('button', { name: 'English', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Create account', exact: true })).toBeVisible()
    await expect(page.getByRole('alert')).toContainText(en)
    await expect(page.getByRole('alert')).not.toContainText(common)
    await page.getByRole('button', { name: 'Hrvatski', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Otvori račun', exact: true })).toBeVisible()

    await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
    await page.goto('/profile')
    await hydrated(page)
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /light/)
    await page.getByLabel('Trenutna lozinka', { exact: true }).fill(tenant.password)
    await page.getByLabel('Nova lozinka', { exact: true }).fill(common)
    await page.getByLabel('Potvrda lozinke', { exact: true }).fill(common)
    await page.getByRole('button', { name: 'Spremi lozinku', exact: true }).click()
    const changeAlert = page.locator('#change-password-alert')
    await expect(changeAlert).toContainText(hr)
    await expect(changeAlert).not.toContainText(common)

    await switchLocale(page, 'en')
    await page.getByLabel('Current password', { exact: true }).fill(tenant.password)
    await page.getByLabel('New password', { exact: true }).fill(common)
    await page.getByLabel('Confirm password', { exact: true }).fill(common)
    await page.getByRole('button', { name: 'Save password', exact: true }).click()
    await expect(page.locator('#change-password-alert')).toContainText(en)
    await expect(page.locator('#change-password-alert')).not.toContainText(common)

    await switchLocale(page, 'hr')
    await signOut(page)
    await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
  })
}
