import type { DisplayLocale } from './display-locale'
import type { PaymentMethod } from './transfer'
import { wallClockInTimeZone } from './date'

/**
 * Fields a new Transfer form can show. There is no Transfer id and no Ride
 * id: duplicate and return only prefill the form (ADR-0038). The server
 * creates a new Transfer, with its own external reference, when it is saved.
 */
export interface TransferPrefill {
  readonly clientId: string
  readonly pickupWall: string
  readonly startLocationId: string
  readonly endLocationId: string
  readonly passengers: string
  readonly guest: string
  readonly price: string
  readonly payment: PaymentMethod
  readonly flight: string
  readonly airportMark: boolean
  readonly tabla: string
  readonly clientReference: string
  readonly luggage: string
  readonly childSeats: string
  readonly note: string
  /** Empty when the office has not chosen a class. */
  readonly vehicleClassId: string
}

/** The booking columns the form copies. Assignment and landing stay off it. */
export interface TransferPrefillSource {
  readonly clientId: string
  readonly pickupAt: string
  readonly startLocationId: string
  readonly endLocationId: string
  readonly passengerCount: number
  readonly guestName: string
  readonly price: string
  readonly payment: PaymentMethod
  readonly flightNumber: string | null
  readonly airportMark: boolean
  readonly tabla: string
  readonly clientReference: string | null
  readonly luggageCount: number
  readonly childSeatCount: number
  readonly note: string | null
  readonly vehicleClassId: string | null
}

function priceForLocale(amount: string, locale: DisplayLocale): string {
  return locale === 'hr' ? amount.replace('.', ',') : amount
}

function booking(source: TransferPrefillSource, locale: DisplayLocale): Omit<TransferPrefill, 'pickupWall' | 'startLocationId' | 'endLocationId' | 'flight' | 'tabla'> {
  return {
    clientId: source.clientId,
    passengers: String(source.passengerCount),
    guest: source.guestName,
    price: priceForLocale(source.price, locale),
    payment: source.payment,
    airportMark: source.airportMark,
    clientReference: source.clientReference ?? '',
    luggage: String(source.luggageCount),
    childSeats: String(source.childSeatCount),
    note: source.note ?? '',
    vehicleClassId: source.vehicleClassId ?? '',
  }
}

/**
 * A second Transfer with the same booking. The pickup is the wall clock in
 * the Tenant zone so the form shows the same time the row showed.
 */
export function duplicateTransferPrefill(source: TransferPrefillSource, timeZone: string, locale: DisplayLocale): TransferPrefill {
  return {
    ...booking(source, locale),
    pickupWall: wallClockInTimeZone(timeZone, new Date(source.pickupAt)),
    startLocationId: source.startLocationId,
    endLocationId: source.endLocationId,
    flight: source.flightNumber ?? '',
    tabla: source.tabla,
  }
}

/**
 * The booking an extra vehicle copies from its main Transfer (ADR-0054).
 * Counts and the note are this vehicle's own, so they are not here. The
 * Price is fixed at 0 and is not a copy of the main Transfer's price.
 * The class is the one the Client ordered, and the office may change it.
 */
export interface ExtraVehicleSource {
  readonly clientId: string
  readonly pickupAt: string
  readonly startLocationId: string
  readonly endLocationId: string
  readonly guestName: string
  readonly payment: PaymentMethod
  readonly flightNumber: string | null
  readonly airportMark: boolean
  readonly tabla: string
  readonly clientReference: string | null
  readonly vehicleClassId: string | null
}

/**
 * A linked extra vehicle. The pickup is the wall clock in the Tenant zone.
 * Passenger, luggage, and child-seat counts and the note start empty. The
 * Price is 0 in either locale: the form does not show it.
 */
export function extraVehiclePrefill(source: ExtraVehicleSource, timeZone: string): TransferPrefill {
  return {
    clientId: source.clientId,
    pickupWall: wallClockInTimeZone(timeZone, new Date(source.pickupAt)),
    startLocationId: source.startLocationId,
    endLocationId: source.endLocationId,
    passengers: '',
    guest: source.guestName,
    price: '0',
    payment: source.payment,
    flight: source.flightNumber ?? '',
    airportMark: source.airportMark,
    tabla: source.tabla,
    clientReference: source.clientReference ?? '',
    luggage: '',
    childSeats: '',
    note: '',
    vehicleClassId: source.vehicleClassId ?? '',
  }
}

/**
 * The group count the form asks, starting from the main Transfer's own
 * passenger count. Null once that count is already stored: a later extra
 * vehicle does not ask again and does not send one (ADR-0054).
 */
export function extraVehicleGroupPassengers(stored: boolean, passengerCount: number): string | null {
  return stored ? null : String(passengerCount)
}

/**
 * A return journey. From and to swap. Client, Client reference, guest,
 * passengers, luggage, child seats, and payment stay. Time, flight number,
 * and tabla are empty. Price, note, the airport mark, and the vehicle
 * class are not in that keep list, so they start blank and the office
 * fills the new Transfer.
 */
export function returnTransferPrefill(source: TransferPrefillSource, locale: DisplayLocale): TransferPrefill {
  return {
    ...booking(source, locale),
    pickupWall: '',
    startLocationId: source.endLocationId,
    endLocationId: source.startLocationId,
    price: '',
    flight: '',
    airportMark: false,
    tabla: '',
    note: '',
    vehicleClassId: '',
  }
}
