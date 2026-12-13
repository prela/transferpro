import type { OfficeHomeRide } from './office-home'
import { expect, it } from 'vitest'
import { instantFromWallClock } from './date'
import { buildOfficeHome, officeHomeAwaitingPartnerPath, officeHomeBlocks, officeHomeCountPath, officeHomeSchema, officeHomeUrgentKeys, officeHomeUrgentRideCount } from './office-home'

/**
 * The office home snapshot. Lists keep every matching Ride. Counts keep
 * only the operational day that contains `now`. Expected guests are
 * literals, not a second copy of the classifier.
 */

const zone = 'Europe/Zagreb'

function ride(overrides: Partial<OfficeHomeRide> & Pick<OfficeHomeRide, 'rideId' | 'pickupAt' | 'state' | 'guestName'>): OfficeHomeRide {
  return {
    passengerCount: 2,
    clientName: 'Agencija Mora',
    start: 'Zračna luka Izmišljena',
    end: 'Hotel Excelsior',
    driverId: null,
    driverName: null,
    vehiclePlate: null,
    price: '42.50',
    payment: 'cash',
    flightNumber: null,
    landingAt: null,
    expectedArrival: null,
    tabla: '',
    mustAccept: null,
    partnerConfirmed: false,
    version: 0,
    changedAt: null,
    changedByName: null,
    ...overrides,
  }
}

function guests(rows: readonly { guestName: string }[]): string[] {
  return rows.map(row => row.guestName)
}

it('lists every unfinished unassigned Ride soonest first, and marks only the four hours before pickup', () => {
  const now = new Date('2026-06-15T08:00:00.000Z')
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-000000000003',
      guestName: 'Later',
      pickupAt: '2026-06-15T12:00:00.001Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000002',
      guestName: 'Same late',
      pickupAt: '2026-06-15T09:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000001',
      guestName: 'Same early',
      pickupAt: '2026-06-15T09:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000004',
      guestName: 'Window start',
      pickupAt: '2026-06-15T12:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000005',
      guestName: 'At pickup',
      pickupAt: '2026-06-15T08:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000006',
      guestName: 'Already past',
      pickupAt: '2026-06-15T07:59:59.999Z',
      state: 'unassigned',
    }),
  ], now, zone)

  expect(guests(snapshot.unassigned)).toEqual([
    'Already past',
    'At pickup',
    'Same early',
    'Same late',
    'Window start',
    'Later',
  ])
  const alarm = Object.fromEntries(snapshot.unassigned.map(row => [row.guestName, row.unassignedAlarm]))
  expect(alarm).toEqual({
    'Already past': false,
    'At pickup': false,
    'Same early': true,
    'Same late': true,
    'Window start': true,
    'Later': false,
  })
  expect(snapshot.waitingOnAcceptance).toEqual([])
  expect(snapshot.inProgress).toEqual([])
})

it('keeps waiting on acceptance off the alarm and off the other lists', () => {
  const now = new Date('2026-06-15T08:00:00.000Z')
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-000000000010',
      guestName: 'Waiting past',
      pickupAt: '2026-06-14T08:00:00.000Z',
      state: 'assigned',
      mustAccept: true,
      driverId: '00000000-0000-4000-8000-0000000000aa',
      driverName: 'Marko',
      vehiclePlate: 'DU100AA',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000011',
      guestName: 'Waiting soon',
      pickupAt: '2026-06-15T10:00:00.000Z',
      state: 'assigned',
      mustAccept: true,
      driverId: '00000000-0000-4000-8000-0000000000aa',
      driverName: 'Marko',
      vehiclePlate: 'DU100AA',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000012',
      guestName: 'Accepted',
      pickupAt: '2026-06-15T07:00:00.000Z',
      state: 'accepted',
      mustAccept: true,
      driverId: '00000000-0000-4000-8000-0000000000aa',
      driverName: 'Marko',
      vehiclePlate: 'DU100AA',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000013',
      guestName: 'No acceptance',
      pickupAt: '2026-06-15T07:00:00.000Z',
      state: 'assigned',
      mustAccept: false,
      driverId: '00000000-0000-4000-8000-0000000000bb',
      driverName: 'Ana',
      vehiclePlate: 'DU100BB',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000014',
      guestName: 'Declined',
      pickupAt: '2026-06-15T09:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000015',
      guestName: 'Cancelled',
      pickupAt: '2026-06-15T09:00:00.000Z',
      state: 'cancelled',
      mustAccept: true,
      driverId: '00000000-0000-4000-8000-0000000000aa',
      driverName: 'Marko',
      vehiclePlate: 'DU100AA',
    }),
  ], now, zone)

  expect(guests(snapshot.waitingOnAcceptance)).toEqual(['Waiting past', 'Waiting soon'])
  expect(snapshot.waitingOnAcceptance.every(row => !('unassignedAlarm' in row))).toBe(true)
  expect(guests(snapshot.unassigned)).toEqual(['Declined'])
  expect(guests(snapshot.inProgress)).toEqual(['Accepted', 'No acceptance'])
  const listed = [
    ...snapshot.unassigned,
    ...snapshot.waitingOnAcceptance,
    ...snapshot.inProgress,
  ].map(row => row.rideId)
  expect(new Set(listed).size).toBe(listed.length)
})

it('derives in progress from a past pickup, including an earlier day, and leaves a future pickup off that list', () => {
  const now = new Date('2026-06-15T10:00:00.000Z')
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-000000000020',
      guestName: 'Yesterday',
      pickupAt: '2026-06-14T08:00:00.000Z',
      state: 'accepted',
      mustAccept: true,
      driverId: '00000000-0000-4000-8000-0000000000aa',
      driverName: 'Marko',
      vehiclePlate: 'DU100AA',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000021',
      guestName: 'Still ahead',
      pickupAt: '2026-06-15T15:00:00.000Z',
      state: 'accepted',
      mustAccept: true,
      driverId: '00000000-0000-4000-8000-0000000000aa',
      driverName: 'Marko',
      vehiclePlate: 'DU100AA',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000022',
      guestName: 'Unassigned past',
      pickupAt: '2026-06-14T08:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000023',
      guestName: 'Done yesterday',
      pickupAt: '2026-06-14T08:00:00.000Z',
      state: 'done',
      driverId: '00000000-0000-4000-8000-0000000000aa',
      driverName: 'Marko',
      vehiclePlate: 'DU100AA',
    }),
  ], now, zone)

  expect(guests(snapshot.inProgress)).toEqual(['Yesterday'])
  expect(guests(snapshot.unassigned)).toEqual(['Unassigned past'])
  expect(snapshot.waitingOnAcceptance).toEqual([])
})

it('marks an in-progress Ride 60 minutes after the pickup plus the transfer duration', () => {
  const now = new Date('2026-06-15T10:00:00.000Z')
  const driver = {
    driverId: '00000000-0000-4000-8000-0000000000aa',
    driverName: 'Marko',
    vehiclePlate: 'DU100AA',
  }
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-000000000050',
      guestName: 'Earlier day',
      pickupAt: '2026-06-14T08:00:00.000Z',
      state: 'accepted',
      mustAccept: true,
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000051',
      guestName: 'Hour',
      pickupAt: '2026-06-15T08:00:00.000Z',
      state: 'assigned',
      mustAccept: false,
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000052',
      guestName: 'Just under',
      pickupAt: '2026-06-15T08:00:00.001Z',
      state: 'accepted',
      mustAccept: true,
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000053',
      guestName: 'Waiting past',
      pickupAt: '2026-06-15T08:00:00.000Z',
      state: 'assigned',
      mustAccept: true,
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000054',
      guestName: 'Unassigned past',
      pickupAt: '2026-06-15T08:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000055',
      guestName: 'Done past',
      pickupAt: '2026-06-15T08:00:00.000Z',
      state: 'done',
      ...driver,
    }),
  ], now, zone)

  expect(guests(snapshot.inProgress)).toEqual(['Earlier day', 'Hour', 'Just under'])
  expect(Object.fromEntries(snapshot.inProgress.map(row => [row.guestName, row.unclosedMark]))).toEqual({
    'Earlier day': true,
    'Hour': true,
    'Just under': false,
  })
  expect(snapshot.inProgress.every(row => !('unassignedAlarm' in row))).toBe(true)
  expect(snapshot.waitingOnAcceptance.every(row => !('unclosedMark' in row))).toBe(true)
  expect(snapshot.unassigned.every(row => !('unclosedMark' in row))).toBe(true)
  expect(snapshot.counts.inProgress).toBe(2)
})

it('moves the unclosed mark with a stored landing and the transfer duration', () => {
  const now = new Date('2026-06-15T12:00:00.000Z')
  const driver = {
    driverId: '00000000-0000-4000-8000-0000000000aa',
    driverName: 'Marko',
    vehiclePlate: 'DU100AA',
  }
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-000000000060',
      guestName: 'Landed',
      pickupAt: '2026-06-15T08:00:00.000Z',
      landingAt: '2026-06-15T10:00:00.000Z',
      state: 'assigned',
      mustAccept: false,
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000061',
      guestName: 'Just short',
      pickupAt: '2026-06-15T08:00:00.000Z',
      landingAt: '2026-06-15T10:00:00.001Z',
      state: 'accepted',
      mustAccept: true,
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000062',
      guestName: 'No landing',
      pickupAt: '2026-06-15T10:30:00.000Z',
      landingAt: null,
      state: 'assigned',
      mustAccept: false,
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000063',
      guestName: 'Fresh pickup',
      pickupAt: '2026-06-15T11:00:00.000Z',
      landingAt: '2026-06-15T11:00:00.000Z',
      state: 'assigned',
      mustAccept: false,
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000064',
      guestName: 'Waiting landed',
      pickupAt: '2026-06-15T08:00:00.000Z',
      landingAt: '2026-06-15T07:00:00.000Z',
      state: 'assigned',
      mustAccept: true,
      ...driver,
    }),
  ], now, zone)

  expect(Object.fromEntries(snapshot.inProgress.map(row => [row.guestName, row.unclosedMark]))).toEqual({
    'Landed': true,
    'Just short': false,
    // Pickup plus 90 minutes. The mark is pickup plus 120.
    'No landing': false,
    'Fresh pickup': false,
  })
  expect(guests(snapshot.waitingOnAcceptance)).toEqual(['Waiting landed'])

  const longer = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-000000000060',
      guestName: 'Landed',
      pickupAt: '2026-06-15T08:00:00.000Z',
      landingAt: '2026-06-15T10:00:00.000Z',
      state: 'assigned',
      mustAccept: false,
      ...driver,
    }),
  ], now, zone, 5, 90)
  expect(longer.inProgress[0]?.unclosedMark).toBe(false)
})

it('counts the stored hour, so a 05:30 pickup stays off today when the hour is 06:00 and still appears on the unassigned list', () => {
  const now = instantFromWallClock('2026-01-15T12:00', zone)
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-000000000040',
      guestName: 'Before six',
      pickupAt: instantFromWallClock('2026-01-15T05:30', zone).toISOString(),
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000041',
      guestName: 'At six',
      pickupAt: instantFromWallClock('2026-01-15T06:00', zone).toISOString(),
      state: 'done',
      driverId: '00000000-0000-4000-8000-0000000000aa',
      driverName: 'Marko',
      vehiclePlate: 'DU100AA',
    }),
  ], now, zone, 6)

  expect(guests(snapshot.unassigned)).toEqual(['Before six'])
  expect(snapshot.counts.unassigned).toBe(0)
  expect(snapshot.counts.rides).toBe(1)
  expect(snapshot.counts.done).toBe(1)
})

it('counts the operational day only, so a list can be larger than its count, and the seven parts add up to the total', () => {
  // 04:30 on 15 January is still the operational day that started at 05:00 on the 14th.
  const now = instantFromWallClock('2026-01-15T04:30', zone)
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-000000000030',
      guestName: 'Late night',
      pickupAt: instantFromWallClock('2026-01-15T00:30', zone).toISOString(),
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000031',
      guestName: 'Next morning',
      pickupAt: instantFromWallClock('2026-01-15T05:00', zone).toISOString(),
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000032',
      guestName: 'Previous cutoff',
      pickupAt: instantFromWallClock('2026-01-14T04:59', zone).toISOString(),
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000033',
      guestName: 'Ahead today',
      pickupAt: instantFromWallClock('2026-01-15T04:45', zone).toISOString(),
      state: 'assigned',
      mustAccept: false,
      driverId: '00000000-0000-4000-8000-0000000000aa',
      driverName: 'Marko',
      vehiclePlate: 'DU100AA',
      price: '10.00',
      payment: 'card',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000034',
      guestName: 'Done today',
      pickupAt: instantFromWallClock('2026-01-14T12:00', zone).toISOString(),
      state: 'done',
      driverId: '00000000-0000-4000-8000-0000000000aa',
      driverName: 'Marko',
      vehiclePlate: 'DU100AA',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000035',
      guestName: 'No-show today',
      pickupAt: instantFromWallClock('2026-01-14T18:00', zone).toISOString(),
      state: 'no-show',
      driverId: '00000000-0000-4000-8000-0000000000aa',
      driverName: 'Marko',
      vehiclePlate: 'DU100AA',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000036',
      guestName: 'Cancelled today',
      pickupAt: instantFromWallClock('2026-01-14T20:00', zone).toISOString(),
      state: 'cancelled',
    }),
  ], now, zone)

  expect(guests(snapshot.unassigned)).toEqual(['Previous cutoff', 'Late night', 'Next morning'])
  expect(snapshot.counts).toEqual({
    rides: 5,
    unassigned: 1,
    waitingOnAcceptance: 0,
    assignedNotStarted: 1,
    inProgress: 0,
    handedOff: 0,
    done: 1,
    noShow: 1,
    cancelled: 1,
  })
  expect(snapshot.operationalDate).toBe('2026-01-14')
  expect(snapshot.operationalDayStartHour).toBe(5)
  expect(
    snapshot.counts.unassigned
    + snapshot.counts.waitingOnAcceptance
    + snapshot.counts.assignedNotStarted
    + snapshot.counts.inProgress
    + snapshot.counts.handedOff
    + snapshot.counts.done
    + snapshot.counts.noShow
    + snapshot.counts.cancelled,
  ).toBe(snapshot.counts.rides)
  expect(snapshot).not.toHaveProperty('week')
  expect(snapshot).not.toHaveProperty('month')
  expect(snapshot).not.toHaveProperty('total')
})

it('shows price and payment for cash, card, and invoice to agency, and the flight number as text', () => {
  const now = new Date('2026-06-15T08:00:00.000Z')
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-000000000040',
      guestName: 'Cash',
      pickupAt: '2026-06-15T09:00:00.000Z',
      state: 'unassigned',
      price: '42.50',
      payment: 'cash',
      flightNumber: 'OU 384',
      tabla: 'GOSPOĐA HORVAT',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000041',
      guestName: 'Card',
      pickupAt: '2026-06-15T10:00:00.000Z',
      state: 'unassigned',
      price: '18.00',
      payment: 'card',
      flightNumber: null,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000042',
      guestName: 'Agency',
      pickupAt: '2026-06-15T11:00:00.000Z',
      state: 'unassigned',
      price: '0.00',
      payment: 'invoice_to_agency',
      flightNumber: 'LH 123',
    }),
  ], now, zone)

  expect(snapshot.unassigned.map(row => ({
    guestName: row.guestName,
    price: row.price,
    payment: row.payment,
    flightNumber: row.flightNumber,
    tabla: row.tabla,
  }))).toEqual([
    { guestName: 'Cash', price: '42.50', payment: 'cash', flightNumber: 'OU 384', tabla: 'GOSPOĐA HORVAT' },
    { guestName: 'Card', price: '18.00', payment: 'card', flightNumber: null, tabla: '' },
    { guestName: 'Agency', price: '0.00', payment: 'invoice_to_agency', flightNumber: 'LH 123', tabla: '' },
  ])
  expect(snapshot.unassigned.every(row => !('flightUrl' in row))).toBe(true)
})

it('names the urgent marks already on the office home read', () => {
  const now = new Date('2026-06-15T08:00:00.000Z')
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-000000000051',
      guestName: 'Soon',
      pickupAt: '2026-06-15T09:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000052',
      guestName: 'Far',
      pickupAt: '2026-06-15T13:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000053',
      guestName: 'Forgotten',
      pickupAt: '2026-06-15T06:00:00.000Z',
      state: 'accepted',
      driverId: 'driver-1',
      driverName: 'Ana',
      vehiclePlate: 'DU1',
      landingAt: '2026-06-15T05:00:00.000Z',
    }),
  ], now, zone)

  expect(officeHomeUrgentKeys(snapshot)).toEqual([
    'unassigned-alarm:00000000-0000-4000-8000-000000000051',
    'unclosed-mark:00000000-0000-4000-8000-000000000053',
  ])
})

it('carries a decline alert and the Driver name on an unassigned Ride of any day, and drops both once the Ride is assigned', () => {
  // Noon in Zagreb. Today, tomorrow, and a later day are three operational days.
  const now = new Date('2026-06-15T10:00:00.000Z')
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-000000000061',
      guestName: 'Today',
      pickupAt: '2026-06-15T12:00:00.000Z',
      state: 'unassigned',
      declineAlerts: [
        { driverName: 'Marko Vozač' },
        { driverName: 'Ana Vozač' },
      ],
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000062',
      guestName: 'Tomorrow',
      pickupAt: '2026-06-16T08:00:00.000Z',
      state: 'unassigned',
      declineAlerts: [{ driverName: 'Ivo Vozač' }],
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000063',
      guestName: 'Later',
      pickupAt: '2026-06-20T08:00:00.000Z',
      state: 'unassigned',
      declineAlerts: [{ driverName: 'Petra Vozač' }],
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000064',
      guestName: 'No decline',
      pickupAt: '2026-06-15T11:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000065',
      guestName: 'Assigned again',
      pickupAt: '2026-06-15T08:00:00.000Z',
      state: 'accepted',
      mustAccept: true,
      driverId: '00000000-0000-4000-8000-0000000000aa',
      driverName: 'Nika',
      vehiclePlate: 'DU100AA',
      declineAlerts: [{ driverName: 'Stari Vozač' }],
    }),
  ], now, zone)

  expect(snapshot.unassigned.map(row => ({
    guestName: row.guestName,
    declineAlerts: row.declineAlerts,
  }))).toEqual([
    { guestName: 'No decline', declineAlerts: [] },
    {
      guestName: 'Today',
      declineAlerts: [{ driverName: 'Marko Vozač' }, { driverName: 'Ana Vozač' }],
    },
    { guestName: 'Tomorrow', declineAlerts: [{ driverName: 'Ivo Vozač' }] },
    { guestName: 'Later', declineAlerts: [{ driverName: 'Petra Vozač' }] },
  ])
  expect(snapshot.inProgress.map(row => row.guestName)).toEqual(['Assigned again'])
  expect(snapshot.inProgress.every(row => !('declineAlerts' in row))).toBe(true)
  expect(snapshot.waitingOnAcceptance.every(row => !('declineAlerts' in row))).toBe(true)
  expect(JSON.stringify(snapshot)).not.toContain('Stari Vozač')
})

it('returns empty lists and zero counts when nothing matches', () => {
  const snapshot = buildOfficeHome([], new Date('2026-06-15T08:00:00.000Z'), zone)
  expect(snapshot.unassigned).toEqual([])
  expect(snapshot.waitingOnAcceptance).toEqual([])
  expect(snapshot.inProgress).toEqual([])
  expect(snapshot.handedOff).toEqual([])
  expect(snapshot.counts).toEqual({
    rides: 0,
    unassigned: 0,
    waitingOnAcceptance: 0,
    assignedNotStarted: 0,
    inProgress: 0,
    handedOff: 0,
    done: 0,
    noShow: 0,
    cancelled: 0,
  })
  expect(snapshot.operationalDate).toBe('2026-06-15')
  expect(snapshot.operationalDayStartHour).toBe(5)
})

it('puts each listed Ride in one Home block, and past pickup and a decline in Pozornost', () => {
  const now = new Date('2026-06-15T10:00:00.000Z')
  const driver = {
    driverId: '00000000-0000-4000-8000-0000000000aa',
    driverName: 'Marko',
    vehiclePlate: 'DU100AA',
  }
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-000000000071',
      guestName: 'Past',
      pickupAt: '2026-06-15T08:00:00.000Z',
      state: 'unassigned',
      declineAlerts: [{ driverName: 'Ivo Vozač' }],
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000072',
      guestName: 'Soon',
      pickupAt: '2026-06-15T12:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000073',
      guestName: 'Declined',
      pickupAt: '2026-06-15T18:00:00.000Z',
      state: 'unassigned',
      declineAlerts: [{ driverName: 'Ana Vozač' }],
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000074',
      guestName: 'Plain',
      pickupAt: '2026-06-15T20:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000075',
      guestName: 'Tomorrow',
      pickupAt: '2026-06-16T08:00:00.000Z',
      state: 'unassigned',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000076',
      guestName: 'Waiting',
      pickupAt: '2026-06-15T13:00:00.000Z',
      state: 'assigned',
      mustAccept: true,
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000077',
      guestName: 'Landed',
      pickupAt: '2026-06-15T08:00:00.000Z',
      state: 'accepted',
      mustAccept: true,
      landingAt: '2026-06-15T07:00:00.000Z',
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000078',
      guestName: 'Fresh',
      pickupAt: '2026-06-15T09:40:00.000Z',
      state: 'accepted',
      mustAccept: true,
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-000000000079',
      guestName: 'Ahead',
      pickupAt: '2026-06-15T15:00:00.000Z',
      state: 'assigned',
      mustAccept: false,
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-00000000007a',
      guestName: 'Done',
      pickupAt: '2026-06-15T09:00:00.000Z',
      state: 'done',
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-00000000007b',
      guestName: 'Missed',
      pickupAt: '2026-06-15T09:10:00.000Z',
      state: 'no-show',
      ...driver,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-00000000007c',
      guestName: 'Called off',
      pickupAt: '2026-06-15T09:20:00.000Z',
      state: 'cancelled',
    }),
  ], now, zone, 5, 90)

  expect(snapshot.counts).toEqual({
    rides: 11,
    unassigned: 4,
    waitingOnAcceptance: 1,
    assignedNotStarted: 1,
    inProgress: 2,
    handedOff: 0,
    done: 1,
    noShow: 1,
    cancelled: 1,
  })
  expect(
    snapshot.counts.unassigned
    + snapshot.counts.waitingOnAcceptance
    + snapshot.counts.assignedNotStarted
    + snapshot.counts.inProgress
    + snapshot.counts.handedOff
    + snapshot.counts.done
    + snapshot.counts.noShow
    + snapshot.counts.cancelled,
  ).toBe(11)

  const blocks = officeHomeBlocks(snapshot)
  expect(blocks.attention.map(group => [group.kind, group.rides.map(row => row.guestName)])).toEqual([
    ['unassigned-past-pickup', ['Past']],
    ['unassigned-alarm', ['Soon']],
    ['decline-alert', ['Declined']],
    ['unclosed-mark', ['Landed']],
  ])
  expect(blocks.attention[0]?.rides[0]?.marks).toEqual([
    { kind: 'unassigned-past-pickup' },
    { kind: 'decline-alert', driverName: 'Ivo Vozač' },
  ])
  expect(blocks.attention[3]?.rides[0]?.marks.map(mark => mark.kind)).toEqual(['unclosed-mark'])
  expect(guests(blocks.unassigned)).toEqual(['Plain', 'Tomorrow'])
  expect(guests(blocks.waitingOnAcceptance)).toEqual(['Waiting'])
  expect(guests(blocks.inProgress)).toEqual(['Fresh'])
  expect(officeHomeUrgentRideCount(snapshot)).toBe(4)
  expect(snapshot.failedMails).toEqual([])
  const withFailedMail = {
    ...snapshot,
    failedMails: [{
      kind: 'work_order' as const,
      entryId: '12121212-1212-4121-8121-121212121212',
      driverName: 'Ana Vozač',
      pickupAt: '2026-06-15T08:00:00.000Z',
      start: 'Zračna luka',
      end: 'Hotel',
      status: 'assigned' as const,
    }, {
      kind: 'invitation' as const,
      entryId: '13131313-1313-4131-8131-131313131313',
      email: 'pozvana@example.test',
      role: 'driver' as const,
    }],
  }
  expect(officeHomeUrgentRideCount(withFailedMail)).toBe(4)
  expect(officeHomeUrgentKeys(withFailedMail)).toEqual(officeHomeUrgentKeys(snapshot))

  const placed = [
    ...blocks.attention.flatMap(group => group.rides),
    ...blocks.unassigned,
    ...blocks.waitingOnAcceptance,
    ...blocks.inProgress,
  ].map(row => row.rideId)
  const listed = [
    ...snapshot.unassigned,
    ...snapshot.waitingOnAcceptance,
    ...snapshot.inProgress,
  ].map(row => row.rideId)
  expect(placed.sort()).toEqual(listed.sort())
  expect(new Set(placed).size).toBe(placed.length)
  expect(officeHomeCountPath(snapshot.operationalDate, 'rides')).toBe('/transfers?day=2026-06-15')
  expect(officeHomeCountPath(snapshot.operationalDate, 'assignedNotStarted')).toBe('/transfers?day=2026-06-15&filter=assignedNotStarted')
  expect(officeHomeCountPath(snapshot.operationalDate, 'done')).toBe('/transfers?day=2026-06-15&filter=done')
  expect(officeHomeCountPath(snapshot.operationalDate, 'handedOff')).toBe('/transfers?day=2026-06-15&filter=handedOff')
})

it('counts a handed-off Ride on the day and shows it only once the unclosed mark is on', () => {
  const now = new Date('2026-06-15T10:00:00.000Z')
  // Default duration 60. The mark is the pickup plus 120 minutes.
  const atMark = '2026-06-15T08:00:00.000Z'
  const before = '2026-06-15T08:00:00.001Z'
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-0000000000a1',
      guestName: 'At the mark',
      pickupAt: atMark,
      state: 'handed_off',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-0000000000a2',
      guestName: 'Just before',
      pickupAt: before,
      state: 'handed_off',
    }),
  ], now, zone)
  expect(snapshot.counts.handedOff).toBe(2)
  expect(snapshot.counts.unassigned).toBe(0)
  expect(snapshot.counts.inProgress).toBe(0)
  expect(snapshot.unassigned).toEqual([])
  expect(snapshot.inProgress).toEqual([])
  expect(snapshot.handedOff.map(row => [row.guestName, row.unclosedMark])).toEqual([
    ['At the mark', true],
    ['Just before', false],
  ])
  const blocks = officeHomeBlocks(snapshot)
  expect(blocks.attention.map(group => [group.kind, group.rides.map(row => row.guestName)])).toEqual([
    ['unclosed-mark', ['At the mark']],
  ])
  expect(blocks.inProgress).toEqual([])
  expect(blocks.unassigned).toEqual([])
  expect(blocks.attention[0]?.rides[0]?.state).toBe('handed_off')
  expect(blocks.attention[0]?.rides[0]?.action).toBe('done')
  expect(officeHomeUrgentKeys(snapshot)).toEqual([
    'unclosed-mark:00000000-0000-4000-8000-0000000000a1',
  ])
  expect(
    snapshot.counts.unassigned
    + snapshot.counts.waitingOnAcceptance
    + snapshot.counts.assignedNotStarted
    + snapshot.counts.inProgress
    + snapshot.counts.handedOff
    + snapshot.counts.done
    + snapshot.counts.noShow
    + snapshot.counts.cancelled,
  ).toBe(snapshot.counts.rides)
  // Past pickups are not waiting. The unclosed mark stays the only row.
  expect(snapshot.awaitingPartnerConfirmation).toEqual([])
  expect(blocks.awaitingPartnerConfirmation).toEqual([])
})

it('lists handoffs waiting on Partner confirmation of any day, soonest first, without a mark or a count', () => {
  const now = new Date('2026-06-15T10:00:00.000Z')
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-0000000000c2',
      guestName: 'Later today',
      pickupAt: '2026-06-15T14:00:00.000Z',
      state: 'handed_off',
      partnerConfirmed: false,
      version: 3,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-0000000000c4',
      guestName: 'Tomorrow',
      pickupAt: '2026-06-16T08:00:00.000Z',
      state: 'handed_off',
      partnerConfirmed: false,
      version: 1,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-0000000000c1',
      guestName: 'At this instant',
      pickupAt: '2026-06-15T10:00:00.000Z',
      state: 'handed_off',
      partnerConfirmed: false,
      version: 2,
      changedAt: '2026-06-15T09:00:00.000Z',
      changedByName: 'Dino Dispečer',
    }),
    ride({
      rideId: '00000000-0000-4000-8000-0000000000c3',
      guestName: 'Same instant later id',
      pickupAt: '2026-06-15T10:00:00.000Z',
      state: 'handed_off',
      partnerConfirmed: false,
      version: 4,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-0000000000c5',
      guestName: 'Confirmed',
      pickupAt: '2026-06-15T11:00:00.000Z',
      state: 'handed_off',
      partnerConfirmed: true,
      version: 5,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-0000000000c6',
      guestName: 'Already past',
      pickupAt: '2026-06-15T09:59:59.999Z',
      state: 'handed_off',
      partnerConfirmed: false,
      version: 6,
    }),
    ride({
      rideId: '00000000-0000-4000-8000-0000000000c7',
      guestName: 'Waiting driver',
      pickupAt: '2026-06-15T15:00:00.000Z',
      state: 'assigned',
      mustAccept: true,
      driverId: '00000000-0000-4000-8000-000000000099',
      driverName: 'Ana Vozač',
      version: 0,
    }),
  ], now, zone)

  expect(guests(snapshot.awaitingPartnerConfirmation)).toEqual([
    'At this instant',
    'Same instant later id',
    'Later today',
    'Tomorrow',
  ])
  expect(snapshot.awaitingPartnerConfirmation[0]).toMatchObject({
    version: 2,
    changedAt: '2026-06-15T09:00:00.000Z',
    changedByName: 'Dino Dispečer',
    state: 'handed_off',
  })
  expect(snapshot.awaitingPartnerConfirmation.every(row => !('unclosedMark' in row) && !('unassignedAlarm' in row))).toBe(true)
  expect(snapshot.counts).toMatchObject({
    rides: 6,
    waitingOnAcceptance: 1,
    handedOff: 5,
    unassigned: 0,
    inProgress: 0,
  })
  expect(
    snapshot.counts.unassigned
    + snapshot.counts.waitingOnAcceptance
    + snapshot.counts.assignedNotStarted
    + snapshot.counts.inProgress
    + snapshot.counts.handedOff
    + snapshot.counts.done
    + snapshot.counts.noShow
    + snapshot.counts.cancelled,
  ).toBe(snapshot.counts.rides)

  const blocks = officeHomeBlocks(snapshot)
  expect(guests(blocks.awaitingPartnerConfirmation)).toEqual([
    'At this instant',
    'Same instant later id',
    'Later today',
    'Tomorrow',
  ])
  expect(blocks.awaitingPartnerConfirmation.every(row =>
    row.marks.length === 0 && row.action === 'recordPartnerConfirmation' && row.version === snapshot.awaitingPartnerConfirmation.find(item => item.rideId === row.rideId)?.version,
  )).toBe(true)
  const attention = blocks.attention.flatMap(group => group.rides.map(row => row.guestName))
  expect(attention).not.toContain('Tomorrow')
  expect(attention).not.toContain('Later today')
  expect(attention).not.toContain('At this instant')
  expect(officeHomeUrgentKeys(snapshot)).toEqual([])
  expect(officeHomeUrgentRideCount(snapshot)).toBe(0)
  expect(officeHomeAwaitingPartnerPath(snapshot.operationalDate)).toBe('/transfers?day=2026-06-15&filter=awaitingPartner')
})

it('keeps an unsent invoice and the payment reminder out of the urgent count', () => {
  const now = new Date('2026-06-15T08:00:00.000Z')
  const snapshot = buildOfficeHome([
    ride({
      rideId: '00000000-0000-4000-8000-0000000000b1',
      guestName: 'Past pickup',
      pickupAt: '2026-06-15T07:00:00.000Z',
      state: 'unassigned',
    }),
  ], now, zone)
  const withInvoice = officeHomeSchema.parse({
    ...snapshot,
    paymentReportingReminder: true,
    invoiceWarnings: [{
      rideId: '00000000-0000-4000-8000-0000000000b2',
      pickupAt: '2026-05-01T10:00:00.000Z',
      guestName: 'Unsent Iva',
      passengerCount: 2,
      clientName: 'Agencija Mora',
      start: 'Zračna luka Izmišljena',
      end: 'Hotel Excelsior',
      state: 'done',
      driverName: null,
      vehiclePlate: null,
      price: '80.00',
      payment: 'invoice_to_agency',
      flightNumber: null,
      landingAt: null,
      expectedArrival: null,
      tabla: '',
      kind: 'unsent',
    }],
  })
  expect(officeHomeUrgentRideCount(withInvoice)).toBe(officeHomeUrgentRideCount(snapshot))
  expect(officeHomeUrgentRideCount(withInvoice)).toBe(1)
})
