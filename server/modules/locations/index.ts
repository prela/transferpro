/**
 * Locations module. Callers import this file, not the infrastructure files.
 * A Location is a place a Ride starts or ends. The record can be archived.
 * Transfers will point at a Location later; this module does not import them.
 * The fake place refs and the test query log stay on the maps infrastructure file.
 */
export { archiveLocation, createLocation, listLocations, LocationArchivedError, LocationIataTakenError, LocationNotFoundError, suggestAddresses, updateLocation } from './infrastructure/location-access'
export { loadLocation, loadLocationForDriver, loadLocationForWorkOrder, loadLocations } from './infrastructure/locations'
export type { DriverLocationLine, WorkOrderLocation } from './infrastructure/locations'
export { MAPS_EMBED_FRAME_ORIGIN, mapsForApp, setTestMapsEmbedOff, TEST_SUGGESTIONS_UNAVAILABLE_COOKIE } from './infrastructure/maps'
export { startPlaceRefreshWorker } from './infrastructure/place-refresh-worker'
