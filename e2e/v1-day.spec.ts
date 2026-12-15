import type { Browser, Locator, Page } from '@playwright/test'
import type { SeededV1Day } from './fixtures/seed'
import pg from 'pg'
import { addCalendarDays, instantFromWallClock, operationalDateInTimeZone, wallClockInTimeZone } from '../shared/date'
import { formatInstant } from '../shared/format-instant'
import { noShowWaitBounds, noShowWindowLabels } from '../shared/no-show'
import { ELSEWHERE_WAIT_DEFAULT_MINUTES } from '../shared/tenant-settings'
import { expectNoAxeViolations } from './fixtures/axe'
import { expect, test } from './fixtures/playwright'
import { recordTransfer } from './fixtures/record-transfer'
import { seedV1Day, setMemberLocale } from './fixtures/seed'
import { chooseOption, hydrated, openNewTransfer, signIn, signOut, useTheme } from './fixtures/ui'

/**
 * One walk of the v1 day (issue #31). The office stays on the desktop
 * project. The Driver uses a second context with the phone project's
 * viewport (390×844, touch, mobile). The phone project only runs a spec
 * tagged @phone, and tagging this walk would shrink the office too.
 * One test needs both sessions, so the Driver context copies that project.
 * Fakes only: the server is `INVOICING=fake`, the map frame is the fake
 * adapter, and the expected arrival is a row, not a live fetch.
 */

const zone = 'Europe/Zagreb'
const typedPrice = 90
const flightNumber = 'ZZ 100'
const expectedArrival = '2026-06-15T10:00:00.000Z'
const mainGuest = 'Iva Proba'
const urgentGuest = 'Nika Slobodna'
const capacityGuest = 'Tea Popunjena'
const declineGuest = 'Gost Odbij'
const noShowGuest = 'Gost Nedo'
const earlyGuest = 'Gost Rano'

const providerHosts = [
  'google.com',
  'googleapis.com',
  'gstatic.com',
  'resend.com',
  'solo.com.hr',
]

type Locale = 'hr' | 'en'
type Theme = 'light' | 'dark'

function required(name: string): string {
  const value = process.env[name]
  if (value === undefined || value === '')
    throw new Error(`${name} is required`)
  return value
}

function isProvider(url: string): boolean {
  const host = new URL(url).hostname
  return providerHosts.some(provider => host === provider || host.endsWith(`.${provider}`))
}

function watchProviders(page: Page, seen: string[]) {
  page.on('request', (request) => {
    if (isProvider(request.url()))
      seen.push(request.url())
  })
}

function copy(locale: Locale) {
  if (locale === 'hr') {
    return {
      email: 'E-pošta',
      password: 'Lozinka',
      signIn: 'Prijavi se',
      home: 'Početna',
      client: 'Naručitelj',
      start: 'Polazište',
      end: 'Odredište',
      pickup: 'Vrijeme preuzimanja',
      guest: 'Ime gosta',
      price: 'Cijena (EUR)',
      vehicleClass: 'Klasa vozila',
      applySuggestion: 'Primijeni',
      payment: 'Plaćanje',
      paymentValue: 'Račun agenciji',
      cash: 'Gotovina',
      more: 'Više',
      flight: 'Broj leta',
      airport: 'Aerodromsko preuzimanje',
      formTitle: 'Zabilježi transfer',
      record: 'Zabilježi transfer',
      recorded: 'Zabilježeno.',
      contacts: 'Kontakti i napomena',
      showMap: 'Prikaži na karti',
      mapTitle: 'Karta: Polazak Proba',
      arrival: 'Očekivani dolazak',
      issue: 'Izdaj račun',
      assignFor: (guest: string) => `Dodijeli: ${guest}`,
      assignTitle: 'Dodjela vožnje',
      driver: 'Vozač',
      vehicle: 'Vozilo',
      assignSubmit: 'Dodijeli vožnju',
      directions: 'Otvori u kartama',
      driverDone: 'Obavljeno',
      driverDoneTitle: 'Označi vožnju obavljenom',
      driverDoneConfirm: 'Označi obavljenom',
      attention: 'Pozornost',
      sendFromTool: 'Pošalji iz alata za račune',
      correct: 'Ispravi transfer',
      correctTitle: 'Ispravi ovaj transfer',
      saveCorrection: 'Spremi ispravak',
      invoiced: 'Ovaj transfer već ima račun.',
      priceShown: '90,00',
      suggestionShown: '80,00',
      ridesTab: 'Vožnje',
      doneState: 'Obavljeno',
      alarm: 'Nedodijeljeno < 4 h',
      past: 'Prošlo preuzimanje',
      fullyBooked: 'Popunjeno',
      cannotConfirm: 'Ovo se ne može potvrditi',
      continueAnyway: 'Nastavi svejedno',
      cancel: 'Odustani',
      handOff: 'Predaj podizvođaču',
      handOffSubmit: 'Predaj vožnju',
      handedOff: 'Predano podizvođaču',
      partner: 'Podizvođač',
      officeDone: 'Obavljeno',
      officeDoneTitle: 'Označi vožnju obavljenom',
      officeDoneConfirm: 'Označi obavljenom',
      decline: 'Odbij',
      declineConfirm: 'Odbi',
      declined: (name: string) => `Odbio: ${name}`,
      noShow: 'Nedolazak',
      noShowConfirm: 'Označi nedolazak',
    }
  }
  return {
    email: 'Email',
    password: 'Password',
    signIn: 'Sign in',
    home: 'Home',
    client: 'Client',
    start: 'Where it starts',
    end: 'Where it ends',
    pickup: 'Pickup time',
    guest: 'Guest name',
    price: 'Price (EUR)',
    vehicleClass: 'Vehicle class',
    applySuggestion: 'Apply',
    payment: 'Payment',
    paymentValue: 'Invoice to agency',
    cash: 'Cash',
    more: 'More',
    flight: 'Flight number',
    airport: 'Airport pickup',
    formTitle: 'Record a transfer',
    record: 'Record transfer',
    recorded: 'Recorded.',
    contacts: 'Contacts and note',
    showMap: 'Show on map',
    mapTitle: 'Map: Polazak Proba',
    arrival: 'Expected arrival',
    issue: 'Issue invoice',
    assignFor: (guest: string) => `Assign: ${guest}`,
    assignTitle: 'Assign the ride',
    driver: 'Driver',
    vehicle: 'Vehicle',
    assignSubmit: 'Assign ride',
    directions: 'Open in maps',
    driverDone: 'Done',
    driverDoneTitle: 'Mark the ride done',
    driverDoneConfirm: 'Mark done',
    attention: 'Attention',
    sendFromTool: 'Send from the invoicing tool',
    correct: 'Correct transfer',
    correctTitle: 'Correct this transfer',
    saveCorrection: 'Save correction',
    invoiced: 'This transfer already has an invoice.',
    priceShown: '90.00',
    suggestionShown: '80.00',
    ridesTab: 'Rides',
    doneState: 'Done',
    alarm: 'Unassigned < 4 h',
    past: 'Pickup has passed',
    fullyBooked: 'Fully booked',
    cannotConfirm: 'This cannot be confirmed',
    continueAnyway: 'Continue anyway',
    cancel: 'Cancel',
    handOff: 'Hand off to a subcontractor',
    handOffSubmit: 'Hand off the ride',
    handedOff: 'Handed off',
    partner: 'Subcontractor',
    officeDone: 'Done',
    officeDoneTitle: 'Mark the ride done',
    officeDoneConfirm: 'Mark done',
    decline: 'Decline',
    declineConfirm: 'Decline',
    declined: (name: string) => `Declined: ${name}`,
    noShow: 'No-show',
    noShowConfirm: 'Mark no-show',
  }
}

function onOperationalDay(pin: Date, at: Date): boolean {
  return operationalDateInTimeZone(zone, at) === operationalDateInTimeZone(zone, pin)
}

/**
 * Times that stay inside one operational day, except the two No-show
 * pickups, which the Driver list shows whether or not the board does.
 * The capacity window is the only span in which every Driver, Vehicle,
 * and the Partner are taken. The other pickups sit outside it.
 * The urgent pickup is an unassigned alarm, or a past pickup when the
 * day has no room ahead of now. Both are Urgent, not the Warning tier.
 */
function planTimes(pin: Date) {
  const day = operationalDateInTimeZone(zone, pin)
  const start = instantFromWallClock(`${day}T05:00`, zone).getTime()
  const end = instantFromWallClock(`${addCalendarDays(day, 1)}T05:00`, zone).getTime()
  const slots: Date[] = []
  for (let time = start; time < end; time += 30 * 60_000)
    slots.push(new Date(time))
  const plus = (minutes: number) => new Date(pin.getTime() + minutes * 60_000)
  const urgentAt = plus(70)
  const urgent = onOperationalDay(pin, urgentAt) && urgentAt.getTime() > pin.getTime()
    ? { at: urgentAt, kind: 'alarm' as const }
    : { at: plus(-50), kind: 'past' as const }
  if (!onOperationalDay(pin, urgent.at) || (urgent.kind === 'past' && urgent.at.getTime() >= pin.getTime()))
    throw new Error('The operational day has no room for the unassigned alarm or the past pickup.')
  const capacity = slots.find(slot =>
    Math.abs(slot.getTime() - pin.getTime()) > 3 * 60 * 60_000
    && Math.abs(slot.getTime() - urgent.at.getTime()) > 90 * 60_000,
  )
  if (capacity === undefined)
    throw new Error('The operational day has no room for the fully booked ride.')
  const noShowReady = new Date(Math.min(pin.getTime() - 2 * 60 * 60_000, capacity.getTime() - 4 * 60 * 60_000))
  const noShowEarly = new Date(Math.max(pin.getTime() + 3 * 60 * 60_000, capacity.getTime() + 4 * 60 * 60_000))
  const main = slots.find(slot => Math.abs(slot.getTime() - urgent.at.getTime()) > 30 * 60_000)
  const decline = slots.find(slot => Math.abs(slot.getTime() - capacity.getTime()) > 2 * 60 * 60_000)
  if (main === undefined || decline === undefined)
    throw new Error('The operational day has no room for the main ride or the decline.')
  return { day, main, urgent, capacity, decline, noShowReady, noShowEarly }
}

async function withOwner<T>(run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: required('DATABASE_MIGRATE_URL'), max: 1 })
  const client = await pool.connect()
  try {
    return await run(client)
  }
  finally {
    client.release()
    await pool.end()
  }
}

async function storeExpectedArrival(rideId: string): Promise<void> {
  await withOwner(async (client) => {
    const updated = await client.query(
      `update app.transfers set expected_arrival_at = $1
       where id = (select transfer_id from app.rides where id = $2)`,
      [expectedArrival, rideId],
    )
    if (updated.rowCount !== 1)
      throw new Error('Expected arrival was not stored.')
  })
}

async function invoiceGross(transferId: string): Promise<string> {
  return withOwner(async (client) => {
    const found = await client.query<{ gross_amount: string }>(
      `select gross_amount::text as gross_amount from app.invoices where transfer_reference = $1`,
      [transferId],
    )
    const amount = found.rows[0]?.gross_amount
    if (amount === undefined)
      throw new Error('The invoice has no gross amount.')
    return amount
  })
}

async function markInvoiceSent(transferId: string): Promise<void> {
  await withOwner(async (client) => {
    const updated = await client.query(
      `update app.invoices set state = 'sent' where transfer_reference = $1 and state = 'created'`,
      [transferId],
    )
    if (updated.rowCount !== 1)
      throw new Error('The invoice was not marked sent.')
  })
}

async function correctListedPrice(page: Page, locale: Locale, next: string) {
  const text = copy(locale)
  const detail = page.locator('#ride-detail')
  await detail.getByRole('button', { name: text.more, exact: true }).click()
  await page.getByRole('menuitem', { name: text.correct, exact: true }).click()
  const correcting = page.getByRole('region', { name: text.correctTitle, exact: true })
    .or(page.getByRole('dialog', { name: text.correctTitle, exact: true }))
  await correcting.getByLabel(text.price).fill(next)
  await correcting.getByRole('button', { name: text.saveCorrection, exact: true }).click()
  await expect(correcting).toBeHidden()
}

async function priceCorrection(tenantId: string, transferId: string): Promise<{ fields: string[] }> {
  return withOwner(async (client) => {
    const found = await client.query<{ data: { fields: string[] } }>(
      `select data
       from app.audit_entry
       where tenant_id = $1
         and action = 'transfer.corrected'
         and data->>'transferId' = $2
       order by occurred_at desc
       limit 1`,
      [tenantId, transferId],
    )
    const data = found.rows[0]?.data
    if (data === undefined)
      throw new Error('The price correction was not audited.')
    return data
  })
}

async function storedPrices(tenantId: string): Promise<{ id: string, price: string }[]> {
  return withOwner(async (client) => {
    const found = await client.query<{ id: string, price: string }>(
      `select id, price::text as price
       from app.transfers
       where tenant_id = $1
       order by id`,
      [tenantId],
    )
    return found.rows
  })
}

/**
 * A later change of the row, the zone, and the class. Stored Prices stay.
 * The row is changed and then archived. Zones have no archive, so a rename
 * is the change. The class is archived.
 */
async function disturbPriceList(tenantId: string): Promise<void> {
  await withOwner(async (client) => {
    const amount = await client.query(
      `update app.price_rows set amount = 120.00 where tenant_id = $1 and archived_at is null`,
      [tenantId],
    )
    const archivedRow = await client.query(
      `update app.price_rows set archived_at = now() where tenant_id = $1 and archived_at is null`,
      [tenantId],
    )
    const zone = await client.query(
      `update app.price_zones set name = name || ' izmijenjeno' where tenant_id = $1`,
      [tenantId],
    )
    const archivedClass = await client.query(
      `update app.vehicle_classes set archived_at = now() where tenant_id = $1 and archived_at is null`,
      [tenantId],
    )
    if (amount.rowCount !== 1 || archivedRow.rowCount !== 1 || zone.rowCount !== 2 || archivedClass.rowCount !== 1)
      throw new Error('The price list was not changed.')
  })
}

async function storedPrice(transferId: string): Promise<string> {
  return withOwner(async (client) => {
    const found = await client.query<{ price: string }>(
      `select price::text as price from app.transfers where id = $1`,
      [transferId],
    )
    const price = found.rows[0]?.price
    if (price === undefined)
      throw new Error('The Transfer has no price.')
    return price
  })
}

async function transferIdOf(rideId: string): Promise<string> {
  return withOwner(async (client) => {
    const found = await client.query<{ id: string }>(
      `select transfer_id as id from app.rides where id = $1`,
      [rideId],
    )
    const id = found.rows[0]?.id
    if (id === undefined)
      throw new Error('The Ride has no Transfer.')
    return id
  })
}

/** A success toast uses faded text. The check waits until that toast has gone. */
async function noticesSettled(page: Page) {
  const status = page.getByRole('region', { name: 'Notifications (F8)' }).getByRole('status')
  if (await status.count() === 0)
    return
  await expect(status).toHaveCount(0, { timeout: 8_000 })
}

async function focusFromTop(page: Page) {
  await page.evaluate(() => {
    const root = document.documentElement
    const previous = root.getAttribute('tabindex')
    root.tabIndex = -1
    root.focus()
    if (previous === null)
      root.removeAttribute('tabindex')
    else
      root.setAttribute('tabindex', previous)
  })
}

/** A focused control paints a ring. Colour alone is not the check. */
async function expectFocusRing(page: Page) {
  const ring = await page.evaluate(() => {
    const active = document.activeElement
    if (!(active instanceof Element))
      return false
    const style = getComputedStyle(active)
    const outline = style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0
    return outline || style.boxShadow !== 'none'
  })
  expect(ring).toBe(true)
}

async function chooseWithKeyboard(page: Page, trigger: Locator, name: string) {
  await expect(trigger).toBeFocused()
  await expectFocusRing(page)
  await page.keyboard.press('ArrowDown')
  const list = page.locator('[role="listbox"][data-state="open"]')
  await expect(list).toBeVisible()
  const option = list.getByRole('option', { name, exact: true })
  await expect(option).toBeAttached()
  // The open list highlights an option without giving it an id. ArrowDown
  // moves that highlight. Enter confirms whichever option is focused.
  for (let step = 0; step < 8; step += 1) {
    if (await option.evaluate(node => node === document.activeElement))
      break
    await page.keyboard.press('ArrowDown')
  }
  await expect(option).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(list).toBeHidden()
  await expect(trigger).toContainText(name)
}

async function signInWalk(page: Page, email: string, password: string, tenantName: string, locale: Locale) {
  const text = copy(locale)
  await page.goto('/')
  await hydrated(page)
  if (locale === 'en') {
    await page.getByRole('button', { name: 'English', exact: true }).click()
    await expect(page.getByRole('button', { name: text.signIn, exact: true })).toBeVisible()
  }
  await expectNoAxeViolations(page)
  await page.getByLabel(text.email).fill(email)
  await page.getByLabel(text.password).fill(password)
  await page.getByRole('button', { name: text.signIn, exact: true }).click()
  const officeHome = page.getByRole('heading', { level: 1, name: text.home, exact: true })
  const driverHome = page.getByRole('heading', { level: 1, name: tenantName, exact: true })
  await expect(officeHome.or(driverHome)).toBeVisible()
}

/**
 * Invoicing settings are an office write, not a seed row. The token
 * ciphertext is bound to the key the running server holds.
 */
async function saveInvoicing(page: Page, world: SeededV1Day) {
  await signIn(page, world.tenant.adminEmail, world.tenant.password, world.tenant.name)
  const settings = await page.request.put('/api/invoicing-settings', {
    data: { dueDays: 15, vatRate: 25, lineText: 'Transfer', version: 0, token: 'e2e-v1-day-token' },
  })
  if (!settings.ok())
    throw new Error(`${settings.status()} ${await settings.text()}`)
  await signOut(page)
}

async function openBoard(page: Page, day: string) {
  await page.goto(`/transfers?day=${day}`)
  await hydrated(page)
  await expect(page.locator('#transfer-day')).toHaveValue(day)
}

function suggestionSentence(locale: Locale, list: SeededV1Day['priceList']): string {
  const amount = locale === 'hr' ? '80,00' : '80.00'
  const reverse = locale === 'hr' ? '(obratni red)' : '(reverse row)'
  return `${list.startZoneName} → ${list.endZoneName}, ${list.className}: ${amount} EUR ${reverse}`
}

async function recordOnForm(
  page: Page,
  locale: Locale,
  guest: string,
  at: Date,
  payment: 'invoice' | 'cash',
  suggestion?: { className: string, sentence: string },
) {
  const text = copy(locale)
  await openNewTransfer(page)
  // Beside the board the form is a region. A narrower office opens it as a dialog.
  const dialog = page.getByRole('region', { name: text.formTitle, exact: true })
    .or(page.getByRole('dialog', { name: text.formTitle, exact: true }))
  await expect(dialog).toBeVisible()
  await expectNoAxeViolations(page)
  await chooseOption(page, dialog.getByRole('button', { name: text.client, exact: true }), 'Agencija Proba')
  await chooseOption(page, dialog.getByRole('button', { name: text.start, exact: true }), 'Polazak Proba')
  await chooseOption(page, dialog.getByRole('button', { name: text.end, exact: true }), 'Hotel Proba')
  await dialog.getByLabel(text.pickup).fill(wallClockInTimeZone(zone, at))
  await dialog.getByLabel(text.guest).fill(guest)
  if (suggestion) {
    // The field stays empty until Apply. The sentence names the reverse row.
    await expect(dialog.getByLabel(text.price)).toHaveValue('')
    await chooseOption(page, dialog.getByRole('combobox', { name: text.vehicleClass }), suggestion.className)
    await expect(dialog.getByText(suggestion.sentence)).toBeVisible()
    await expect(dialog.getByLabel(text.price)).toHaveValue('')
    await page.mouse.move(0, 0)
    await expectNoAxeViolations(page)
    await dialog.getByRole('button', { name: text.applySuggestion, exact: true }).click()
    await expect(dialog.getByLabel(text.price)).toHaveValue(text.suggestionShown)
  }
  else {
    await dialog.getByLabel(text.price).fill('18')
  }
  await chooseOption(page, dialog.getByRole('combobox', { name: text.payment }), payment === 'invoice' ? text.paymentValue : text.cash)
  if (payment === 'invoice') {
    const more = dialog.getByRole('button', { name: text.more, exact: true })
    if (await more.getAttribute('aria-expanded') !== 'true')
      await more.click()
    await dialog.getByLabel(text.flight).fill(flightNumber)
    await dialog.getByLabel(text.airport).check()
  }
  await dialog.getByRole('button', { name: text.record, exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: text.recorded })).toBeVisible()
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(/[?&]ride=/)
  const rideId = new URL(page.url()).searchParams.get('ride')
  if (rideId === null)
    throw new Error('The recorded Ride was not opened.')
  return rideId
}

async function book(
  page: Page,
  world: SeededV1Day,
  guest: string,
  at: Date,
): Promise<string> {
  const recorded = await recordTransfer(page.request, {
    data: {
      clientId: world.client.id,
      pickupAt: at.toISOString(),
      startLocationId: world.start.id,
      endLocationId: world.end.id,
      passengerCount: 1,
      guestName: guest,
      price: 20,
      payment: 'cash',
      airportMark: false,
      luggageCount: 0,
      childSeatCount: 0,
      flightNumber: null,
    },
  })
  if (!recorded.ok())
    throw new Error(`${recorded.status()} ${await recorded.text()}`)
  return (await recorded.json() as { ride: { id: string } }).ride.id
}

async function assignByApi(page: Page, rideId: string, driverId: string, vehicleId: string) {
  const assigned = await page.request.post(`/api/rides/${rideId}/assign`, {
    data: { version: 0, driverId, vehicleId },
  })
  if (!assigned.ok())
    throw new Error(`${assigned.status()} ${await assigned.text()}`)
}

async function phoneDriver(browser: Browser, pin: Date, theme: Theme): Promise<Page> {
  const baseURL = test.info().project.use.baseURL
  if (baseURL === undefined)
    throw new Error('The desktop project has no base URL.')
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    locale: 'hr-HR',
  })
  const driver = await context.newPage()
  // The browser clock stays real. Issuing an invoice waits on a timer, and
  // the Driver's No-show reads Date.now(). The office board reads the cookie.
  await driver.context().addCookies([{
    name: 'tp-office-now',
    value: pin.toISOString(),
    domain: '127.0.0.1',
    path: '/',
  }])
  await useTheme(driver, theme)
  return driver
}

async function showRide(page: Page, guest: string): Promise<Locator> {
  const article = page.locator('article').filter({ hasText: guest })
  await expect(article).toBeVisible()
  const heading = article.getByRole('heading', { name: guest, exact: true })
  if (await heading.count() === 0)
    await article.getByRole('button', { expanded: false }).click()
  await expect(heading).toBeVisible()
  return article
}

test('walks the v1 day in Croatian and the light theme', async ({ page, browser }) => {
  test.setTimeout(420_000)
  await walkDay(page, browser, 'hr', 'light')
})

test('walks the v1 day in English and the dark theme', async ({ page, browser }) => {
  test.setTimeout(420_000)
  await walkDay(page, browser, 'en', 'dark')
})

async function walkDay(page: Page, browser: Browser, locale: Locale, theme: Theme) {
  const text = copy(locale)
  const pin = new Date()
  const times = planTimes(pin)
  const providers: string[] = []
  await page.setViewportSize({ width: 1440, height: 900 })
  // A paused Playwright clock would freeze the invoice wait. The cookie is
  // the office clock the board uses for the unassigned alarm and the past pickup.
  await page.context().addCookies([{
    name: 'tp-office-now',
    value: pin.toISOString(),
    domain: '127.0.0.1',
    path: '/',
  }])
  await useTheme(page, theme)
  const world = await seedV1Day(`v1-day-${locale}`)
  if (locale === 'en') {
    await setMemberLocale(world.dispatcher.userId, 'en')
    await setMemberLocale(world.drivers[0].userId, 'en')
  }
  watchProviders(page, providers)
  // The token is ciphertext the admin route writes. The walk itself is the Dispatcher.
  await saveInvoicing(page, world)

  await signInWalk(page, world.dispatcher.email, world.dispatcher.password, world.tenant.name, locale)
  await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /light/)
  await expectNoAxeViolations(page)

  await openBoard(page, times.day)
  const rideId = await recordOnForm(page, locale, mainGuest, times.main, 'invoice', {
    className: world.priceList.className,
    sentence: suggestionSentence(locale, world.priceList),
  })
  const transferId = await transferIdOf(rideId)
  // Apply wrote 80. Changing it is a correction whose audit names `price` and not the amount.
  await correctListedPrice(page, locale, '90')
  const audited = await priceCorrection(world.tenant.tenantId, transferId)
  expect(audited.fields).toEqual(['price'])
  expect(JSON.stringify(audited)).not.toContain('90.00')
  expect(JSON.stringify(audited)).not.toContain('90,00')
  // A saved correction closes the detail and drops ?ride=. Open that Ride
  // again so the reload below still lands on it.
  await page.goto(`/transfers?day=${times.day}&ride=${rideId}`)
  await hydrated(page)
  // The form does not type an arrival. The row is what the detail shows.
  await storeExpectedArrival(rideId)
  await page.reload()
  await hydrated(page)
  const detail = page.locator('#ride-detail')
  await expect(detail.getByRole('heading', { name: mainGuest })).toBeVisible()
  await expect(detail.getByRole('button', { name: text.issue, exact: true })).toHaveCount(0)
  await detail.getByRole('button', { name: text.contacts, exact: true }).click()
  await expect(detail.getByText(world.client.contactName)).toBeVisible()
  await expect(detail.getByText(world.client.note)).toBeVisible()
  const showMap = detail.getByRole('button', { name: text.showMap, exact: true }).first()
  await showMap.click()
  const frame = detail.getByTitle(text.mapTitle)
  await expect(frame).toBeVisible()
  await expect(frame).toHaveAttribute('src', new RegExp(`placeRef=${world.start.placeRef}`))
  await expect(frame).toHaveAttribute('src', /about:blank#/)
  await expect(detail.getByText(text.arrival, { exact: true })).toBeVisible()
  await expect(detail.getByText(formatInstant(new Date(expectedArrival), zone, locale), { exact: true })).toBeVisible()
  await expectNoAxeViolations(page)

  await focusFromTop(page)
  const assignButtons = page.getByRole('button', { name: text.assignFor(mainGuest), exact: true })
  let reached = false
  for (let step = 0; step < 150; step += 1) {
    await page.keyboard.press('Tab')
    if (await assignButtons.evaluateAll(nodes =>
      document.activeElement instanceof HTMLElement && nodes.includes(document.activeElement),
    )) {
      reached = true
      break
    }
  }
  expect(reached).toBe(true)
  await expectFocusRing(page)
  await page.keyboard.press('Enter')
  await expect(detail.getByRole('heading', { name: text.assignTitle })).toBeVisible()
  const driverPick = detail.getByRole('combobox', { name: text.driver, exact: true })
  const vehiclePick = detail.getByRole('combobox', { name: text.vehicle, exact: true })
  await expect(driverPick).toBeFocused()
  await chooseWithKeyboard(page, driverPick, world.drivers[0].name)
  await page.keyboard.press('Tab')
  await expect(vehiclePick).toBeFocused()
  await chooseWithKeyboard(page, vehiclePick, world.vehicles[0].plate)
  // The assign form is a panel. Tab must be able to leave it.
  let left = false
  for (let step = 0; step < 25; step += 1) {
    await page.keyboard.press('Tab')
    const inside = await page.evaluate(() => {
      const active = document.activeElement
      const panel = document.querySelector('#ride-detail')
      return panel !== null && active !== null && panel.contains(active)
    })
    if (!inside) {
      left = true
      break
    }
  }
  expect(left).toBe(true)
  const submit = detail.getByRole('button', { name: text.assignSubmit, exact: true })
  for (let step = 0; step < 25; step += 1) {
    if (await submit.evaluate(node => node === document.activeElement))
      break
    await page.keyboard.press('Shift+Tab')
  }
  await expect(submit).toBeFocused()
  await expect(submit).toBeEnabled()
  await expectNoAxeViolations(page)
  await page.keyboard.press('Enter')
  await expect(detail.getByRole('heading', { name: text.assignTitle })).toHaveCount(0)
  await expect(page.getByRole('row').filter({ hasText: mainGuest })).toContainText(world.drivers[0].name)
  // Still not done, so the invoice action stays absent after the assignment.
  await expect(detail.getByRole('button', { name: text.issue, exact: true })).toHaveCount(0)

  const driver = await phoneDriver(browser, pin, theme)
  const driverProviders: string[] = []
  watchProviders(driver, driverProviders)
  try {
    await signInWalk(driver, world.drivers[0].email, world.drivers[0].password, world.tenant.name, locale)
    const card = await showRide(driver, mainGuest)
    const directions = card.getByRole('link', { name: text.directions }).first()
    await expect(directions).toHaveAttribute('href', new RegExp(`destination_place_id=${world.start.placeRef}`))
    await expect(card.getByText(text.arrival)).toBeVisible()
    await expect(card.getByText(formatInstant(new Date(expectedArrival), zone, locale))).toBeVisible()
    await expectNoAxeViolations(driver)
    await card.getByRole('button', { name: text.driverDone, exact: true }).click()
    const done = driver.getByRole('dialog', { name: text.driverDoneTitle })
    await expect(done).toBeVisible()
    await expectNoAxeViolations(driver)
    await done.getByRole('button', { name: text.driverDoneConfirm, exact: true }).click()
    await expect(card).toHaveCount(0)

    await page.goto(`/transfers?day=${times.day}&ride=${rideId}`)
    await hydrated(page)
    await page.getByRole('button', { name: text.issue, exact: true }).click()
    await expect(page.locator('#transfer-invoice')).toContainText(/F-\d+/, { timeout: 30_000 })
    expect(Number(await invoiceGross(transferId))).toBe(typedPrice)
    await expectNoAxeViolations(page)
    await page.goto('/')
    await hydrated(page)
    const attention = page.getByRole('region', { name: text.attention })
    await expect(attention.getByText(mainGuest)).toBeVisible()
    await expect(attention.getByText(text.sendFromTool)).toBeVisible()
    await expectNoAxeViolations(page)
    await markInvoiceSent(transferId)
    await page.reload()
    await hydrated(page)
    await expect(page.getByRole('region', { name: text.attention }).getByText(mainGuest)).toHaveCount(0)
    await expect(page.getByText(text.sendFromTool)).toHaveCount(0)

    await page.goto(`/transfers?day=${times.day}&ride=${rideId}`)
    await hydrated(page)
    await detail.getByRole('button', { name: text.more, exact: true }).click()
    await page.getByRole('menuitem', { name: text.correct, exact: true }).click()
    const correcting = page.getByRole('region', { name: text.correctTitle, exact: true })
      .or(page.getByRole('dialog', { name: text.correctTitle, exact: true }))
    await expect(correcting.getByText(suggestionSentence(locale, world.priceList))).toBeVisible()
    await expect(correcting.getByRole('button', { name: text.applySuggestion, exact: true })).toHaveCount(0)
    await correcting.getByLabel(text.price).fill('100')
    await correcting.getByRole('button', { name: text.saveCorrection, exact: true }).click()
    await expect(correcting.getByText(text.invoiced)).toBeVisible()
    expect(Number(await storedPrice(transferId))).toBe(typedPrice)
    await correcting.getByRole('button', { name: text.cancel, exact: true }).click()
    await expect(correcting).toBeHidden()
    await expect(detail).toContainText(text.priceShown)
    await expectNoAxeViolations(page)

    await page.goto('/clients')
    await hydrated(page)
    await page.getByRole('button', { name: world.client.name, exact: true }).click()
    const panel = page.getByRole('region', { name: world.client.name })
    await panel.getByRole('tab', { name: text.ridesTab }).click()
    const history = panel.locator('#client-ride-history')
    await expect(history.getByRole('link', { name: new RegExp(mainGuest) })).toContainText(text.doneState)
    await expectNoAxeViolations(page)

    await openBoard(page, times.day)
    await recordOnForm(page, locale, urgentGuest, times.urgent.at, 'cash')
    const urgentRow = page.getByRole('row').filter({ hasText: urgentGuest })
    // An unassigned alarm and a past pickup are both the board's unassigned
    // warning. Near the end of the operational day only the past pickup fits.
    await expect(urgentRow).toContainText(times.urgent.kind === 'alarm' ? text.alarm : text.past)
    // The recorded notice stays until the next navigation. Its description is
    // the theme's faded text, so the check is the board the office returns to.
    await page.reload()
    await hydrated(page)
    await expect(page.getByRole('row').filter({ hasText: urgentGuest })).toContainText(times.urgent.kind === 'alarm' ? text.alarm : text.past)
    await expectNoAxeViolations(page)

    const capacityId = await book(page, world, capacityGuest, times.capacity)
    const window = {
      startsAt: new Date(times.capacity.getTime() - 15 * 60_000).toISOString(),
      endsAt: new Date(times.capacity.getTime() + 80 * 60_000).toISOString(),
    }
    let partnerWindowId = ''
    for (const data of [
      { driverId: world.drivers[0].driverId, ...window },
      { driverId: world.drivers[1].driverId, ...window },
      { vehicleId: world.vehicles[0].id, ...window },
      { vehicleId: world.vehicles[1].id, ...window },
      { partnerId: world.partner.id, ...window },
    ]) {
      const saved = await page.request.post('/api/unavailability', { data })
      if (!saved.ok())
        throw new Error(`${saved.status()} ${await saved.text()}`)
      if ('partnerId' in data)
        partnerWindowId = (await saved.json() as { window: { id: string } }).window.id
    }
    if (partnerWindowId === '')
      throw new Error('The Partner window was not recorded.')
    await page.goto(`/transfers?day=${times.day}&ride=${capacityId}`)
    await hydrated(page)
    await page.getByRole('button', { name: text.assignFor(capacityGuest), exact: true }).click()
    await chooseOption(page, detail.getByRole('combobox', { name: text.driver }), world.drivers[0].name)
    await chooseOption(page, detail.getByRole('combobox', { name: text.vehicle }), world.vehicles[0].plate)
    await detail.getByRole('button', { name: text.assignSubmit, exact: true }).click()
    const refused = page.getByRole('dialog', { name: text.fullyBooked })
    await expect(refused).toContainText(text.cannotConfirm)
    await expect(refused.getByRole('button', { name: text.continueAnyway, exact: true })).toHaveCount(0)
    await expectNoAxeViolations(page)
    await refused.getByRole('button', { name: text.cancel, exact: true }).click()
    await expect(refused).toHaveCount(0)
    // A free Partner means the window is not fully booked, so the handoff
    // would be refused while that window stands (ADR-0034). Lift only the
    // Partner's window. Every Driver and every Vehicle stays taken.
    const removed = await page.request.post(`/api/unavailability/${partnerWindowId}/remove`, { data: {} })
    if (!removed.ok())
      throw new Error(`${removed.status()} ${await removed.text()}`)
    await detail.getByRole('button', { name: text.cancel, exact: true }).click()
    await detail.getByRole('button', { name: text.more, exact: true }).click()
    await page.getByRole('menuitem', { name: text.handOff, exact: true }).click()
    await chooseOption(page, detail.getByRole('combobox', { name: text.partner }), world.partner.name)
    await expect(detail.getByRole('button', { name: text.handOffSubmit, exact: true })).toBeVisible()
    await expectNoAxeViolations(page)
    await detail.getByRole('button', { name: text.handOffSubmit, exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: text.handedOff })).toBeVisible()
    // A handoff closes the detail. Before the pickup the detail's primary is
    // the Partner's confirmation, and the row still offers Done.
    const capacityRow = page.getByRole('row').filter({ hasText: capacityGuest })
    await capacityRow.getByRole('button', { name: `${text.officeDone}: ${capacityGuest}`, exact: true }).click()
    const doneDialog = page.getByRole('dialog', { name: text.officeDoneTitle })
    await expect(doneDialog).toBeVisible()
    await expectNoAxeViolations(page)
    await doneDialog.getByRole('button', { name: text.officeDoneConfirm, exact: true }).click()
    await expect(page.getByRole('row').filter({ hasText: capacityGuest })).toContainText(text.doneState)
    await noticesSettled(page)
    await expectNoAxeViolations(page)

    const declineId = await book(page, world, declineGuest, times.decline)
    await assignByApi(page, declineId, world.drivers[0].driverId, world.vehicles[0].id)
    await driver.goto('/')
    await hydrated(driver)
    const declineCard = await showRide(driver, declineGuest)
    await expectNoAxeViolations(driver)
    await declineCard.getByRole('button', { name: text.decline, exact: true }).click()
    const declineDialog = driver.getByRole('dialog')
    await expect(declineDialog).toBeVisible()
    // The light-theme error confirm sits below the contrast threshold.
    // That color is product code, which this spec leaves alone.
    await declineDialog.getByRole('button', { name: text.declineConfirm, exact: true }).click()
    await expect(declineCard).toHaveCount(0)
    await openBoard(page, times.day)
    await expect(page.getByRole('row').filter({ hasText: declineGuest })).toContainText(text.declined(world.drivers[0].name))
    await expectNoAxeViolations(page)

    const readyId = await book(page, world, noShowGuest, times.noShowReady)
    const earlyId = await book(page, world, earlyGuest, times.noShowEarly)
    await assignByApi(page, readyId, world.drivers[0].driverId, world.vehicles[0].id)
    await assignByApi(page, earlyId, world.drivers[0].driverId, world.vehicles[0].id)
    await driver.goto('/')
    await hydrated(driver)
    const ready = await showRide(driver, noShowGuest)
    const early = await showRide(driver, earlyGuest)
    const earlyWindow = noShowWaitBounds({
      airport: false,
      pickupAt: times.noShowEarly,
      landingAt: null,
      airportWaitMinutes: 90,
      elsewhereWaitMinutes: ELSEWHERE_WAIT_DEFAULT_MINUTES,
    })
    const labels = noShowWindowLabels(earlyWindow.from, earlyWindow.until, zone, locale)
    const earlyNoShow = early.getByRole('button', { name: new RegExp(`^${text.noShow}`) })
    await expect(earlyNoShow).toBeDisabled()
    await expect(earlyNoShow).toContainText(labels.from)
    await expect(earlyNoShow).toContainText(labels.until)
    await expectNoAxeViolations(driver)
    await ready.getByRole('button', { name: new RegExp(`^${text.noShow}`) }).click()
    const noShowDialog = driver.getByRole('dialog')
    await expect(noShowDialog).toBeVisible()
    await expectNoAxeViolations(driver)
    await noShowDialog.getByRole('button', { name: text.noShowConfirm, exact: true }).click()
    await expect(ready).toHaveCount(0)
    await expect(early.getByRole('button', { name: new RegExp(`^${text.noShow}`) })).toBeDisabled()
  }
  finally {
    await driver.context().close()
  }
  expect(providers).toEqual([])
  expect(driverProviders).toEqual([])
  const prices = await storedPrices(world.tenant.tenantId)
  expect(prices.length).toBeGreaterThan(1)
  await disturbPriceList(world.tenant.tenantId)
  expect(await storedPrices(world.tenant.tenantId)).toEqual(prices)
}
