/**
 * Transfers module. Callers import this file, not the infrastructure files.
 * A Transfer is the booking. Creating one creates exactly one unassigned Ride.
 * Assignment gives that Ride a Driver and a Vehicle together.
 * The Driver accepts that Ride when the copied flag is on.
 * The office records that same acceptance after confirming by phone.
 * The Driver or the office marks the Ride done: from `assigned` when the
 * copied flag is off, and only from `accepted` when the flag is on.
 * A No-show uses that same pair. The Driver may mark it only after the
 * Tenant's wait, read at the attempt. The office may mark it earlier.
 * No fee is stored. No mail is sent.
 * The Driver declines from `assigned` only. The Ride returns to unassigned
 * and a decline alert names that Driver. No mail.
 * The office may cancel from `unassigned`, `assigned`, `accepted`, or
 * `handed_off`. Cancelling a main Transfer also cancels every unfinished
 * extra vehicle in that same transaction, each with its own audit entry
 * and its own Driver's cancelled work order. An extra vehicle that
 * cannot be written fails the command. A handed-off Ride has no
 * Driver and sends nothing. An extra vehicle cancelled on its own leaves
 * the main Transfer. No member's version changes. A Ride with no Driver
 * sends nothing.
 * The office or the assigned Driver can record or clear a landing time
 * while the Ride is unfinished. The Ride state stays. No mail.
 * The office can correct the Transfer while the Ride is unfinished.
 * A correction that moves the occupied window of an assigned or accepted
 * Ride is refused until the office confirms a true overlap.
 * A change of pickup, start, end, or flight number returns an accepted
 * Ride to assigned and keeps the Driver, the Vehicle, and the copied flag.
 * A real change mails the current Driver one work order with status
 * changed, after the booking is saved. A price change mails only while
 * payment is cash. A vehicle class change does not mail a work order
 * and does not return an accepted Ride (ADR-0071). A Ride with no
 * Driver sends nothing.
 * The office can change only the Vehicle, clear the Ride, or reassign it.
 * Each of those mails a work order after the Ride is saved.
 * Removing a member whose role is driver, or changing that role to admin
 * or dispatcher, first releases that Driver's future assigned and accepted
 * Rides in one app transaction (ADR-0068). The member change then runs in
 * the existing auth transaction. Removal records no work order. A role
 * change records no longer yours for each released Ride.
 * The office can hand a Ride to a Partner from `unassigned`, `assigned`,
 * or `accepted`. That clears a Driver and mails them no longer yours.
 * A Partner is not mailed. The office can change that Partner, take the
 * Ride back to `unassigned`, or close it as done, No-show, or cancelled.
 * Handoff and a Partner change take the Tenant capacity lock. A fully
 * booked window is 409 `fully_booked` and confirming does not pass it.
 * An unavailable Partner is 409 `ride_unavailable` unless the office
 * confirms. Take-back and closing take no lock and are not judged
 * (ADR-0048, ADR-0034).
 * Clients, Locations, Drivers, Vehicles, and the roster are reached through
 * their index files, by id. Those modules do not import this one (ADR-0018).
 * Whether a Driver or a Vehicle is taken is the capacity module's decision
 * (ADR-0034). Transfers implements its occupation port, takes its Tenant
 * lock, and re-exports its `RideOverlapError`, `RideUnavailableError`, and
 * `FullyBookedError` for the routes, because only transfers imports capacity. For the same
 * reason the unavailability window routes and the window retention job
 * reach capacity through this file: transfers passes in its occupation
 * adapter and the audit append.
 * Search reads Transfers on every day by guest, Client reference, or flight
 * number. Today and later come first, earliest pickup first. Past
 * operational days follow, newest first. It is office-only. The query
 * text is not logged and not audited.
 * The group read lists every member of one group, including a pickup on
 * another day. Each member keeps that Transfer's own pickup. Admin and
 * dispatcher may read it. A driver is 403. Another Tenant is 404. It
 * writes no audit.
 * CSV export reads every Ride whose pickup falls on the chosen calendar
 * days. It is office-only. The log names the member, the range, and the
 * row count. It does not name a person or a place, and it writes no audit.
 * The day read also returns each Client's live contact persons and Client
 * note, for the Ride detail and the Transfer form. The Driver's read does
 * not. Transfers loads them through the Clients index (ADR-0049).
 * Ride history lists one Client's Rides, or the Rides handed to one
 * Partner, newest pickup first, 50 per page, with counts over the whole
 * history. It is office-only. The pickup wall is the Tenant time zone.
 * A closed Ride keeps the Partner only on the close audit, in the driver
 * slot. `clients` and `partners` do not import this module (ADR-0036, ADR-0049).
 * The day read also returns the Partner's phone and email for a handed-off
 * Ride, through the Partners index. The Driver's read does not.
 */
export { FullyBookedError, RideOverlapError, RideUnavailableError, startUnavailabilityRetention, UnavailabilityArchivedError, UnavailabilityNotFoundError } from '../capacity'
export { BillingDetailsMissingError, ClientNotInvoiceableError, InvoiceOfficeOnlyError, InvoicingNotReadyError, TransferNotInvoiceableError } from './application/issue-invoice'
export { acceptRide, acceptRideByPhone, AcceptRideInputError, RideDriverChangedError, RideNotAcceptableError } from './infrastructure/accept'
export { RideDriverArchivedError, RideNotFoundError, RideNotUnassignedError, RideVehicleArchivedError } from './infrastructure/assign'
export { assignRide, rosterVehicleForRide } from './infrastructure/assign-access'
export { cancelRide, CancelRideInputError, RideNotCancellableError } from './infrastructure/cancel'
export { correctTransfer, ExtraVehicleCountError, ExtraVehiclePriceError, TransferInvoicedError, TransferNotCorrectableError, TransferNotFoundError, TransferNotMainError, VehicleClassArchivedError, VehicleClassNotFoundError } from './infrastructure/correct'
export { declineRide, DeclineRideInputError, RideNotDeclinableError } from './infrastructure/decline'
export { markRideDone, MarkRideDoneInputError, RideNotFinishableError } from './infrastructure/done'
export { listUpcomingRides } from './infrastructure/driver-ride-access'
export { FailedMailInputError, FailedMailNotFoundError, resendFailedMail } from './infrastructure/failed-mail'
export { askFlightLandings, LandingTimeClosedError, LandingTimeInFutureError, recordLandingTime, refreshFlightLandings } from './infrastructure/flight-landing'
export { startFlightLandingWorker } from './infrastructure/flight-landing-worker'
export { changeRidePartner, handOffRide, RideNotHandedOffError, RideNotHandoffableError, RidePartnerArchivedError, RidePartnerUnchangedError, takeBackRide } from './infrastructure/handoff'
export { closeDriverHoldingRides, driverHasHoldingRide } from './infrastructure/holding-ride'
export { stornoTransferInvoice, withdrawTransferInvoice } from './infrastructure/invoice-actions'
export { issueTransferInvoice, retryTransferInvoice } from './infrastructure/issue-access'
export { RecordLandingInputError, recordRideLanding, RideLandingClosedError, RideLandingInFutureError } from './infrastructure/landing'
export { closeMailOutboxQueue, mailOutboxQueue, mailOutboxStore, startMailOutboxWorker } from './infrastructure/mail-outbox-worker'
export { markNoShow, MarkNoShowInputError, NoShowTooEarlyError, RideNotNoShowError } from './infrastructure/no-show'
export { readOfficeHome } from './infrastructure/office-home-access'
export { recordPartnerConfirmation, RideNotAwaitingPartnerConfirmationError } from './infrastructure/partner-confirmation'
export { lockDepartingRides, releaseDepartingDriver } from './infrastructure/release-departing-driver'
export { changeVehicle, clearRide, reassignRide, RideNotOpenError, RideSameDriverError, RideVehicleUnchangedError } from './infrastructure/ride-change'
export { exportRides } from './infrastructure/ride-export'
export { listClientRideHistory, listPartnerRideHistory } from './infrastructure/ride-history'
export { createTransfer, listTransferDay } from './infrastructure/transfer-access'
export { readTransferGroup } from './infrastructure/transfer-group'
export { searchTransfers } from './infrastructure/transfer-search'
export { StaleSaveError } from './infrastructure/transfer-version'
export { addUnavailability, changeUnavailability, listDriverUnavailability, listPartnerUnavailability, listUnavailabilityWeek, listVehicleUnavailability, removeUnavailability } from './infrastructure/unavailability-access'
export { outboxAttemptStore } from './infrastructure/work-order-attempt'
