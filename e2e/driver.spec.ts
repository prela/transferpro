import type { Page } from '@playwright/test'
import { expect, test } from './fixtures/playwright'
import { seedMember, seedTenant } from './fixtures/seed'
import { expectSettingsRedirect, signIn } from './fixtures/ui'

/**
 * The list that page loads for office staff. A Driver is sent Home before
 * the page mounts, so the browser must not request it.
 */
const officeVisits = [
  { path: '/clients', collection: '/api/clients' },
  { path: '/partners', collection: '/api/partners' },
  { path: '/locations', collection: '/api/locations' },
  { path: '/drivers', collection: '/api/drivers' },
  { path: '/vehicles', collection: '/api/vehicles' },
  { path: '/price-list', collection: '/api/vehicle-classes' },
  { path: '/roster', collection: '/api/roster' },
  { path: '/transfers', collection: '/api/transfers' },
] as const

test('a driver who opens an office address lands on Driver Home before office data loads', async ({ page }) => {
  const tenant = await seedTenant('driver')
  const driver = await seedMember(tenant.tenantId, 'driver', 'Vozač')
  await signIn(page, driver.email, driver.password, tenant.name)

  await expect(page.getByRole('navigation')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Odjeljci' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: tenant.name, exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Postavke tvrtke', exact: true })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Naručitelji' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Podizvođači' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Lokacije' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Vozila' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Vozači' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Cjenik' })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Članovi' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Spremi', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Dokumenti koji istječu' })).toHaveCount(0)
  await expect(page.getByText('Samo administrator može ovo promijeniti.')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Operativa' })).toHaveCount(0)

  for (const visit of officeVisits)
    await expectOfficeAddressReturnsHome(page, visit.path, visit.collection, tenant.name)
})

test('a driver who opens tenant settings or members lands on profile', async ({ page }) => {
  const tenant = await seedTenant('driver-settings')
  const driver = await seedMember(tenant.tenantId, 'driver', 'Vozač')
  await signIn(page, driver.email, driver.password, tenant.name)
  await expectSettingsRedirect(page, '/settings')
  await expect(page.getByRole('navigation', { name: 'Odjeljci' })).toHaveCount(0)
  await expectSettingsRedirect(page, '/settings/tenant')
  await expectSettingsRedirect(page, '/settings/members')
  await expect(page.getByRole('navigation', { name: 'Postavke tvrtke' })).toHaveCount(0)
})

/** Home, with the Tenant name as the only h1, and no request for that page's collection. */
async function expectOfficeAddressReturnsHome(page: Page, path: string, collection: string, tenantName: string) {
  const requested: string[] = []
  const onRequest = (request: { method: () => string, url: () => string }) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === collection)
      requested.push(request.url())
  }
  page.on('request', onRequest)
  try {
    await page.goto(path)
    await expect(page).toHaveURL('/')
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 1, name: tenantName })).toBeVisible()
    expect(requested).toEqual([])
  }
  finally {
    page.off('request', onRequest)
  }
}
