import type { Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { e2ePasswordResetOutboxPath } from '../scripts/e2e-reset-outbox.mjs'
import { resetTokenFromLink } from '../shared/reset-link'
import { expectNoAxeViolations } from './fixtures/axe'
import { expect, test } from './fixtures/playwright'
import { seedMember, seedTenant } from './fixtures/seed'
import { hydrated, invite, openMembers, signIn, signOut, useTheme } from './fixtures/ui'

/**
 * The reset link is not on a screen. The verification row stores a hash,
 * so the token comes from the fake mailer's e2e outbox. The e2e server
 * refuses to boot when Resend is selected.
 */
// @phone: the phone project runs this file as well as the desktop project.
test.describe('@phone', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`forgot password in ${theme} passes axe`, async ({ page }) => {
      const tenant = await seedTenant(`forgot-${theme}`)
      const nextPassword = 'e2e-reset-password'
      await useTheme(page, theme)
      await page.goto('/')
      await hydrated(page)

      await expect(page.getByRole('link', { name: 'Zaboravljena lozinka?' })).toBeVisible()
      await checkAxe(page)

      await page.goto('/reset-password#not-a-real-token')
      await hydrated(page)
      await expect.poll(() => new URL(page.url()).hash).toBe('')
      await page.getByLabel('Nova lozinka').fill(nextPassword)
      await page.getByLabel('Potvrda lozinke').fill(nextPassword)
      await page.getByRole('button', { name: 'Spremi lozinku', exact: true }).click()
      await expect(page.getByRole('alert')).toContainText('Poveznica je istekla ili je već iskorištena.')
      await expect(page.getByRole('link', { name: 'Zatražite novu poveznicu' })).toBeVisible()
      await checkAxe(page)

      await page.goto('/')
      await hydrated(page)
      await page.getByRole('link', { name: 'Zaboravljena lozinka?' }).click()
      await expect(page.getByRole('heading', { level: 2, name: 'Zaboravljena lozinka' })).toBeVisible()
      await checkAxe(page)

      if (theme === 'light') {
        await page.getByRole('button', { name: 'English', exact: true }).click()
        await expect(page.getByRole('heading', { level: 2, name: 'Forgot password' })).toBeVisible()
        await expect(page.getByRole('button', { name: 'Send the link', exact: true })).toBeVisible()
        await page.getByRole('button', { name: 'Hrvatski', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Pošalji poveznicu', exact: true })).toBeVisible()
      }

      await page.getByLabel('E-pošta').fill(tenant.adminEmail)
      await page.getByLabel('E-pošta').press('Enter')
      const sent = page.getByRole('status')
      await expect(sent).toContainText('Ako postoji račun za tu e-poštu, poslali smo poveznicu za novu lozinku.')
      await checkAxe(page)

      const token = await resetToken(tenant.adminEmail)
      await page.goto(`/reset-password#${token}`)
      await hydrated(page)
      await expect.poll(() => new URL(page.url()).hash).toBe('')
      await expect(page.getByRole('heading', { level: 2, name: 'Nova lozinka' })).toBeVisible()
      await checkAxe(page)

      await page.getByLabel('Nova lozinka').fill('short')
      await page.getByLabel('Potvrda lozinke').fill('short')
      await page.getByRole('button', { name: 'Spremi lozinku', exact: true }).click()
      await expect(page.getByRole('alert')).toContainText('Lozinka mora imati najmanje 8 znakova.')

      await page.getByLabel('Nova lozinka').fill(nextPassword)
      await page.getByLabel('Potvrda lozinke').fill('e2e-other-password')
      await page.getByRole('button', { name: 'Spremi lozinku', exact: true }).click()
      await expect(page.getByRole('alert')).toContainText('Nova lozinka i potvrda nisu iste.')

      await page.getByLabel('Potvrda lozinke').fill(nextPassword)
      await page.getByLabel('Potvrda lozinke').press('Enter')
      await expect(page.getByRole('status')).toContainText('Lozinka je promijenjena, prijavite se.')
      await expect(page.getByRole('button', { name: 'Prijavi se', exact: true })).toBeVisible()
      await checkAxe(page)

      if (theme === 'light') {
        await page.getByRole('button', { name: 'English', exact: true }).click()
        await expect(page.getByRole('status')).toContainText('Your password was changed. Sign in.')
        await page.getByRole('button', { name: 'Hrvatski', exact: true }).click()
      }

      await signIn(page, tenant.adminEmail, nextPassword, tenant.name)
    })
  }
})

/**
 * A former member, invited again on the same address, has forgotten the
 * password. The invitation page asks them to sign in and does not offer
 * a reset link. The mailed reset does not accept the invitation.
 */
test('a removed member resets from the mailed link, signs in on the invitation, and joins the tenant', async ({ page }) => {
  const tenant = await seedTenant('forgot-reinvite')
  const member = await seedMember(tenant.tenantId, 'dispatcher', 'Dispecer')
  const nextPassword = 'e2e-reset-password'
  await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
  await openMembers(page)

  const row = page.getByRole('row', { name: member.name })
  await row.getByRole('button', { name: `Radnje: ${member.name}` }).click()
  await page.getByRole('menuitem', { name: 'Ukloni', exact: true }).click()
  const remove = page.getByRole('dialog')
  await remove.getByRole('button', { name: 'Da, ukloni', exact: true }).click()
  await expect(page.getByRole('row', { name: member.name })).toHaveCount(0)

  const link = await invite(page, member.email, 'Dispečer')
  await signOut(page)

  await page.getByRole('link', { name: 'Zaboravljena lozinka?' }).click()
  await expect(page.getByRole('heading', { level: 2, name: 'Zaboravljena lozinka' })).toBeVisible()
  await page.getByLabel('E-pošta').fill(member.email)
  await page.getByLabel('E-pošta').press('Enter')
  await expect(page.getByRole('status')).toContainText('Ako postoji račun za tu e-poštu, poslali smo poveznicu za novu lozinku.')

  const token = await resetToken(member.email)
  await page.goto(`/reset-password#${token}`)
  await hydrated(page)
  await expect.poll(() => new URL(page.url()).hash).toBe('')
  await page.getByLabel('Nova lozinka').fill(nextPassword)
  await page.getByLabel('Potvrda lozinke').fill(nextPassword)
  await page.getByLabel('Potvrda lozinke').press('Enter')
  await expect(page.getByRole('status')).toContainText('Lozinka je promijenjena, prijavite se.')

  await page.goto(link)
  await expect(page.getByRole('heading', { level: 2, name: 'Prihvati pozivnicu' })).toBeVisible()
  await expect(page.getByText('Već imate račun. Prijavite se da biste prihvatili pozivnicu.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Zaboravljena lozinka?' })).toHaveCount(0)
  await page.getByLabel('E-pošta').fill(member.email)
  await page.getByLabel('Lozinka').fill(nextPassword)
  await page.getByRole('button', { name: 'Prijavi se i prihvati', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Početna' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Odjeljci' })).toBeVisible()
})

/**
 * A click can leave the pointer on the next screen's primary button.
 * Its hover wash is primary at 75% and fails the contrast rule. The check
 * is of the resting screen, so the pointer moves to an empty corner first.
 */
async function checkAxe(page: Page) {
  await page.mouse.move(0, 0)
  await expectNoAxeViolations(page)
}

const resetOutboxLine = z.object({
  to: z.string(),
  resetUrl: z.string(),
})

/**
 * Delivery is not awaited, so the line can land after the form's answer.
 * The last line for this address is the link the screen is about to open.
 */
async function resetToken(email: string): Promise<string> {
  let token = ''
  await expect.poll(() => {
    token = tokenFromOutbox(email)
    return token
  }, { timeout: 10_000 }).not.toBe('')
  return token
}

function tokenFromOutbox(email: string): string {
  let text = ''
  try {
    text = readFileSync(e2ePasswordResetOutboxPath, 'utf8')
  }
  catch {
    return ''
  }
  let token = ''
  for (const line of text.split('\n')) {
    if (line === '')
      continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    }
    catch {
      continue
    }
    const row = resetOutboxLine.safeParse(parsed)
    if (!row.success || row.data.to.toLowerCase() !== email.toLowerCase())
      continue
    const hash = resetTokenFromLink(row.data.resetUrl)
    if (hash !== '')
      token = hash
  }
  return token
}
