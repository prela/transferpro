/**
 * Drivers module. Callers import this file, not the infrastructure files.
 * A Driver is a person the office can assign. The record can exist with no
 * account. This module does not import Rides (ADR-0018). A departing
 * member's link is cleared here, including an archived Driver. The
 * caller releases that Driver's Rides while the row is locked.
 */
export { archiveDriver, createDriver, DriverArchivedError, DriverNotFoundError, listDrivers, loadDriverLinkedToMember, loadDrivers, unarchiveDriver, updateDriver } from './infrastructure/driver-access'
export { driverAssignState, driverIsInTenant, driverPresence, loadActiveDriverIds, loadDriverDocumentExpiry, loadDriverIdForPhone, loadDriverLicencesForPhone, unlinkDepartingDriver } from './infrastructure/drivers'
export type { DriverAssignState, DriverDocumentExpiry, DriverPresence } from './infrastructure/drivers'
