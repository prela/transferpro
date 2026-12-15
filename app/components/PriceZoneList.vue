<script setup lang="ts">
import type { FormSubmitEvent } from '@nuxt/ui'
import type { OfficeLocation, PriceListFailureKey, PriceZone } from '../../shared'
import { z } from 'zod'
import { compareCatalogName, PRICE_LIST_NAME_MAX_LENGTH, priceListFailureKey, priceZoneSchema, zoneALocationLeaves } from '../../shared'
import { commandControlClass, commandControlSize, commandInputClass } from '../ride-detail'
import { errorCode, httpStatus } from '../transfer-day-http'

/**
 * Price zones and their Locations (ADR-0071). A Location is in at most one
 * zone. Picking one that already belongs somewhere shows that zone before
 * the move, because the move takes it out of there. A Dispatcher reads the
 * names and cannot change membership.
 */
const props = defineProps<{
  canWrite: boolean
}>()

const { t } = useI18n()
const { notifyAuditChanged } = useAuditRefresh()
const { zones, locations, load } = usePriceListCatalog()
const titleId = useId()

const saving = ref(false)
const removingId = ref<string | null>(null)
const formMode = ref<'add' | 'edit' | null>(null)
const editingId = ref<string | null>(null)
const openedName = ref('')
const nameErrorKey = ref<PriceListFailureKey | null>(null)
const membershipErrorKey = ref<PriceListFailureKey | null>(null)
const state = reactive({ name: '' })
const membership = reactive({ locationId: '' })

const phoneColumn = { class: { td: 'max-lg:hidden', th: 'max-lg:hidden' } }
const columns = computed(() => [
  { accessorKey: 'name' as const, header: t('priceList.name') },
  { id: 'locations', header: t('priceList.locations'), meta: phoneColumn },
])

const visibleZones = computed(() =>
  [...zones.value].sort((left, right) => compareCatalogName(left.name, right.name) || left.id.localeCompare(right.id)),
)

const schema = computed(() => z.object({
  name: z.string().trim().min(1, t('priceList.nameEmpty')).max(PRICE_LIST_NAME_MAX_LENGTH, t('priceList.nameTooLong')),
}))

const membershipSchema = computed(() => z.object({
  locationId: z.string({ error: t('priceList.location') }).refine(
    value => z.uuid().safeParse(value).success,
    { error: t('priceList.location') },
  ),
}))

const formOpen = computed({
  get: () => formMode.value !== null,
  set(open: boolean) {
    if (!open && !saving.value && removingId.value === null)
      formMode.value = null
  },
})

const formTitle = computed(() => formMode.value === 'edit' ? openedName.value : t('priceList.addZone'))

const submitLabel = computed(() => {
  if (saving.value)
    return formMode.value === 'edit' ? t('priceList.saving') : t('priceList.submittingZone')
  return formMode.value === 'edit' ? t('priceList.save') : t('priceList.submitZone')
})

const activeLocations = computed(() => locations.value.filter(location => location.archivedAt === null))

const candidates = computed(() => {
  const taken = new Set(zones.value.find(zone => zone.id === editingId.value)?.locationIds ?? [])
  return activeLocations.value
    .filter(location => !taken.has(location.id))
    .sort((left, right) => compareCatalogName(left.name, right.name))
})

const candidateItems = computed(() => candidates.value.map(location => ({
  label: location.name,
  value: location.id,
})))

/** Named before the write, so the office sees which zone the Location leaves. */
const leaving = computed(() => {
  if (!editingId.value || membership.locationId === '')
    return null
  return zoneALocationLeaves(zones.value, membership.locationId, editingId.value)
})

const membershipLabel = computed(() => {
  if (saving.value)
    return t('priceList.saving')
  return leaving.value ? t('priceList.moveLocation') : t('priceList.addLocation')
})

const members = computed(() => {
  const zone = zones.value.find(item => item.id === editingId.value)
  if (!zone)
    return []
  return zone.locationIds
    .map(id => locations.value.find(location => location.id === id))
    .filter((location): location is OfficeLocation => location !== undefined)
    .sort((left, right) => compareCatalogName(left.name, right.name))
})

function locationLabel(ids: readonly string[]): string {
  return ids
    .map(id => locations.value.find(location => location.id === id)?.name)
    .filter((name): name is string => name !== undefined)
    .sort(compareCatalogName)
    .join(', ')
}

function openAdd() {
  editingId.value = null
  openedName.value = ''
  state.name = ''
  membership.locationId = ''
  nameErrorKey.value = null
  membershipErrorKey.value = null
  formMode.value = 'add'
}

function openEdit(zone: PriceZone) {
  if (!props.canWrite)
    return
  editingId.value = zone.id
  openedName.value = zone.name
  state.name = zone.name
  membership.locationId = ''
  nameErrorKey.value = null
  membershipErrorKey.value = null
  formMode.value = 'edit'
}

async function onSubmit(event: FormSubmitEvent<{ name: string }>) {
  nameErrorKey.value = null
  saving.value = true
  try {
    const body = { name: event.data.name }
    if (formMode.value === 'edit') {
      const id = editingId.value
      if (!id)
        return
      priceZoneSchema.parse(await $fetch(`/api/price-zones/${id}`, { method: 'PATCH', body }))
    }
    else {
      priceZoneSchema.parse(await $fetch('/api/price-zones', { method: 'POST', body }))
    }
    formMode.value = null
    notifyAuditChanged()
    await load()
  }
  catch (error) {
    nameErrorKey.value = priceListFailureKey(httpStatus(error), errorCode(error), 'save')
  }
  finally {
    saving.value = false
  }
}

async function onMembership(event: FormSubmitEvent<{ locationId: string }>) {
  const zoneId = editingId.value
  if (!zoneId)
    return
  membershipErrorKey.value = null
  saving.value = true
  try {
    const locationId = event.data.locationId
    const from = zoneALocationLeaves(zones.value, locationId, zoneId)
    // The URL names the zone the Location is in now. The body is the zone it joins.
    if (from) {
      priceZoneSchema.parse(await $fetch(`/api/price-zones/${from.id}/locations/${locationId}/move`, {
        method: 'POST',
        body: { zoneId },
      }))
    }
    else {
      priceZoneSchema.parse(await $fetch(`/api/price-zones/${zoneId}/locations`, {
        method: 'POST',
        body: { locationId },
      }))
    }
    membership.locationId = ''
    notifyAuditChanged()
    await load()
  }
  catch (error) {
    membershipErrorKey.value = priceListFailureKey(httpStatus(error), errorCode(error), 'save')
  }
  finally {
    saving.value = false
  }
}

async function removeMember(locationId: string) {
  const zoneId = editingId.value
  if (!zoneId || removingId.value)
    return
  removingId.value = locationId
  membershipErrorKey.value = null
  try {
    priceZoneSchema.parse(await $fetch(`/api/price-zones/${zoneId}/locations/${locationId}/remove`, { method: 'POST' }))
    if (membership.locationId === locationId)
      membership.locationId = ''
    notifyAuditChanged()
    await load()
  }
  catch (error) {
    membershipErrorKey.value = priceListFailureKey(httpStatus(error), errorCode(error), 'save')
  }
  finally {
    removingId.value = null
  }
}
</script>

<template>
  <section :aria-labelledby="titleId">
    <CatalogPanel
      v-model:open="formOpen"
      :title="formTitle"
      :dismissible="!saving && removingId === null"
    >
      <template #toolbar>
        <div
          v-if="canWrite"
          class="mb-4 flex flex-wrap items-end gap-3"
        >
          <UButton
            type="button"
            class="h-7 min-h-7 max-lg:h-11 max-lg:min-h-11 max-lg:text-base"
            @click="openAdd"
          >
            {{ t('catalog.add') }}
          </UButton>
        </div>
      </template>
      <template #list>
        <h2
          :id="titleId"
          class="mb-4 text-xl font-semibold"
        >
          {{ t('priceList.zones') }}
        </h2>
        <div
          class="focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-primary lg:overflow-x-auto"
          tabindex="0"
        >
          <UTable
            :data="visibleZones"
            :columns="columns"
            @select="(_event: Event, row: { original: PriceZone }) => openEdit(row.original)"
          >
            <template #name-cell="{ row }">
              <button
                v-if="canWrite"
                type="button"
                class="block min-h-7 w-full text-left font-medium max-lg:min-h-11 max-lg:text-base"
                @click="openEdit(row.original)"
              >
                {{ row.original.name }}
              </button>
              <span
                v-else
                class="block font-medium"
              >{{ row.original.name }}</span>
              <p class="mt-0.5 text-sm text-muted lg:hidden">
                {{ locationLabel(row.original.locationIds) }}
              </p>
            </template>
            <template #locations-cell="{ row }">
              {{ locationLabel(row.original.locationIds) }}
            </template>
            <template #empty>
              <UEmpty
                :title="t('priceList.zonesEmpty')"
                icon="i-lucide-map"
                variant="naked"
              />
            </template>
          </UTable>
        </div>
      </template>
      <template #body="{ phone }">
        <UAlert
          v-if="nameErrorKey"
          color="error"
          variant="subtle"
          role="alert"
          class="mb-4"
          :description="t(nameErrorKey)"
        />
        <UForm
          id="price-zone-form"
          :schema="schema"
          :state="state"
          :validate-on="[]"
          class="space-y-4"
          :class="commandInputClass"
          @submit="onSubmit"
          @error="nameErrorKey = null"
        >
          <UFormField
            :label="t('priceList.name')"
            name="name"
            :size="phone ? 'xl' : 'sm'"
          >
            <UInput
              v-model="state.name"
              name="name"
              type="text"
              autocomplete="off"
              class="w-full"
            />
            <template #error="{ error }">
              <span
                v-if="error"
                role="alert"
              >{{ error }}</span>
            </template>
          </UFormField>
        </UForm>

        <div
          v-if="formMode === 'edit'"
          class="mt-6"
        >
          <h3 class="mb-2 text-base font-semibold">
            {{ t('priceList.locations') }}
          </h3>
          <p
            v-if="members.length === 0"
            class="text-sm text-muted"
          >
            {{ t('priceList.locationsEmpty') }}
          </p>
          <ul
            v-else
            class="space-y-2"
          >
            <li
              v-for="member in members"
              :key="member.id"
              class="flex items-center justify-between gap-2"
            >
              <span>
                {{ member.name }}
                <span
                  v-if="member.archivedAt"
                  class="text-sm text-muted"
                >{{ t('priceList.archived') }}</span>
              </span>
              <UButton
                v-if="canWrite"
                type="button"
                color="neutral"
                variant="outline"
                size="sm"
                class="max-lg:h-11 max-lg:min-h-11 max-lg:text-base"
                :loading="removingId === member.id"
                :disabled="saving || (removingId !== null && removingId !== member.id)"
                :aria-label="t('priceList.removeLocationFor', { name: member.name })"
                @click="removeMember(member.id)"
              >
                {{ t('priceList.removeLocation') }}
              </UButton>
            </li>
          </ul>

          <UAlert
            v-if="membershipErrorKey"
            color="error"
            variant="subtle"
            role="alert"
            class="mt-4"
            :description="t(membershipErrorKey)"
          />
          <p
            v-if="canWrite && activeLocations.length === 0"
            class="mt-4 text-sm text-muted"
          >
            {{ t('priceList.noLocations') }}
          </p>
          <UForm
            v-else-if="canWrite && candidates.length > 0"
            id="price-zone-locations"
            :schema="membershipSchema"
            :state="membership"
            :validate-on="[]"
            class="mt-4 space-y-4 [&_button]:!text-base"
            :class="[commandInputClass]"
            @submit="onMembership"
          >
            <UFormField
              :label="t('priceList.location')"
              name="locationId"
              :size="phone ? 'xl' : 'sm'"
            >
              <USelectMenu
                v-model="membership.locationId"
                name="locationId"
                value-key="value"
                :items="candidateItems"
                :placeholder="t('priceList.location')"
                class="w-full !text-base"
              />
              <template #error="{ error }">
                <span
                  v-if="error"
                  role="alert"
                >{{ error }}</span>
              </template>
            </UFormField>
            <p
              v-if="leaving"
              role="status"
              class="text-sm"
            >
              {{ t('priceList.leavesZone', { zone: leaving.name }) }}
            </p>
            <UButton
              type="submit"
              :size="commandControlSize(phone)"
              class="w-full justify-center sm:w-auto"
              :class="commandControlClass(phone)"
              :loading="saving"
              :disabled="removingId !== null"
            >
              {{ membershipLabel }}
            </UButton>
          </UForm>
        </div>
      </template>
      <template #footer="{ phone }">
        <UButton
          type="button"
          color="neutral"
          variant="outline"
          :size="commandControlSize(phone)"
          class="w-full justify-center sm:w-auto"
          :class="commandControlClass(phone)"
          :disabled="saving || removingId !== null"
          @click="formOpen = false"
        >
          {{ t('priceList.cancel') }}
        </UButton>
        <UButton
          type="submit"
          form="price-zone-form"
          :size="commandControlSize(phone)"
          class="w-full justify-center sm:w-auto"
          :class="commandControlClass(phone)"
          :loading="saving"
          :disabled="removingId !== null"
        >
          {{ submitLabel }}
        </UButton>
      </template>
    </CatalogPanel>
  </section>
</template>
