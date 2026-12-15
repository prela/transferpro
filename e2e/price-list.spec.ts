import { expectNoAxeViolations } from './fixtures/axe'
import { expect, test } from './fixtures/playwright'
import { seedMember, seedTenant } from './fixtures/seed'
import { chooseOption, signIn, signOut, switchLocale, switchTheme } from './fixtures/ui'

const startPlace = 'Polazak Cjenik'
const endPlace = 'Dolazak Cjenik'
const vehicleClass = 'Karavan'
const startZone = 'Zona polaska'
const endZone = 'Zona dolaska'

test('an admin builds a class, a zone with two locations, and a price, in both themes', async ({ page }) => {
  test.setTimeout(90_000)
  const tenant = await seedTenant('price-list-admin')
  await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
  expect((await page.request.post('/api/locations', { data: { name: startPlace, kind: 'address' } })).ok()).toBeTruthy()
  expect((await page.request.post('/api/locations', { data: { name: endPlace, kind: 'hotel' } })).ok()).toBeTruthy()

  await page.getByRole('link', { name: 'Cjenik', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Cjenik' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Klase vozila' })).toBeVisible()
  await expect(page.getByText('Još nema klasa vozila.')).toBeVisible()

  const classes = page.getByRole('region', { name: 'Klase vozila' })
  await classes.getByRole('button', { name: '+ Dodaj', exact: true }).click()
  let dialog = page.getByRole('dialog')
  await dialog.getByLabel('Ime').fill(vehicleClass)
  await dialog.getByRole('button', { name: 'Dodaj klasu', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('button', { name: vehicleClass, exact: true })).toBeVisible()

  const zones = page.getByRole('region', { name: 'Cjenovne zone' })
  await zones.getByRole('button', { name: '+ Dodaj', exact: true }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Ime').fill(startZone)
  await dialog.getByRole('button', { name: 'Dodaj cjenovnu zonu', exact: true }).click()
  await expect(dialog).toBeHidden()

  await page.getByRole('button', { name: startZone, exact: true }).click()
  dialog = page.getByRole('dialog')
  await chooseOption(page, dialog.getByRole('button', { name: 'Lokacija', exact: true }), startPlace)
  await dialog.getByRole('button', { name: 'Dodaj lokaciju', exact: true }).click()
  await expect(dialog.getByRole('listitem').filter({ hasText: startPlace })).toBeVisible()
  await chooseOption(page, dialog.getByRole('button', { name: 'Lokacija', exact: true }), endPlace)
  await dialog.getByRole('button', { name: 'Dodaj lokaciju', exact: true }).click()
  await expect(dialog.getByRole('listitem').filter({ hasText: endPlace })).toBeVisible()
  await dialog.getByRole('button', { name: 'Odustani', exact: true }).click()
  await expect(dialog).toBeHidden()

  const startRow = zones.getByRole('row', { name: startZone })
  await expect(startRow).toContainText(startPlace)
  await expect(startRow).toContainText(endPlace)

  await zones.getByRole('button', { name: '+ Dodaj', exact: true }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Ime').fill(endZone)
  await dialog.getByRole('button', { name: 'Dodaj cjenovnu zonu', exact: true }).click()
  await expect(dialog).toBeHidden()

  const prices = page.getByRole('region', { name: 'Cijene' })
  await prices.getByRole('button', { name: '+ Dodaj', exact: true }).click()
  dialog = page.getByRole('dialog')
  await chooseOption(page, dialog.getByRole('combobox', { name: 'Iz cjenovne zone' }), startZone)
  await chooseOption(page, dialog.getByRole('combobox', { name: 'U cjenovnu zonu' }), endZone)
  await chooseOption(page, dialog.getByRole('combobox', { name: 'Klasa vozila' }), vehicleClass)
  await dialog.getByLabel('Iznos (EUR)').fill('40.00')
  await dialog.getByRole('button', { name: 'Dodaj cijenu', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(prices.getByRole('cell', { name: '40.00 EUR', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: `${startZone} → ${endZone}`, exact: true })).toBeVisible()

  await page.getByRole('button', { name: endZone, exact: true }).click()
  dialog = page.getByRole('dialog')
  await chooseOption(page, dialog.getByRole('button', { name: 'Lokacija', exact: true }), startPlace)
  await expect(dialog.getByText(`Ova lokacija napušta cjenovnu zonu ${startZone}.`, { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Premjesti lokaciju', exact: true }).click()
  await expect(dialog.getByRole('listitem').filter({ hasText: startPlace })).toBeVisible()
  await dialog.getByRole('button', { name: 'Odustani', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(zones.getByRole('row', { name: startZone })).not.toContainText(startPlace)
  await expect(zones.getByRole('row', { name: endZone })).toContainText(startPlace)

  await expectNoAxeViolations(page)
  await switchTheme(page, 'dark')
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(page.getByRole('heading', { level: 1, name: 'Cjenik' })).toBeVisible()
  await expectNoAxeViolations(page)
  await switchTheme(page, 'light')
  await expect(page.locator('html')).not.toHaveClass(/dark/)

  await switchLocale(page, 'en')
  await expect(page.getByRole('heading', { level: 1, name: 'Price list' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Vehicle classes' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Price zones' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Prices' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Prices' }).getByRole('cell', { name: '40.00 EUR', exact: true })).toBeVisible()
})

test('a dispatcher reads the price list and a write is refused', async ({ page }) => {
  const tenant = await seedTenant('price-list-disp')
  await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
  expect((await page.request.post('/api/vehicle-classes', { data: { name: vehicleClass } })).ok()).toBeTruthy()
  await signOut(page)

  const dispatcher = await seedMember(tenant.tenantId, 'dispatcher', 'Dispecer')
  await signIn(page, dispatcher.email, dispatcher.password, tenant.name)
  await page.getByRole('link', { name: 'Cjenik', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Cjenik' })).toBeVisible()
  await expect(page.getByText('Samo administrator može mijenjati cjenik.')).toBeVisible()
  await expect(page.getByRole('cell', { name: vehicleClass, exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '+ Dodaj', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Radnje:/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: vehicleClass, exact: true })).toHaveCount(0)

  const refused = await page.request.post('/api/vehicle-classes', { data: { name: 'Skrivena' } })
  expect(refused.status()).toBe(403)
})
