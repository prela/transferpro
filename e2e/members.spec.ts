import type { APIResponse, Page } from '@playwright/test'
import { expect, test } from './fixtures/playwright'
import { recordTransfer } from './fixtures/record-transfer'
import { seedMember, seedTenant } from './fixtures/seed'
import { chooseOption, openMembers, signIn } from './fixtures/ui'

const licence = '2030-06-01'
const futureRides = 'Buduće vožnje ovog člana vraćaju se u nedodijeljeno.'
const oneReleased = '1 vožnja vraćena je u nedodijeljeno.'

async function createdId(response: APIResponse): Promise<string> {
  if (!response.ok())
    throw new Error(`${response.status()} ${await response.text()}`)
  const body = await response.json() as { id: string }
  return body.id
}

/**
 * A driver member, a linked Driver, and one assigned Ride two days ahead.
 * Home lists that Ride under Nedodijeljeno once it is released.
 */
async function driverWithFutureRide(page: Page, label: string, guest: string): Promise<{ driverName: string }> {
  const tenant = await seedTenant(label)
  const driver = await seedMember(tenant.tenantId, 'driver', 'Vozač')
  await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
  const driverId = await createdId(await page.request.post('/api/drivers', {
    data: {
      name: driver.name,
      kind: 'own',
      phone: '+385911663100',
      drivingLicenceExpiresOn: licence,
      transportLicenceExpiresOn: licence,
      memberUserId: driver.userId,
    },
  }))
  const clientId = await createdId(await page.request.post('/api/clients', {
    data: { name: 'Agencija Odlazak', kind: 'agency' },
  }))
  const startLocationId = await createdId(await page.request.post('/api/locations', {
    data: { name: 'Polazak Odlazak', kind: 'address' },
  }))
  const endLocationId = await createdId(await page.request.post('/api/locations', {
    data: { name: 'Dolazak Odlazak', kind: 'hotel' },
  }))
  const vehicleId = await createdId(await page.request.post('/api/vehicles', {
    data: {
      registrationPlate: 'ZG6630EE',
      kind: 'fixed',
      seatCount: 4,
      registrationExpiresOn: licence,
      technicalInspectionExpiresOn: licence,
      insuranceExpiresOn: licence,
    },
  }))
  const recorded = await recordTransfer(page.request, {
    data: {
      clientId,
      pickupAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
      startLocationId,
      endLocationId,
      passengerCount: 1,
      guestName: guest,
      price: 42.5,
      payment: 'cash',
      airportMark: false,
      luggageCount: 0,
      childSeatCount: 0,
    },
  })
  expect(recorded.ok()).toBeTruthy()
  const body = await recorded.json() as { ride: { id: string } }
  const assigned = await page.request.post(`/api/rides/${body.ride.id}/assign`, {
    data: { version: 0, driverId, vehicleId },
  })
  expect(assigned.ok()).toBeTruthy()
  return { driverName: driver.name }
}

test('admin changes a role and removes the member through the confirmation modal', async ({ page }) => {
  const tenant = await seedTenant('members')
  const driver = await seedMember(tenant.tenantId, 'driver', 'Vozač')
  await signIn(page, tenant.adminEmail, tenant.password, tenant.name)
  await openMembers(page)

  const row = page.getByRole('row', { name: driver.name })
  await row.getByRole('button', { name: `Radnje: ${driver.name}` }).click()
  await page.getByRole('menuitem', { name: 'Promijeni ulogu', exact: true }).click()
  const roleDialog = page.getByRole('dialog', { name: 'Promijeni ulogu' })
  await expect(roleDialog).toContainText(`Nova uloga vrijedi odmah. ${driver.name} gubi pristup prethodne uloge.`)
  await chooseOption(page, roleDialog.getByRole('combobox', { name: 'Nova uloga' }), 'Dispečer')
  await roleDialog.getByRole('button', { name: 'Promijeni ulogu', exact: true }).click()
  await expect(roleDialog).toBeHidden()
  await expect(row).toContainText('Dispečer')

  await row.getByRole('button', { name: `Radnje: ${driver.name}` }).click()
  await page.getByRole('menuitem', { name: 'Ukloni', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(driver.name)
  await expect(dialog).toContainText('Jeste li sigurni da želite ukloniti ovog člana?')
  await expect(dialog).toContainText('Odmah će izgubiti pristup.')
  await dialog.getByRole('button', { name: 'Da, ukloni', exact: true }).click()
  await expect(page.getByRole('row', { name: driver.name })).toHaveCount(0)
})

test('removing a driver releases a future Ride and shows it under Nedodijeljeno', async ({ page }) => {
  const guest = 'Gost Odlazi'
  const { driverName } = await driverWithFutureRide(page, 'members-release', guest)
  await openMembers(page)

  const row = page.getByRole('row', { name: driverName })
  await row.getByRole('button', { name: `Radnje: ${driverName}` }).click()
  await page.getByRole('menuitem', { name: 'Ukloni', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(futureRides)
  await dialog.getByRole('button', { name: 'Da, ukloni', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText(oneReleased)).toBeVisible()
  await expect(page.getByRole('row', { name: driverName })).toHaveCount(0)

  await page.goto('/')
  await expect(page.getByRole('region', { name: 'Nedodijeljeno' })).toContainText(guest)
})

test('changing a driver to dispatcher releases a future Ride and shows it under Nedodijeljeno', async ({ page }) => {
  const guest = 'Gost Dispecer'
  const { driverName } = await driverWithFutureRide(page, 'members-role', guest)
  await openMembers(page)

  const row = page.getByRole('row', { name: driverName })
  await row.getByRole('button', { name: `Radnje: ${driverName}` }).click()
  await page.getByRole('menuitem', { name: 'Promijeni ulogu', exact: true }).click()
  const roleDialog = page.getByRole('dialog', { name: 'Promijeni ulogu' })
  await chooseOption(page, roleDialog.getByRole('combobox', { name: 'Nova uloga' }), 'Dispečer')
  await expect(roleDialog).toContainText(futureRides)
  await roleDialog.getByRole('button', { name: 'Promijeni ulogu', exact: true }).click()
  await expect(roleDialog).toBeHidden()
  await expect(page.getByText(oneReleased)).toBeVisible()
  await expect(row).toContainText('Dispečer')

  await page.goto('/')
  await expect(page.getByRole('region', { name: 'Nedodijeljeno' })).toContainText(guest)
})
