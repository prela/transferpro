/**
 * The export's shape (issue #629). The owner reviewed the sheet names,
 * the headers, and the cell kinds. No row of the export is written here.
 *
 * An empty cell is a stop only for a column ADR-0066 actually reads.
 * Those columns are `required`. Every other column accepts an empty
 * cell, including a column that is filled on every real row (`always`).
 *
 * The location columns this import reads are the ride date (the most
 * recent booking breaks a merge tie), the origin, and the destination
 * (the spellings of the airport). The accommodation and the address are
 * read too, and an empty one is part of that rule, so they are not
 * required. On the business-partner sheet the import reads the name and
 * the partner key. The active flag is not used, and "has a booking"
 * comes from the booking sheet, not from the count column.
 *
 * A column marked multiline may also hold one line. A column marked
 * only text may not hold a line break: that is a different kind.
 */

const text = ['text'] as const
const number = ['number'] as const
const date = ['date'] as const
const multiline = ['text', 'multiline'] as const
const none = [] as const

export interface ExportColumn {
  readonly header: string
  readonly property: string
  readonly kinds: readonly ('text' | 'number' | 'date' | 'multiline')[]
  readonly always: boolean
  readonly required: boolean
}

export const legacySheetNames = ['Klijenti', 'Rezervacije 2026', 'Poslovni partneri'] as const

export type LegacySheetName = (typeof legacySheetNames)[number]

/** People who booked. A guest is not a record, so nothing here is required. */
export const bookerColumns = [
  { header: 'Klijent', property: 'name', kinds: text, always: true, required: false },
  { header: 'E-mail', property: 'email', kinds: text, always: false, required: false },
  { header: 'Telefon', property: 'phone', kinds: text, always: false, required: false },
  { header: 'Rezervacije 2026.', property: 'bookingsInExport', kinds: number, always: true, required: false },
  { header: 'Rezervacije u sustavu', property: 'bookingsInSystem', kinds: number, always: true, required: false },
  { header: 'Ostala imena u rezervacijama', property: 'otherNames', kinds: text, always: false, required: false },
  { header: 'Ključ klijenta', property: 'customerKey', kinds: text, always: true, required: false },
] as const satisfies readonly ExportColumn[]

export const bookingColumns = [
  { header: 'Datum vožnje', property: 'rideDate', kinds: date, always: true, required: true },
  { header: 'Vrijeme', property: 'rideTime', kinds: text, always: false, required: false },
  { header: 'Broj rezervacije', property: 'bookingNumber', kinds: text, always: false, required: false },
  { header: 'Gost', property: 'guest', kinds: text, always: true, required: false },
  { header: 'Klijent', property: 'customerName', kinds: text, always: true, required: false },
  { header: 'Polazište', property: 'origin', kinds: text, always: true, required: true },
  { header: 'Odredište', property: 'destination', kinds: text, always: true, required: true },
  { header: 'Putnici', property: 'passengers', kinds: number, always: true, required: false },
  { header: 'Status', property: 'status', kinds: text, always: true, required: false },
  { header: 'Cijena (EUR)', property: 'priceEur', kinds: number, always: true, required: false },
  { header: 'Agencija', property: 'agency', kinds: text, always: false, required: false },
  { header: 'Tvrtka', property: 'issuer', kinds: text, always: true, required: false },
  { header: 'E-mail gosta', property: 'guestEmail', kinds: text, always: false, required: false },
  { header: 'Telefon gosta', property: 'guestPhone', kinds: text, always: false, required: false },
  { header: 'Broj leta', property: 'flightNumber', kinds: text, always: false, required: false },
  { header: 'Adresa', property: 'address', kinds: text, always: false, required: false },
  { header: 'Smještaj', property: 'accommodation', kinds: text, always: false, required: false },
  { header: 'Mjesto ukrcaja', property: 'pickupPlace', kinds: text, always: false, required: false },
  { header: 'Mjesto iskrcaja', property: 'dropoffPlace', kinds: text, always: false, required: false },
  { header: 'Stajališta', property: 'stops', kinds: multiline, always: false, required: false },
  { header: 'Kontakt smještaja', property: 'accommodationContact', kinds: text, always: false, required: false },
  { header: 'Telefon smještaja', property: 'accommodationPhone', kinds: text, always: false, required: false },
  { header: 'Kontakti iz rezervacije', property: 'bookingContacts', kinds: multiline, always: false, required: false },
  { header: 'Vozač', property: 'driver', kinds: text, always: false, required: false },
  { header: 'Vozilo', property: 'vehicle', kinds: text, always: false, required: false },
  { header: 'Traženo vozilo', property: 'requestedVehicle', kinds: text, always: false, required: false },
  { header: 'Trajanje (min)', property: 'durationMinutes', kinds: number, always: true, required: false },
  { header: 'Prtljaga', property: 'luggage', kinds: number, always: false, required: false },
  { header: 'Dodatne usluge', property: 'extraServices', kinds: text, always: false, required: false },
  { header: 'Naručitelj za račun', property: 'billingCustomer', kinds: text, always: false, required: false },
  { header: 'Adresa za račun', property: 'billingAddress', kinds: text, always: false, required: false },
  { header: 'OIB / VAT za račun', property: 'billingTaxId', kinds: text, always: false, required: false },
  { header: 'Tko plaća', property: 'whoPays', kinds: text, always: false, required: false },
  { header: 'Naplaćeno (EUR)', property: 'collectedEur', kinds: number, always: false, required: false },
  { header: 'Predujam (EUR)', property: 'advanceEur', kinds: number, always: false, required: false },
  { header: 'Trošak vanjskog prijevoza (EUR)', property: 'subcontractorCostEur', kinds: number, always: false, required: false },
  { header: 'Broj agencije', property: 'agencyReference', kinds: text, always: false, required: false },
  { header: 'Napomena', property: 'note', kinds: text, always: false, required: false },
  { header: 'Napomena iz izvora', property: 'sourceNote', kinds: multiline, always: false, required: false },
  { header: 'Potrebna provjera', property: 'needsCheck', kinds: none, always: false, required: false },
  { header: 'Izvor rezervacije', property: 'bookingSource', kinds: text, always: true, required: false },
  { header: 'Izvorni broj', property: 'sourceNumber', kinds: text, always: false, required: false },
  { header: 'ID partnera', property: 'partnerId', kinds: text, always: false, required: false },
  { header: 'Ključ klijenta', property: 'customerKey', kinds: text, always: true, required: false },
  { header: 'ID rezervacije', property: 'bookingId', kinds: text, always: true, required: false },
  { header: 'Status u sustavu', property: 'systemStatus', kinds: text, always: true, required: false },
] as const satisfies readonly ExportColumn[]

export const businessPartnerColumns = [
  { header: 'Naziv partnera', property: 'name', kinds: text, always: true, required: true },
  { header: 'OIB / VAT', property: 'taxId', kinds: text, always: false, required: false },
  { header: 'E-mail za račune', property: 'billingEmail', kinds: text, always: false, required: false },
  { header: 'Operativni e-mailovi', property: 'operationalEmails', kinds: text, always: false, required: false },
  { header: 'Telefon', property: 'phone', kinds: text, always: false, required: false },
  { header: 'Adresa', property: 'address', kinds: text, always: false, required: false },
  { header: 'Poštanski broj', property: 'postcode', kinds: text, always: false, required: false },
  { header: 'Mjesto', property: 'town', kinds: text, always: false, required: false },
  { header: 'Država', property: 'country', kinds: text, always: false, required: false },
  { header: 'Vrsta klijenta iz izvora', property: 'sourceCustomerType', kinds: text, always: false, required: false },
  { header: 'Rok plaćanja (dani)', property: 'paymentTermDays', kinds: number, always: false, required: false },
  { header: 'Aktivan', property: 'active', kinds: text, always: true, required: false },
  { header: 'Rezervacije 2026.', property: 'bookingsInExport', kinds: number, always: true, required: false },
  { header: 'ID partnera', property: 'partnerId', kinds: text, always: true, required: true },
] as const satisfies readonly ExportColumn[]

type ColumnHeader
  = | (typeof bookerColumns)[number]['header']
    | (typeof bookingColumns)[number]['header']
    | (typeof businessPartnerColumns)[number]['header']

/**
 * Headers a shape fault may name. The same header in two sheets is one
 * entry: the line also carries the sheet name. An unexpected header from
 * the file is not in this list, so it cannot be stored on a line.
 */
export const exportShapeFields = [
  'Klijent',
  'E-mail',
  'Telefon',
  'Rezervacije 2026.',
  'Rezervacije u sustavu',
  'Ostala imena u rezervacijama',
  'Ključ klijenta',
  'Datum vožnje',
  'Vrijeme',
  'Broj rezervacije',
  'Gost',
  'Polazište',
  'Odredište',
  'Putnici',
  'Status',
  'Cijena (EUR)',
  'Agencija',
  'Tvrtka',
  'E-mail gosta',
  'Telefon gosta',
  'Broj leta',
  'Adresa',
  'Smještaj',
  'Mjesto ukrcaja',
  'Mjesto iskrcaja',
  'Stajališta',
  'Kontakt smještaja',
  'Telefon smještaja',
  'Kontakti iz rezervacije',
  'Vozač',
  'Vozilo',
  'Traženo vozilo',
  'Trajanje (min)',
  'Prtljaga',
  'Dodatne usluge',
  'Naručitelj za račun',
  'Adresa za račun',
  'OIB / VAT za račun',
  'Tko plaća',
  'Naplaćeno (EUR)',
  'Predujam (EUR)',
  'Trošak vanjskog prijevoza (EUR)',
  'Broj agencije',
  'Napomena',
  'Napomena iz izvora',
  'Potrebna provjera',
  'Izvor rezervacije',
  'Izvorni broj',
  'ID partnera',
  'ID rezervacije',
  'Status u sustavu',
  'Naziv partnera',
  'OIB / VAT',
  'E-mail za račune',
  'Operativni e-mailovi',
  'Poštanski broj',
  'Mjesto',
  'Država',
  'Vrsta klijenta iz izvora',
  'Rok plaćanja (dani)',
  'Aktivan',
] as const

export type ExportShapeField = (typeof exportShapeFields)[number]

type ListedHeader = (typeof exportShapeFields)[number]
type MissingHeader = Exclude<ColumnHeader, ListedHeader>
type ExtraHeader = Exclude<ListedHeader, ColumnHeader>

/** Compile-time lock: the report's header list is exactly the columns. */
export const exportHeadersMatchColumns: MissingHeader extends never
  ? ExtraHeader extends never ? true : never
  : never = true
