<script setup lang="ts">
import type { AuditEntry, DisplayLocale, TenantRole } from '../../shared'
import { auditEntryListSchema, formatInstant, formatOperationalDayStart } from '../../shared'

defineProps<{
  timeZone: string
  locale: DisplayLocale
}>()

const { t } = useI18n()
const { generation } = useAuditRefresh()

const entries = ref<AuditEntry[]>([])
const loading = ref(false)
const loadError = ref(false)
// A slower reload must not replace the rows from a newer one.
let loadTicket = 0

const phoneColumn = { class: { td: 'max-lg:hidden', th: 'max-lg:hidden' } }
const columns = computed(() => [
  { accessorKey: 'occurredAt' as const, header: t('audit.when') },
  { id: 'actor', header: t('audit.who'), meta: phoneColumn },
  { accessorKey: 'action' as const, header: t('audit.action'), meta: phoneColumn },
  { id: 'detail', header: t('audit.detail'), meta: phoneColumn },
])

async function loadEntries() {
  const ticket = ++loadTicket
  loading.value = true
  loadError.value = false
  try {
    const next = auditEntryListSchema.parse(await $fetch('/api/audit-entries')).entries
    if (ticket !== loadTicket)
      return
    entries.value = next
  }
  catch {
    if (ticket !== loadTicket)
      return
    loadError.value = true
  }
  finally {
    if (ticket === loadTicket)
      loading.value = false
  }
}

function roleLabel(role: TenantRole): string {
  return t(`invite.roles.${role}`)
}

/**
 * A platform entry stores a user id or the owner role, neither of which is a
 * member of the firm. The action sentence already says the platform did it.
 */
function isPlatformAuditAction(action: AuditEntry['action']): boolean {
  return action === 'tenant.renamed' || action === 'tenant.suspended' || action === 'tenant.reactivated'
}

function actorLabel(entry: AuditEntry): string {
  if (isPlatformAuditAction(entry.action))
    return ''
  return entry.actorName ?? t('audit.formerMember')
}

function subjectLabel(entry: AuditEntry): string {
  if (entry.subjectUserId === null)
    return ''
  return entry.subjectName ?? t('audit.formerMember')
}

/** The member the action named, then the field change. Who stays the actor. */
function displayDetail(entry: AuditEntry): string {
  return [subjectLabel(entry), detailText(entry)].filter(part => part !== '').join(' · ')
}

function auditSecondLine(entry: AuditEntry): string {
  return [actorLabel(entry), t(`audit.actions.${entry.action}`), displayDetail(entry)]
    .filter(part => part !== '')
    .join(' · ')
}

/** The role the entry kept, or the wait, time zone, or operational-day start it changed from and to. */
function detailText(entry: AuditEntry): string {
  switch (entry.action) {
    case 'member.role_changed':
      return `${roleLabel(entry.data.from)} → ${roleLabel(entry.data.to)}`
    case 'member.invited':
    case 'member.removed':
    case 'member.invitation_revoked':
      return roleLabel(entry.data.role)
    case 'settings.time_zone_changed':
      return `${entry.data.from} → ${entry.data.to}`
    case 'settings.airport_wait_changed':
    case 'settings.elsewhere_wait_changed':
    case 'settings.transfer_duration_changed':
    case 'settings.relocation_gap_changed':
      return t('audit.minutesChange', { from: entry.data.from, to: entry.data.to })
    case 'settings.operating_area_set':
    case 'settings.operating_area_archived':
      // Field names only. The name, the centre, and the radius stay off the row (ADR-0063).
      return entry.data.fields.map(field => t(`audit.operatingAreaFields.${field}`)).join(', ')
    case 'settings.country_changed':
      return `${entry.data.from ?? t('audit.countryUnset')} → ${entry.data.to ?? t('audit.countryUnset')}`
    case 'settings.operational_day_start_changed':
      return `${formatOperationalDayStart(entry.data.from)} → ${formatOperationalDayStart(entry.data.to)}`
    case 'client.created':
      return t(`clients.kinds.${entry.data.kind}`)
    case 'client.kind_changed':
      return `${t(`clients.kinds.${entry.data.from}`)} → ${t(`clients.kinds.${entry.data.to}`)}`
    case 'client.name_changed':
      // The name stays off the row (ADR-0017). The action column says it was corrected.
      return ''
    case 'driver.created':
      // Field names only. The phone and the licence dates stay on the Driver row.
      return entry.data.fields.map(field => t(`drivers.fields.${field}`)).join(', ')
    case 'driver.field_changed':
      return t(`drivers.fields.${entry.data.field}`)
    case 'driver.archived':
    case 'driver.unarchived':
      // The id stays on the row. The name does not.
      return ''
    case 'vehicle.created':
      // Field names only. The plate and the expiry dates stay on the Vehicle row.
      return entry.data.fields.map(field => t(`vehicles.fields.${field}`)).join(', ')
    case 'vehicle.field_changed':
      return t(`vehicles.fields.${entry.data.field}`)
    case 'vehicle.archived':
      return ''
    case 'location.created':
      // Field names only. The name and the address stay on the Location row.
      return entry.data.fields.map(field => t(`locations.fields.${field}`)).join(', ')
    case 'location.field_changed':
      return t(`locations.fields.${entry.data.field}`)
    case 'location.archived':
      return ''
    case 'transfer.created':
    case 'transfer.corrected':
      // Field names only. The guest name, the flight, the note, the tabla, and the price stay on the Transfer.
      return entry.data.fields.map(field => t(`transfers.fields.${field}`)).join(', ')
    case 'ride.assigned':
      return t('audit.rideAssignedDetail', {
        driver: entry.driverName ?? '',
        vehicle: entry.vehiclePlate ?? '',
      })
    case 'ride.accepted':
    case 'ride.returned_to_assigned':
    case 'ride.done':
    case 'ride.no_show':
    case 'ride.no_show_early':
    case 'ride.cancelled':
    case 'ride.landing_recorded':
      // The name is joined from the Driver id. The plate is not on this action.
      // For done, the who column is the person who marked it done.
      // For a No-show, the who column is the person who marked it. Early is a different action.
      // For a cancel, the who column is the person who cancelled. Unassigned has no Driver name.
      return entry.driverName ?? ''
    case 'ride.accepted_by_phone': {
      // The detail is the office member's name and the sentence that it was confirmed by phone.
      // A departed member has a null actor name, so only the sentence remains. The plate is not joined.
      const sentence = t('audit.actions.ride.accepted_by_phone')
      return entry.actorName === null ? sentence : `${entry.actorName} ${sentence}`
    }
    case 'ride.vehicle_changed':
    case 'ride.cleared':
    case 'ride.reassigned':
    case 'ride.declined':
      // The name and the plate are joined from the ids. A clear's ids are the ones removed.
      return t('audit.rideAssignedDetail', {
        driver: entry.driverName ?? '',
        vehicle: entry.vehiclePlate ?? '',
      })
    case 'ride.handed_off':
    case 'ride.partner_changed':
    case 'ride.taken_back':
    case 'ride.partner_confirmed':
    case 'ride.partner_confirmation_cleared':
      // Field names only. The Partner id stays on the row. A name is not joined (ADR-0062).
      return entry.data.fields.map(field => t(`ride.handoffFields.${field}`)).join(', ')
    case 'roster.assigned':
    case 'roster.changed':
    case 'roster.cleared':
      // The field name only. The ids stay on the row; a plate or a driver name does not.
      return t('roster.vehicle')
    case 'unavailability.added':
    case 'unavailability.changed':
    case 'unavailability.removed':
      // Whose window and the field names. Exactly one id is set. The instants are never on the row (ADR-0034).
      return [
        t(entry.data.driverId !== null
          ? 'unavailability.ofDriver'
          : entry.data.vehicleId !== null
            ? 'unavailability.ofVehicle'
            : 'unavailability.ofPartner'),
        entry.data.fields.map(field => t(`unavailability.fields.${field}`)).join(', '),
      ].join(' · ')
    case 'contact_person.added':
    case 'contact_person.changed':
      // Field names only. The name, the role, the phone, and the email stay on the contact row.
      return entry.data.fields.map(field => t(`clients.contacts.fields.${field}`)).join(', ')
    case 'contact_person.removed':
      return t('clients.contacts.fields.removed')
    case 'client_note.saved':
      // Field name only. The text stays on the note row (ADR-0049).
      return entry.data.fields.map(field => t(`clients.note.fields.${field}`)).join(', ')
    case 'billing_details.saved':
      // Field names only. The legal name, the OIB, the VAT id, and the address stay on the billing row (ADR-0051).
      return entry.data.fields.map(field => t(`clients.billing.fields.${field}`)).join(', ')
    case 'invoicing_settings.changed':
      // Field names only. Due days, the VAT rate, the line, and the token stay off the row (ADR-0051).
      return entry.data.fields.map(field => t(`settings.invoicing.fields.${field}`)).join(', ')
    case 'invoice.requested':
    case 'invoice.issued':
    case 'invoice.failed':
    case 'invoice.cancelled':
    case 'invoice.withdrawn':
      // The action sentence is the whole entry. The ids stay off the screen.
      return ''
    case 'partner.created':
    case 'partner.changed':
      // Field names only. The name, the phone, the email, and the note stay on the Partner row.
      return entry.data.fields.map(field => t(`partners.fields.${field}`)).join(', ')
    case 'partner.archived':
    case 'partner.restored':
      // The id stays on the row. The name does not.
      return ''
    case 'vehicle_class.created':
    case 'vehicle_class.renamed':
    case 'price_zone.created':
    case 'price_zone.renamed':
    case 'price_row.created':
    case 'price_row.changed':
      // Field names only. A class name, a zone name, and an amount stay off the row (ADR-0071).
      return entry.data.fields.map(field => t(`audit.priceListFields.${field}`)).join(', ')
    case 'vehicle_class.archived':
    case 'price_zone.location_added':
    case 'price_zone.location_removed':
    case 'price_row.archived':
      // The ids stay on the row. A name, an amount, and a location id are not shown.
      return ''
    case 'tenant.renamed':
    case 'tenant.suspended':
    case 'tenant.reactivated':
      // The action sentence is the whole entry. The data object is empty.
      return ''
  }
}

onMounted(loadEntries)

// A settings or member change on this page bumps the counter. Refresh stays for a manual reload.
watch(generation, () => {
  loadEntries()
})
</script>

<template>
  <section>
    <!-- The navbar is the h1. This region keeps the same name for the table. -->
    <UAlert
      v-if="loadError"
      color="error"
      variant="subtle"
      role="alert"
      :description="t('audit.loadFailed')"
    />
    <div
      v-else
      class="focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-primary lg:overflow-x-auto"
      role="region"
      :aria-label="t('audit.title')"
      tabindex="0"
    >
      <UTable
        :data="entries"
        :columns="columns"
        :loading="loading"
        class="lg:whitespace-nowrap"
      >
        <template #occurredAt-cell="{ row }">
          <time :datetime="row.original.occurredAt">
            {{ formatInstant(new Date(row.original.occurredAt), timeZone, locale) }}
          </time>
          <p class="mt-0.5 text-sm text-muted lg:hidden">
            {{ auditSecondLine(row.original) }}
          </p>
        </template>
        <template #actor-cell="{ row }">
          {{ actorLabel(row.original) }}
        </template>
        <template #action-cell="{ row }">
          {{ t(`audit.actions.${row.original.action}`) }}
        </template>
        <template #detail-cell="{ row }">
          {{ displayDetail(row.original) }}
        </template>
        <template #loading>
          <div
            role="status"
            class="space-y-2 py-2"
          >
            <p>{{ t('audit.loading') }}</p>
            <USkeleton class="h-8 w-full" />
            <USkeleton class="h-8 w-full" />
          </div>
        </template>
        <template #empty>
          <UEmpty
            :title="t('audit.empty')"
            icon="i-lucide-scroll-text"
            variant="naked"
          />
        </template>
      </UTable>
    </div>
    <UButton
      type="button"
      color="neutral"
      variant="outline"
      class="mt-4 h-7 min-h-7 max-lg:h-11 max-lg:min-h-11 max-lg:text-base"
      :disabled="loading"
      @click="loadEntries"
    >
      {{ t('audit.refresh') }}
    </UButton>
  </section>
</template>
