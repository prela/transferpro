<script setup lang="ts">
import type { DisplayLocale, LiveRefreshOutcome, TransferBoardFilter, TransferDayRide, TransferPrefill } from '../../shared'
import type { RideDetailCommand, RideDetailLayout } from '../ride-detail'
import { classifyRideAttention, clockLabel, decideTransferFilterMemory, duplicateTransferPrefill, extraVehicleGroupPassengers, extraVehiclePrefill, groupRouteLeftNotice, hiddenUrgentCount, isCalendarDate, operationalDateInTimeZone, parseTransferDayFilter, parseTransferDayRideState, recallTransferDraft, recordedSeatCount, rememberTransferFilterMemory, returnTransferPrefill, rideUrgentKeys, sevenDayUnassignedNote, TRANSFER_FILTER_ADDRESS_KEYS, transferAwaitingInvoice, transferDayAttributeMatches, transferDayFilterCounts, transferDayFilterMatches, transferDaySearchMatches, transferFilterMemoryKey, transferFilterMemoryQuery } from '../../shared'
import { useKeptWorkOrders, useWorkOrderPresenter } from '../composables/kept-work-orders'
import { useRideDetailChrome } from '../composables/ride-detail-chrome'
import { browserTransferFilterMemory } from '../composables/transfer-filter-memory'
import { groupRouteLeftKey, partnerConfirmationClearedKey } from '../composables/transfer-form'
import { rideDetailLayout } from '../ride-detail'
import { assignButtonId } from '../transfer-ride-buttons'
import { workOrderNotice } from '../work-order-notice'

const props = defineProps<{
  timeZone: string
  locale: DisplayLocale
  operationalDayStartHour: number
  tenantId: string
  userId: string
  /** Storniraj and Povuci are Admin only. A Dispatcher does not see them. */
  isAdmin: boolean
}>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const saved = ref(false)
const corrected = ref(false)
// Beside the correction result, when a Partner confirmation was cleared.
const partnerConfirmationCleared = ref<{ count: number, group: boolean } | null>(null)
const openRideId = ref<string | null>(queryText(route.query.ride) || null)
// The save notice asks the open detail to scroll to the group list.
const revealGroup = ref(false)
// A route change left on the main Transfer. The alert links to the group.
const groupRouteLeft = ref<{ count: number, rideId: string } | null>(null)
const adding = ref(false)
const command = ref<RideDetailCommand | null>(null)
const layout = ref<RideDetailLayout>('overlay')
const layoutReady = ref(false)
const { phoneDetailOpen } = useRideDetailChrome()
const { dismiss, kept } = useKeptWorkOrders()
const { takeHold } = useWorkOrderPresenter()
const nowMs = ref(Date.now())
const announcedCount = ref(0)
const filter = ref<TransferBoardFilter>(parseTransferDayFilter(route.query.filter))
const search = ref(queryText(route.query.search))
const clientId = ref<string | null>(queryText(route.query.client) || null)
const driverId = ref<string | null>(queryText(route.query.driver) || null)
const vehicleId = ref<string | null>(queryText(route.query.vehicle) || null)
const partnerId = ref<string | null>(queryText(route.query.partner) || null)
const rideState = ref(parseTransferDayRideState(route.query.rideState))
const needsAttention = ref(queryText(route.query.attention) === '1')

const {
  day,
  rides,
  awaitingPartnerRides,
  awaitingPartnerBriefs,
  declineAlerts,
  clientBriefs,
  partnerBriefs,
  clients,
  locations,
  drivers,
  vehicles,
  partners,
  vehicleClasses,
  unassignedPickups,
  loading,
  loadError,
  loadDay,
  loadAll,
} = useTransferDayLoad(
  () => props.timeZone,
  () => props.operationalDayStartHour,
  () => filter.value === 'awaitingPartner',
)

/**
 * Counts stay blank until this day's first successful read, including after
 * a day change. A later refresh keeps them. `dayBusy` is the list's aria-busy
 * for that same first read, not for every refresh.
 */
const countsReady = ref(false)
const dayBusy = ref(true)
let dayTicket = 0

watch(loading, (value) => {
  if (value || dayTicket !== 0)
    return
  dayBusy.value = false
  if (!loadError.value)
    countsReady.value = true
})

const queryDay = queryText(route.query.day)
if (isCalendarDate(queryDay))
  day.value = queryDay

function queryText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

const table = ref<{ focusList: () => void } | null>(null)
const listPane = ref<HTMLElement | null>(null)
const commands = ref<{
  openClear: (ride: TransferDayRide) => void
  openTakeBack: (ride: TransferDayRide) => void
  openPartnerConfirmation: (ride: TransferDayRide) => void
  openMarkDone: (ride: TransferDayRide) => void
  openMarkNoShow: (ride: TransferDayRide) => void
  openCancelRide: (ride: TransferDayRide) => void
} | null>(null)
const form = ref<{
  openAdd: () => void
  openCorrect: (ride: TransferDayRide) => void
  openPrefill: (
    fields: TransferPrefill,
    opening: 'duplicate' | 'return' | 'extra',
    link?: { mainTransferId: string, mainVersion: number, groupPassengers: string | null },
  ) => void
  formMode: 'add' | 'edit' | null
  formOpen: boolean
  formTitle: string
  pending: boolean
  mainTransferId: string | null
} | null>(null)

let catalogsReady = false

function focusList() {
  const region = listPane.value?.querySelector('[role="region"]')
  if (region instanceof HTMLElement) {
    region.focus()
    return
  }
  listPane.value?.focus()
}

function declinesFor(rideId: string): { driverName: string }[] {
  return declineAlerts.value
    .filter(alert => alert.rideId === rideId)
    .map(alert => ({ driverName: alert.driverName }))
}

const operationalDay = computed(() =>
  operationalDateInTimeZone(props.timeZone, new Date(nowMs.value), props.operationalDayStartHour),
)

const unassignedNote = computed(() => sevenDayUnassignedNote(
  unassignedPickups.value,
  operationalDay.value,
  props.timeZone,
  props.operationalDayStartHour,
  props.locale,
))

function rideNeedsAttention(ride: TransferDayRide): boolean {
  return classifyRideAttention(withSeatCount(ride), declinesFor(ride.rideId), nowMs.value).length > 0
}

function narrowRows(rows: TransferDayRide[]) {
  return rows.filter(ride =>
    transferDaySearchMatches(search.value, {
      guestName: ride.guestName,
      flightNumber: ride.flightNumber,
      clientReference: ride.clientReference,
      tabla: ride.tabla,
      clientId: ride.clientId,
      driverId: ride.driverId,
    }) && transferDayAttributeMatches({
      clientId: clientId.value ?? '',
      driverId: driverId.value ?? '',
      vehicleId: vehicleId.value ?? '',
      partnerId: partnerId.value ?? '',
      rideState: rideState.value,
      needsAttention: needsAttention.value,
    }, {
      clientId: ride.clientId,
      driverId: ride.driverId,
      vehicleId: ride.vehicleId,
      partnerId: ride.partnerId,
      state: ride.state,
      mustAccept: ride.mustAccept,
      needsAttention: rideNeedsAttention(ride),
    }),
  )
}

const narrowedRides = computed(() => narrowRows(rides.value))
const awaitingNarrowed = computed(() => narrowRows(awaitingPartnerRides.value))

function withSeatCount(ride: TransferDayRide): TransferDayRide & { seatCount: number | null } {
  return { ...ride, seatCount: recordedSeatCount(vehicles.value, ride.vehicleId) }
}

const counts = computed(() => {
  const shown = transferDayFilterCounts(
    narrowedRides.value.map(ride => ({
      rideId: ride.rideId,
      ride: withSeatCount(ride),
      declines: declinesFor(ride.rideId),
    })),
    nowMs.value,
  )
  // A filter may hide an urgent row. The urgent chip still counts it,
  // so the office does not lose the mark by narrowing the list.
  const urgent = transferDayFilterCounts(
    rides.value.map(ride => ({
      rideId: ride.rideId,
      ride: withSeatCount(ride),
      declines: declinesFor(ride.rideId),
    })),
    nowMs.value,
  ).urgent
  return { ...shown, urgent }
})

const toInvoiceCount = computed(() => narrowedRides.value.filter(ride => transferAwaitingInvoice(ride)).length)

function urgentIn(rows: TransferDayRide[]): number {
  return transferDayFilterCounts(
    rows.map(ride => ({
      rideId: ride.rideId,
      ride: withSeatCount(ride),
      declines: declinesFor(ride.rideId),
    })),
    nowMs.value,
  ).urgent
}

const headerFilters = computed(() => ({
  search: search.value,
  clientId: clientId.value,
  driverId: driverId.value,
  vehicleId: vehicleId.value,
  partnerId: partnerId.value,
  rideState: rideState.value,
  needsAttention: needsAttention.value,
  view: filter.value,
}))

/** Filters only. The view is on the state so the helper can ignore it. */
const hiddenUrgent = computed(() => {
  if (!countsReady.value)
    return 0
  return hiddenUrgentCount(urgentIn(rides.value), urgentIn(narrowedRides.value), headerFilters.value)
})

const listTotal = computed(() =>
  filter.value === 'awaitingPartner' ? awaitingPartnerRides.value.length : rides.value.length,
)

const visibleRides = computed(() => {
  // The server already cut this list at one instant. A second cutoff on the
  // browser clock would drop a Ride Home still shows (ADR-0062).
  if (filter.value === 'awaitingPartner')
    return awaitingNarrowed.value
  return narrowedRides.value.filter((ride) => {
    // Za fakturiranje is an extra chip. It is not one of the seven day filters.
    if (filter.value === 'toInvoice')
      return transferAwaitingInvoice(ride)
    return transferDayFilterMatches(filter.value, withSeatCount(ride), declinesFor(ride.rideId), nowMs.value)
  })
})

const filteredEmpty = computed(() =>
  !loading.value && !loadError.value && rides.value.length > 0 && visibleRides.value.length === 0,
)

const shownText = computed(() => {
  if (!countsReady.value || visibleRides.value.length === listTotal.value)
    return ''
  return t('transfers.shownOf', { shown: visibleRides.value.length, total: listTotal.value })
})

/** Spoken after the office changes a view or a filter. A refresh does not write it. */
const resultAnnouncement = ref('')

const announcement = computed(() =>
  announcedCount.value > 0 ? t('liveRefresh.newUrgent') : '',
)

function urgentKeys(): string[] {
  const keys: string[] = []
  for (const ride of rides.value) {
    const items = classifyRideAttention(withSeatCount(ride), declinesFor(ride.rideId), nowMs.value)
    keys.push(...rideUrgentKeys(ride.rideId, items))
  }
  return keys
}

async function reload(): Promise<LiveRefreshOutcome> {
  nowMs.value = Date.now()
  if (!catalogsReady) {
    const outcome = await loadAll()
    if (outcome === 'ok')
      catalogsReady = true
    return outcome
  }
  return loadDay()
}

const { automatic, refreshing, updatedAt, failed, refresh } = useLiveRefresh({
  reload,
  urgentKeys,
  async onAnnounce(count) {
    if (count === 0) {
      announcedCount.value = 0
      return
    }
    announcedCount.value = 0
    await nextTick()
    announcedCount.value = count
  },
})

const shownTime = computed(() =>
  updatedAt.value === null ? '' : clockLabel(updatedAt.value, props.timeZone, props.locale),
)

const updatedLabel = computed(() => {
  if (updatedAt.value === null)
    return ''
  return failed.value
    ? t('liveRefresh.failed', { time: shownTime.value })
    : t('liveRefresh.updatedAt', { time: shownTime.value })
})

const ownedQuery: readonly string[] = TRANSFER_FILTER_ADDRESS_KEYS

function buildQuery(): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(route.query)) {
    if (ownedQuery.includes(key))
      continue
    if (typeof value === 'string') {
      query[key] = value
    }
    else if (Array.isArray(value)) {
      const strings = value.filter((item): item is string => typeof item === 'string')
      if (strings.length > 0)
        query[key] = strings
    }
  }
  query.day = day.value
  if (filter.value !== 'all')
    query.filter = filter.value
  if (search.value.trim() !== '')
    query.search = search.value
  if (clientId.value)
    query.client = clientId.value
  if (driverId.value)
    query.driver = driverId.value
  if (vehicleId.value)
    query.vehicle = vehicleId.value
  if (partnerId.value)
    query.partner = partnerId.value
  if (rideState.value !== '')
    query.rideState = rideState.value
  if (needsAttention.value)
    query.attention = '1'
  if (openRideId.value)
    query.ride = openRideId.value
  return query
}

function queryValue(value: string | string[] | undefined): string {
  if (value === undefined)
    return ''
  return Array.isArray(value) ? value.join('\0') : value
}

function queryMatches(routeQuery: Record<string, string | string[]>): boolean {
  const current = buildQuery()
  const keys = new Set([...Object.keys(current), ...Object.keys(routeQuery)])
  for (const key of keys) {
    if (queryValue(current[key]) !== queryValue(routeQuery[key]))
      return false
  }
  return true
}

let syncing = false
let syncAgain = false

async function syncQuery() {
  if (syncing) {
    syncAgain = true
    return
  }
  syncing = true
  try {
    do {
      syncAgain = false
      const query = buildQuery()
      if (queryMatches(routeQueryRecord()))
        continue
      // Push, so Back returns the previous filters. Replace would drop them.
      await router.push({ query })
    } while (syncAgain)
  }
  finally {
    syncing = false
  }
}

function routeQueryRecord(): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(route.query)) {
    if (typeof value === 'string') {
      query[key] = value
    }
    else if (Array.isArray(value)) {
      const strings = value.filter((item): item is string => typeof item === 'string')
      if (strings.length > 0)
        query[key] = strings
    }
  }
  return query
}

function applyRouteQuery() {
  const nextFilter = parseTransferDayFilter(route.query.filter)
  const nextSearch = queryText(route.query.search)
  const nextClient = queryText(route.query.client) || null
  const nextDriver = queryText(route.query.driver) || null
  const nextVehicle = queryText(route.query.vehicle) || null
  const nextPartner = queryText(route.query.partner) || null
  const nextRideState = parseTransferDayRideState(route.query.rideState)
  const nextAttention = queryText(route.query.attention) === '1'
  const nextDay = queryText(route.query.day)
  if (filter.value !== nextFilter)
    filter.value = nextFilter
  if (search.value !== nextSearch)
    search.value = nextSearch
  if (clientId.value !== nextClient)
    clientId.value = nextClient
  if (driverId.value !== nextDriver)
    driverId.value = nextDriver
  if (vehicleId.value !== nextVehicle)
    vehicleId.value = nextVehicle
  if (partnerId.value !== nextPartner)
    partnerId.value = nextPartner
  if (rideState.value !== nextRideState)
    rideState.value = nextRideState
  if (needsAttention.value !== nextAttention)
    needsAttention.value = nextAttention
  if (isCalendarDate(nextDay) && day.value !== nextDay)
    day.value = nextDay
  const nextRide = queryText(route.query.ride) || null
  if (openRideId.value !== nextRide) {
    openRideId.value = nextRide
    if (!nextRide)
      command.value = null
  }
}

watch(day, () => {
  command.value = null
  const ticket = ++dayTicket
  countsReady.value = false
  dayBusy.value = true
  void syncQuery()
  void loadDay().then((outcome) => {
    if (ticket !== dayTicket)
      return
    dayBusy.value = false
    if (outcome === 'ok')
      countsReady.value = true
  })
})

watch([filter, search, clientId, driverId, vehicleId, partnerId, rideState, needsAttention, openRideId], () => {
  void syncQuery()
})

// The open Ride is not part of the memory. A panel must not come back on its own.
let memoryReady = false

watch([filter, search, clientId, driverId, vehicleId, partnerId, rideState, needsAttention], () => {
  if (!memoryReady)
    return
  rememberCurrentFilters()
})

watch([filter, search, clientId, driverId, vehicleId, partnerId, rideState, needsAttention], () => {
  if (!countsReady.value)
    return
  const text = shownText.value
  resultAnnouncement.value = ''
  void nextTick(() => {
    resultAnnouncement.value = text
  })
})

watch(filter, (next, previous) => {
  if (next === 'awaitingPartner' && previous !== 'awaitingPartner')
    void loadDay()
})

watch([rides, awaitingPartnerRides, filter], () => {
  if (loading.value || !openRideId.value)
    return
  const source = filter.value === 'awaitingPartner' ? awaitingPartnerRides.value : rides.value
  if (!source.some(ride => ride.rideId === openRideId.value)) {
    openRideId.value = null
    command.value = null
  }
})

/**
 * True after this screen sets the open Ride. A query push from the previous
 * close can arrive late and must not clear the Ride the user just opened.
 * Back clears the flag, so that navigation still applies.
 */
let rideOwnedLocally = false

/**
 * Back and forward apply the address they land on. A push this screen started
 * does not, once the open Ride has moved on.
 */
let routeFromHistory = false

function onHistoryBack() {
  routeFromHistory = true
  rideOwnedLocally = false
  applyRouteQuery()
}

onBeforeRouteUpdate((to) => {
  if (routeFromHistory) {
    routeFromHistory = false
    return
  }
  const nextRide = queryText(to.query.ride) || null
  // The middleware awaits GET /api/session before a push writes the address.
  // Close has to drop that push, or it puts `?ride=` back and a reload opens
  // the panel over the row actions (issue #348). A bare menu address is not
  // that push: the list is already open, and the menu has to get through.
  if (rideOwnedLocally && nextRide !== openRideId.value && queryCarriesAddress(to.query))
    return false
})

watch(() => route.query, () => {
  // Transferi in the menu is bare `/transfers`. The page does not remount,
  // so the empty address would clear the filters and leave the shown day.
  // Put the memory back on the operational day instead.
  if (memoryReady && !queryCarriesAddress(route.query)) {
    restoreBareArrival()
    return
  }
  // A push we just sent is not Back. Applying it would put a stale search
  // back into the field while the next filter change is still queued.
  if (syncing)
    return
  const nextRide = queryText(route.query.ride) || null
  if (rideOwnedLocally && nextRide !== openRideId.value) {
    void syncQuery()
    return
  }
  applyRouteQuery()
})

function goToday() {
  day.value = operationalDateInTimeZone(props.timeZone, new Date(), props.operationalDayStartHour)
}

function clearAttributeFilters() {
  search.value = ''
  clientId.value = null
  driverId.value = null
  vehicleId.value = null
  partnerId.value = null
  rideState.value = ''
  needsAttention.value = false
}

function clearFilters() {
  filter.value = 'all'
  clearAttributeFilters()
}

const openRide = computed(() => {
  const source = filter.value === 'awaitingPartner' ? awaitingPartnerRides.value : rides.value
  return source.find(ride => ride.rideId === openRideId.value) ?? null
})
const commandRides = computed(() =>
  filter.value === 'awaitingPartner' ? awaitingPartnerRides.value : rides.value,
)
const shownPartnerBriefs = computed(() =>
  filter.value === 'awaitingPartner' ? awaitingPartnerBriefs.value : partnerBriefs.value,
)

const pageNotices = computed(() => {
  if (openRide.value)
    return []
  return kept.value
})

function closeForm() {
  if (form.value?.formMode === 'edit')
    form.value.formOpen = false
}

function startAdd() {
  openRideId.value = null
  command.value = null
  adding.value = true
  void nextTick(() => {
    form.value?.openAdd()
  })
}

/**
 * Duplicate and return only prefill a new Transfer. The form mounts first
 * (and may restore a draft); the prefill then replaces those fields.
 * Saving is what creates the Transfer.
 */
function startPrefill(ride: TransferDayRide, kind: 'duplicate' | 'return') {
  const fields = kind === 'duplicate'
    ? duplicateTransferPrefill(ride, props.timeZone, props.locale)
    : returnTransferPrefill(ride, props.locale)
  openRideId.value = null
  command.value = null
  adding.value = true
  void nextTick(() => {
    form.value?.openPrefill(fields, kind)
  })
}

/**
 * The main Transfer this extra vehicle would copy, after the day reloads.
 * Same-day mains are the row. A main on another day is the join on the
 * extra vehicle that is still on this day.
 */
function lookupExtraMain() {
  const id = form.value?.mainTransferId
  if (!id)
    return null
  const own = rides.value.find(ride => ride.transferId === id && ride.mainTransferId === null)
  if (own) {
    return {
      version: own.version,
      groupPassengerCountStored: own.groupPassengerCountStored,
      changedByName: own.changedByName,
      changedAt: own.changedAt,
    }
  }
  for (const ride of rides.value) {
    const main = ride.linkedMain
    if (main?.transferId === id) {
      return {
        version: main.version,
        groupPassengerCountStored: main.groupPassengerCountStored,
        changedByName: main.changedByName,
        changedAt: main.changedAt,
      }
    }
  }
  return null
}

/**
 * An extra vehicle starts from the main Transfer. From an extra vehicle
 * the main may be on another day, so the row carries that booking.
 */
function startExtra(ride: TransferDayRide) {
  const main = ride.mainTransferId === null ? ride : ride.linkedMain
  if (!main)
    return
  const stored = ride.mainTransferId === null ? ride.groupPassengerCountStored : main.groupPassengerCountStored
  const version = ride.mainTransferId === null ? ride.version : main.version
  const passengers = ride.mainTransferId === null ? ride.passengerCount : main.passengerCount
  const mainTransferId = ride.mainTransferId === null ? ride.transferId : main.transferId
  openRideId.value = null
  command.value = null
  adding.value = true
  void nextTick(() => {
    form.value?.openPrefill(extraVehiclePrefill(main, props.timeZone), 'extra', {
      mainTransferId,
      mainVersion: version,
      groupPassengers: extraVehicleGroupPassengers(stored, passengers),
    })
  })
}

function printDay() {
  window.print()
}

function onRecorded(rideId: string) {
  adding.value = false
  command.value = null
  openRideId.value = rideId
}

const { nonce: newTransferNonce } = useNewTransferRequest()
watch(newTransferNonce, (value) => {
  if (value === 0)
    return
  startAdd()
}, { immediate: true })

onMounted(() => {
  // After mount, so a reload and Back still follow the address already painted.
  // Replace, so Back returns to the screen the office came from, not a bare list.
  recallRememberedFilters()
  if (adding.value)
    return
  if (recallTransferDraft(localStorage, props.userId, props.tenantId, new Date()))
    adding.value = true
})

/**
 * A bare `/transfers` (the menu, or Novi transfer from another screen) puts
 * the stored view and filters back on the current operational day, with no
 * panel. A link that already carries a day, a view, a filter, or a Ride
 * replaces that memory. An unreadable value is dropped.
 */
function queryCarriesAddress(query: object): boolean {
  const record = query as Record<string, unknown>
  return TRANSFER_FILTER_ADDRESS_KEYS.some((key) => {
    const value = record[key]
    return value !== undefined && value !== null
  })
}

/**
 * The menu (and Novi transfer) opened this list again without remounting it.
 * Replace onto the operational day and the stored view, and let that address
 * through the ride guard that would otherwise keep the open panel.
 */
function restoreBareArrival() {
  rideOwnedLocally = false
  const today = operationalDay.value
  const store = browserTransferFilterMemory()
  if (!store) {
    void router.replace({ query: { day: today } })
    return
  }
  try {
    const key = transferFilterMemoryKey(props.tenantId, props.userId)
    const decision = decideTransferFilterMemory({}, store.getItem(key))
    if (decision.action !== 'restore') {
      if (decision.action === 'ignore' && decision.dropStored)
        store.removeItem(key)
      void router.replace({ query: { day: today } })
      return
    }
    void router.replace({
      query: {
        day: today,
        ...transferFilterMemoryQuery(decision.memory),
      },
    })
  }
  catch {
    void router.replace({ query: { day: today } })
  }
}

function recallRememberedFilters() {
  const store = browserTransferFilterMemory()
  if (!store) {
    memoryReady = true
    return
  }
  try {
    const key = transferFilterMemoryKey(props.tenantId, props.userId)
    const decision = decideTransferFilterMemory(route.query, store.getItem(key))
    if (decision.action === 'ignore') {
      if (decision.dropStored)
        store.removeItem(key)
      memoryReady = true
      return
    }
    if (decision.action === 'replace') {
      rememberTransferFilterMemory(store, props.tenantId, props.userId, decision.memory)
      memoryReady = true
      return
    }
    const query = {
      day: day.value,
      ...transferFilterMemoryQuery(decision.memory),
    }
    // The mount navigation is still finishing. Replace on the next turn.
    void nextTick(() => {
      try {
        void router.replace({ query }).finally(() => {
          memoryReady = true
        })
      }
      catch {
        memoryReady = true
      }
    })
  }
  catch {
    memoryReady = true
  }
}

function rememberCurrentFilters() {
  const store = browserTransferFilterMemory()
  if (!store)
    return
  try {
    rememberTransferFilterMemory(store, props.tenantId, props.userId, {
      filter: filter.value,
      search: search.value,
      clientId: clientId.value,
      driverId: driverId.value,
      vehicleId: vehicleId.value,
      partnerId: partnerId.value,
      rideState: rideState.value,
      needsAttention: needsAttention.value,
    })
  }
  catch {
    // A full or blocked sessionStorage must not stop the list.
  }
}

/** Where the phone list was scrolled before the full-screen detail covered it. */
let phoneListScroll: { element: HTMLElement | null, top: number } = { element: null, top: 0 }

function scrollParent(start: HTMLElement | null): HTMLElement | null {
  let node = start?.parentElement ?? null
  while (node) {
    const overflow = getComputedStyle(node).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight + 1)
      return node
    node = node.parentElement
  }
  return null
}

function rememberPhoneScroll() {
  if (layout.value !== 'phone')
    return
  const element = scrollParent(listPane.value)
  phoneListScroll = {
    element,
    top: element ? element.scrollTop : window.scrollY,
  }
}

function restorePhoneScroll() {
  if (layout.value !== 'phone')
    return
  const { element, top } = phoneListScroll
  // The detail locks scroll while it is open. Restore after it releases.
  void nextTick(() => {
    requestAnimationFrame(() => {
      if (element)
        element.scrollTop = top
      else
        window.scrollTo(0, top)
    })
  })
}

function closeDetail() {
  closeForm()
  command.value = null
  revealGroup.value = false
  openRideId.value = null
}

/**
 * The correction notice opens this Ride at its group list. Setting the id
 * here, rather than pushing `?ride=`, keeps the navigation the screen owns
 * (issue #348). A new tab still uses the address on the link.
 */
function openTransferGroup(rideId: string) {
  command.value = null
  revealGroup.value = true
  openRideId.value = rideId
}

function noteGroupRouteLeft(count: number, rideId: string) {
  groupRouteLeft.value = { count, rideId }
}

function notePartnerConfirmationCleared(notice: { count: number, group: boolean } | null) {
  partnerConfirmationCleared.value = notice
}

const partnerConfirmationNotice = computed(() => {
  const notice = partnerConfirmationCleared.value
  if (notice === null)
    return ''
  if (notice.group)
    return t('transfers.partnerConfirmationClearedGroup', { n: notice.count }, notice.count)
  return t('transfers.partnerConfirmationCleared')
})

const groupRouteLeftTitle = computed(() => {
  const notice = groupRouteLeft.value
  if (notice === null)
    return ''
  // Vehicle phrase: the locale plural rule. Pronoun: exactly one vehicle.
  return groupRouteLeftNotice(
    (key, named, choice) => choice === undefined
      ? t(key, named ?? {})
      : t(key, named ?? {}, choice),
    notice.count,
  )
})

provide(groupRouteLeftKey, noteGroupRouteLeft)
provide(partnerConfirmationClearedKey, notePartnerConfirmationCleared)

function groupListHref(rideId: string): string {
  const params = new URLSearchParams({
    day: day.value,
    ride: rideId,
  })
  return `/transfers?${params.toString()}#transfer-group`
}

function dismissGroupRouteLeft() {
  groupRouteLeft.value = null
}

function openGroupFromNotice(event: MouseEvent) {
  const notice = groupRouteLeft.value
  if (notice === null)
    return
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return
  event.preventDefault()
  const rideId = notice.rideId
  dismissGroupRouteLeft()
  openTransferGroup(rideId)
}

function backFromDetail() {
  closeForm()
  command.value = null
  void router.back()
}

let openTimer = 0

function showRide(ride: TransferDayRide, next: RideDetailCommand | null) {
  rememberPhoneScroll()
  revealGroup.value = false
  closeForm()
  window.clearTimeout(openTimer)
  // The row menu closes on the next tick and returns focus. A detail opened
  // in that same turn is an outside press and dismisses itself.
  openTimer = window.setTimeout(() => {
    command.value = next
    openRideId.value = ride.rideId
  }, 0)
}

function focusDetail() {
  void nextTick(() => {
    document.getElementById('ride-detail')?.focus()
  })
}

function onCommand(next: RideDetailCommand | null) {
  const ride = openRide.value
  if (next === 'correct' && ride) {
    showRide(ride, 'correct')
    return
  }
  // Cancel of assign or accept-by-phone returns to the facts. The detail stays.
  if (next === null && (command.value === 'accept' || command.value === 'assign' || command.value === 'handOff' || command.value === 'changePartner')) {
    command.value = null
    focusDetail()
    return
  }
  if (command.value === 'correct' && next !== 'correct')
    closeForm()
  command.value = next
}

function onDetailOpen(open: boolean) {
  if (open)
    return
  if (adding.value) {
    adding.value = false
    return
  }
  if (openRideId.value === null)
    return
  if (layout.value === 'phone')
    backFromDetail()
  else
    closeDetail()
}

async function onCommandSaved() {
  const ride = openRide.value
  const wasAssign = command.value === 'assign'
  // No email and send failed keep the detail, with the warning inside it.
  const stay = takeHold()
  command.value = null
  await loadDay()
  if (stay) {
    focusDetail()
    return
  }
  const assignedId = ride?.rideId
  closeDetail()
  if (!wasAssign || !assignedId)
    return
  await nextTick()
  const start = rides.value.findIndex(item => item.rideId === assignedId)
  const from = start === -1 ? 0 : start + 1
  const wrapped = [...rides.value.slice(from), ...rides.value.slice(0, from)]
  const nextId = wrapped.find(item => item.state === 'unassigned')?.rideId
  if (nextId)
    document.getElementById(assignButtonId(nextId))?.focus()
  else
    focusList()
}

watch(corrected, (value) => {
  if (!value) {
    partnerConfirmationCleared.value = null
    return
  }
  command.value = null
  if (takeHold()) {
    focusDetail()
    return
  }
  closeDetail()
})

watch([layout, openRideId], () => {
  phoneDetailOpen.value = layout.value === 'phone' && openRideId.value !== null
})

watch(openRideId, (id, previous) => {
  rideOwnedLocally = true
  if (!id && previous)
    restorePhoneScroll()
  // Opening pushes a new history entry. Writing the Ride onto the current
  // entry would make Back return to a list address that still has ?ride=.
  if (id)
    return
  const url = new URL(window.location.href)
  url.searchParams.delete('ride')
  const next = `${url.pathname}${url.search}${url.hash}`
  if (`${window.location.pathname}${window.location.search}${window.location.hash}` === next)
    return
  // A later push writes history.state.current before its own address.
  // Leaving the closed Ride there puts `?ride=` back under the list.
  const state = history.state
  const carried = state && typeof state === 'object' ? { ...state, current: next } : state
  history.replaceState(carried, '', next)
})

onMounted(() => {
  const phoneQuery = window.matchMedia('(max-width: 1023px)')
  const besideQuery = window.matchMedia('(min-width: 1440px)')
  const apply = () => {
    layout.value = rideDetailLayout(window.innerWidth)
  }
  apply()
  layoutReady.value = true
  window.addEventListener('popstate', onHistoryBack)
  phoneQuery.addEventListener('change', apply)
  besideQuery.addEventListener('change', apply)
  onScopeDispose(() => {
    window.removeEventListener('popstate', onHistoryBack)
    phoneQuery.removeEventListener('change', apply)
    besideQuery.removeEventListener('change', apply)
  })
})

onUnmounted(() => {
  window.clearTimeout(openTimer)
  phoneDetailOpen.value = false
})
</script>

<template>
  <section>
    <TransferDayToolbar
      v-model:day="day"
      v-model:filter="filter"
      v-model:search="search"
      v-model:client-id="clientId"
      v-model:driver-id="driverId"
      v-model:vehicle-id="vehicleId"
      v-model:partner-id="partnerId"
      v-model:ride-state="rideState"
      v-model:needs-attention="needsAttention"
      v-model:automatic="automatic"
      :counts="counts"
      :to-invoice-count="toInvoiceCount"
      :counts-ready="countsReady"
      :hidden-urgent="hiddenUrgent"
      :shown-count="visibleRides.length"
      :clients="clients"
      :drivers="drivers"
      :vehicles="vehicles.map(vehicle => ({ id: vehicle.id, name: vehicle.registrationPlate }))"
      :partners="partners.map(partner => ({ id: partner.id, name: partner.name }))"
      :note="unassignedNote"
      :tenant-id="tenantId"
      :user-id="userId"
      :time-zone="timeZone"
      :refreshing="refreshing"
      :updated-label="updatedLabel"
      @today="goToday"
      @focus-list="focusList"
      @refresh="refresh"
      @print="printDay"
      @clear-attributes="clearAttributeFilters"
    />
    <p
      class="sr-only"
      aria-live="polite"
      aria-atomic="true"
    >
      {{ announcement }}
    </p>
    <UAlert
      v-if="clients.length === 0 && !loading"
      color="neutral"
      variant="subtle"
      class="mb-4"
      :description="t('transfers.noClients')"
    />
    <UAlert
      v-if="saved"
      color="success"
      variant="subtle"
      role="status"
      class="mb-4"
      :description="t('transfers.recorded')"
    />
    <UAlert
      v-if="corrected"
      color="success"
      variant="subtle"
      role="status"
      class="mb-4"
      :description="t('transfers.corrected')"
      :ui="{ description: '!text-default !opacity-100' }"
    />
    <UAlert
      v-if="partnerConfirmationCleared"
      color="warning"
      variant="subtle"
      role="status"
      class="mb-4"
      :description="partnerConfirmationNotice"
      :ui="{ description: '!text-default !opacity-100' }"
    />
    <!-- A toast would dismiss the link. The office has to open the group. -->
    <UAlert
      v-if="groupRouteLeft"
      color="warning"
      variant="subtle"
      role="status"
      class="mb-4"
      :title="groupRouteLeftTitle"
      :close="true"
      :ui="{ title: '!text-default !opacity-100', description: '!text-default !opacity-100' }"
      @update:open="(open: boolean) => { if (!open) dismissGroupRouteLeft() }"
    >
      <template #description>
        <UButton
          :to="groupListHref(groupRouteLeft.rideId)"
          variant="link"
          color="neutral"
          class="px-0"
          :label="t('transfers.openGroup')"
          @click="openGroupFromNotice"
        />
      </template>
    </UAlert>

    <UAlert
      v-if="loadError"
      color="error"
      variant="subtle"
      role="alert"
      class="mb-4"
      :description="t('transfers.loadFailed')"
    />
    <UAlert
      v-for="notice in pageNotices"
      :key="notice.id"
      role="alert"
      :color="workOrderNotice(notice.outcome).color"
      variant="subtle"
      class="mb-3"
      :title="notice.actionTitle"
      :close="true"
      :description="t(workOrderNotice(notice.outcome).key, { name: notice.driverName })"
      :ui="{ title: '!text-default !opacity-100', description: '!text-default !opacity-100' }"
      @update:open="(open: boolean) => { if (!open) dismiss(notice.id) }"
    />
    <div class="flex items-start gap-4">
      <div
        id="transfer-day-list"
        ref="listPane"
        tabindex="-1"
        class="min-w-0 flex-1 scroll-mt-11 outline-none lg:scroll-mt-0"
        :aria-busy="dayBusy"
      >
        <OccupationStrip
          :day="day"
          :rides="rides"
          :locations="locations"
          :drivers="drivers"
          :vehicles="vehicles"
          :time-zone="timeZone"
          :locale="locale"
          :operational-day-start-hour="operationalDayStartHour"
          :now-ms="nowMs"
          :tenant-id="tenantId"
          :user-id="userId"
          @open="showRide($event, null)"
        />
        <TransferRideTable
          ref="table"
          :rides="visibleRides"
          :loading="loading"
          :load-error="loadError"
          :locations="locations"
          :drivers="drivers"
          :vehicles="vehicles"
          :partners="partners"
          :clients="clients"
          :declines-for="declinesFor"
          :time-zone="timeZone"
          :locale="locale"
          :day="day"
          :now-ms="nowMs"
          :filtered-empty="filteredEmpty"
          :shown-text="shownText"
          :result-announcement="resultAnnouncement"
          @clear-filters="clearFilters"
          @open="showRide($event, null)"
          @assign="showRide($event, 'assign')"
          @landing="showRide($event, 'landing')"
          @accept-by-phone="showRide($event, 'accept')"
          @cancel-ride="ride => commands?.openCancelRide(ride)"
          @mark-done="ride => commands?.openMarkDone(ride)"
          @mark-no-show="ride => commands?.openMarkNoShow(ride)"
          @change-vehicle="showRide($event, 'vehicle')"
          @reassign="showRide($event, 'reassign')"
          @clear="ride => commands?.openClear(ride)"
          @hand-off="showRide($event, 'handOff')"
          @change-partner="showRide($event, 'changePartner')"
          @take-back="ride => commands?.openTakeBack(ride)"
          @correct="showRide($event, 'correct')"
          @duplicate="startPrefill($event, 'duplicate')"
          @return-journey="startPrefill($event, 'return')"
          @extra-vehicle="startExtra($event)"
          @add="startAdd()"
        />
      </div>
      <UDashboardPanel
        v-if="layoutReady && layout === 'beside' && (openRide || adding)"
        :ui="{ root: '!min-h-0 !h-auto !w-[420px] !max-w-[420px] !flex-none shrink-0 border-s border-default' }"
      >
        <template #body>
          <div>
            <TransferForm
              v-if="adding"
              ref="form"
              v-model:day="day"
              v-model:saved="saved"
              v-model:corrected="corrected"
              v-model:locations="locations"
              v-model:clients="clients"
              :client-briefs="clientBriefs"
              :vehicle-classes="vehicleClasses"
              persist-draft
              in-panel
              :phone="false"
              :time-zone="timeZone"
              :locale="locale"
              :operational-day-start-hour="operationalDayStartHour"
              :tenant-id="tenantId"
              :user-id="userId"
              :drivers="drivers"
              :load-day="async () => { await loadDay() }"
              :lookup-main="lookupExtraMain"
              @recorded="onRecorded"
              @close="adding = false"
            />
            <TransferRideDetail
              v-else-if="openRide"
              v-model:day="day"
              v-model:saved="saved"
              v-model:corrected="corrected"
              v-model:locations="locations"
              v-model:clients="clients"
              :client-briefs="clientBriefs"
              :partner-briefs="shownPartnerBriefs"
              :vehicle-classes="vehicleClasses"
              :ride="openRide"
              :command="command"
              :drivers="drivers"
              :vehicles="vehicles"
              :partners="partners"
              :declines="declinesFor(openRide.rideId)"
              :time-zone="timeZone"
              :locale="locale"
              :now-ms="nowMs"
              :day-rides="rides"
              :list-drivers="false"
              :pin-actions="false"
              :is-admin="isAdmin"
              :operational-day-start-hour="operationalDayStartHour"
              :tenant-id="tenantId"
              :user-id="userId"
              :load-day="() => loadDay()"
              :reveal-group="revealGroup"
              @command="onCommand"
              @close="closeDetail"
              @back="backFromDetail"
              @group-revealed="revealGroup = false"
              @done="commands?.openMarkDone(openRide)"
              @no-show="commands?.openMarkNoShow(openRide)"
              @cancel-ride="commands?.openCancelRide(openRide)"
              @clear="commands?.openClear(openRide)"
              @take-back="commands?.openTakeBack(openRide)"
              @record-partner-confirmation="commands?.openPartnerConfirmation(openRide)"
              @duplicate="openRide && startPrefill(openRide, 'duplicate')"
              @return-journey="openRide && startPrefill(openRide, 'return')"
              @extra-vehicle="openRide && startExtra(openRide)"
              @saved="onCommandSaved"
            />
          </div>
        </template>
      </UDashboardPanel>
    </div>

    <USlideover
      v-if="layoutReady && layout !== 'beside' && (openRide || adding)"
      :open="true"
      :title="adding ? (form?.formTitle || t('transfers.add')) : (command === 'correct' ? t('transfers.correctTitle') : openRide?.guestName)"
      :dismissible="adding && !form?.pending"
      :overlay="false"
      :modal="layout === 'phone'"
      :ui="layout === 'phone'
        ? { content: 'tp-safe-edges pointer-events-auto z-[60] w-screen max-w-none', body: 'flex flex-col', footer: 'p-3', close: 'tp-safe-close' }
        : { content: 'pointer-events-auto z-[60] w-[420px] max-w-[420px]' }"
      @update:open="onDetailOpen"
    >
      <template #body>
        <TransferForm
          v-if="adding"
          ref="form"
          v-model:day="day"
          v-model:saved="saved"
          v-model:corrected="corrected"
          v-model:locations="locations"
          v-model:clients="clients"
          :client-briefs="clientBriefs"
          :vehicle-classes="vehicleClasses"
          persist-draft
          in-panel
          :phone="layout === 'phone'"
          :time-zone="timeZone"
          :locale="locale"
          :operational-day-start-hour="operationalDayStartHour"
          :tenant-id="tenantId"
          :user-id="userId"
          :drivers="drivers"
          :load-day="async () => { await loadDay() }"
          :lookup-main="lookupExtraMain"
          @recorded="onRecorded"
          @close="adding = false"
        />
        <TransferRideDetail
          v-else-if="openRide"
          v-model:day="day"
          v-model:saved="saved"
          v-model:corrected="corrected"
          v-model:locations="locations"
          v-model:clients="clients"
          :client-briefs="clientBriefs"
          :partner-briefs="shownPartnerBriefs"
          :vehicle-classes="vehicleClasses"
          :ride="openRide"
          :command="command"
          :drivers="drivers"
          :vehicles="vehicles"
          :partners="partners"
          :declines="declinesFor(openRide.rideId)"
          :time-zone="timeZone"
          :locale="locale"
          :now-ms="nowMs"
          :day-rides="rides"
          :list-drivers="layout === 'phone'"
          :pin-actions="layout === 'phone'"
          :is-admin="isAdmin"
          :operational-day-start-hour="operationalDayStartHour"
          :tenant-id="tenantId"
          :user-id="userId"
          :load-day="() => loadDay()"
          :reveal-group="revealGroup"
          @command="onCommand"
          @close="closeDetail"
          @back="backFromDetail"
          @group-revealed="revealGroup = false"
          @done="commands?.openMarkDone(openRide)"
          @no-show="commands?.openMarkNoShow(openRide)"
          @clear="commands?.openClear(openRide)"
          @take-back="commands?.openTakeBack(openRide)"
          @record-partner-confirmation="commands?.openPartnerConfirmation(openRide)"
          @cancel-ride="commands?.openCancelRide(openRide)"
          @duplicate="openRide && startPrefill(openRide, 'duplicate')"
          @return-journey="openRide && startPrefill(openRide, 'return')"
          @extra-vehicle="openRide && startExtra(openRide)"
          @saved="onCommandSaved"
        />
      </template>
    </USlideover>

    <!-- The whole loaded day, not the filtered rows. Paper is the fallback when the system is down. -->
    <TransferDayPrint
      :day="day"
      :rides="rides"
      :locations="locations"
      :vehicles="vehicles"
      :time-zone="timeZone"
      :locale="locale"
    />

    <TransferRideCommands
      ref="commands"
      :drivers="drivers"
      :rides="commandRides"
      :time-zone="timeZone"
      :locale="locale"
      :load-day="() => loadDay()"
      @saved="closeDetail"
    />
  </section>
</template>
