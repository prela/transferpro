<script setup lang="ts">
import type { DropdownMenuItem, FormSubmitEvent } from '@nuxt/ui'
import type { PriceListFailureKey, PriceRowLine } from '../../shared'
import { z } from 'zod'
import { compareCatalogName, PRICE_AMOUNT_PATTERN, priceListFailureKey, priceRowLines, priceRowSchema } from '../../shared'
import { commandControlClass, commandControlSize, commandInputClass } from '../ride-detail'
import { errorCode, httpStatus } from '../transfer-day-http'

/**
 * Price rows on the Cjenik screen (ADR-0071). Ordered by zone pair, then
 * class. The amount is typed and shown as euro text with two places. A
 * float is never the value. A Dispatcher sees the rows and cannot change them.
 */
const props = defineProps<{
  canWrite: boolean
}>()

interface RowForm {
  fromZoneId: string
  toZoneId: string
  vehicleClassId: string
  amount: string
}

const { t } = useI18n()
const { notifyAuditChanged } = useAuditRefresh()
const { classes, zones, rows, load } = usePriceListCatalog()
const titleId = useId()

const includeArchived = ref(false)
const saving = ref(false)
const archivingId = ref<string | null>(null)
const formMode = ref<'add' | 'edit' | null>(null)
const editingId = ref<string | null>(null)
const confirming = ref<PriceRowLine | null>(null)
const formErrorKey = ref<PriceListFailureKey | null>(null)
const archiveErrorKey = ref<PriceListFailureKey | null>(null)
const state = reactive<RowForm>({
  fromZoneId: '',
  toZoneId: '',
  vehicleClassId: '',
  amount: '',
})

const phoneColumn = { class: { td: 'max-lg:hidden', th: 'max-lg:hidden' } }
const columns = computed(() => [
  { id: 'from', header: t('priceList.fromZone') },
  { id: 'to', header: t('priceList.toZone'), meta: phoneColumn },
  { id: 'className', header: t('priceList.className'), meta: phoneColumn },
  { id: 'amount', header: t('priceList.amount'), meta: phoneColumn },
  { id: 'status', header: '', meta: phoneColumn },
  { id: 'actions', header: '' },
])

const allLines = computed(() =>
  priceRowLines(rows.value, zones.value, classes.value, t('priceList.currency')),
)
const lines = computed(() =>
  allLines.value.filter(line => includeArchived.value || line.archivedAt === null),
)

const activeZones = computed(() =>
  [...zones.value].sort((left, right) => compareCatalogName(left.name, right.name)),
)
const activeClasses = computed(() =>
  classes.value
    .filter(item => item.archivedAt === null)
    .sort((left, right) => compareCatalogName(left.name, right.name)),
)
const zoneItems = computed(() => activeZones.value.map(zone => ({ label: zone.name, value: zone.id })))
const classItems = computed(() => activeClasses.value.map(item => ({ label: item.name, value: item.id })))

const editing = computed(() => allLines.value.find(line => line.id === editingId.value) ?? null)
const archivedView = computed(() => editing.value?.archivedAt != null)

function idField(message: string) {
  return z.string({ error: message }).refine(
    value => z.uuid().safeParse(value).success,
    { error: message },
  )
}

const schema = computed(() => z.object({
  fromZoneId: idField(t('priceList.chooseZone')),
  toZoneId: idField(t('priceList.chooseZone')),
  vehicleClassId: idField(t('priceList.chooseClass')),
  amount: z.string().trim().refine(
    value => PRICE_AMOUNT_PATTERN.test(value) && value !== '0.00',
    { error: t('priceList.amountInvalid') },
  ),
}))

const formOpen = computed({
  get: () => formMode.value !== null,
  set(open: boolean) {
    if (!open && !saving.value)
      formMode.value = null
  },
})

const archiveOpen = computed({
  get: () => confirming.value !== null,
  set(open: boolean) {
    if (!open && archivingId.value === null)
      confirming.value = null
  },
})

const formTitle = computed(() => {
  if (formMode.value === 'edit' && editing.value)
    return t('priceList.route', { from: editing.value.fromZoneName, to: editing.value.toZoneName })
  return t('priceList.addRow')
})

const submitLabel = computed(() => {
  if (saving.value)
    return formMode.value === 'edit' ? t('priceList.saving') : t('priceList.submittingRow')
  return formMode.value === 'edit' ? t('priceList.save') : t('priceList.submitRow')
})

function routeOf(line: PriceRowLine): string {
  return t('priceList.route', { from: line.fromZoneName, to: line.toZoneName })
}

function rowActions(line: PriceRowLine): DropdownMenuItem[][] {
  return [[{
    label: t('priceList.archive'),
    icon: 'i-lucide-archive',
    onSelect: () => askArchive(line),
  }]]
}

function resetForm() {
  state.fromZoneId = ''
  state.toZoneId = ''
  state.vehicleClassId = ''
  state.amount = ''
}

function openAdd() {
  editingId.value = null
  resetForm()
  formErrorKey.value = null
  formMode.value = 'add'
}

function openEdit(line: PriceRowLine) {
  if (!props.canWrite)
    return
  editingId.value = line.id
  state.fromZoneId = line.fromZoneId
  state.toZoneId = line.toZoneId
  state.vehicleClassId = line.vehicleClassId
  state.amount = line.amount
  formErrorKey.value = null
  formMode.value = 'edit'
}

function askArchive(line: PriceRowLine) {
  archiveErrorKey.value = null
  confirming.value = line
}

async function onSubmit(event: FormSubmitEvent<RowForm>) {
  formErrorKey.value = null
  saving.value = true
  try {
    if (formMode.value === 'edit') {
      const id = editingId.value
      if (!id)
        return
      priceRowSchema.parse(await $fetch(`/api/price-rows/${id}`, {
        method: 'PATCH',
        body: { amount: event.data.amount },
      }))
    }
    else {
      priceRowSchema.parse(await $fetch('/api/price-rows', {
        method: 'POST',
        body: {
          fromZoneId: event.data.fromZoneId,
          toZoneId: event.data.toZoneId,
          vehicleClassId: event.data.vehicleClassId,
          amount: event.data.amount,
        },
      }))
    }
    formMode.value = null
    notifyAuditChanged()
    await load()
  }
  catch (error) {
    formErrorKey.value = priceListFailureKey(httpStatus(error), errorCode(error), 'save')
  }
  finally {
    saving.value = false
  }
}

async function confirmArchive() {
  const line = confirming.value
  if (!line || archivingId.value)
    return
  archivingId.value = line.id
  archiveErrorKey.value = null
  try {
    priceRowSchema.parse(await $fetch(`/api/price-rows/${line.id}/archive`, { method: 'POST' }))
    confirming.value = null
    if (editingId.value === line.id)
      formMode.value = null
    notifyAuditChanged()
    await load()
  }
  catch (error) {
    archiveErrorKey.value = priceListFailureKey(httpStatus(error), errorCode(error), 'save')
  }
  finally {
    archivingId.value = null
  }
}
</script>

<template>
  <section :aria-labelledby="titleId">
    <CatalogPanel
      v-model:open="formOpen"
      :title="formTitle"
      :dismissible="!saving"
    >
      <template #toolbar>
        <div class="mb-4 flex flex-wrap items-end gap-3">
          <UCheckbox
            id="row-show-archived"
            v-model="includeArchived"
            name="show-archived-rows"
            class="mb-1 max-lg:min-h-11"
            :label="t('priceList.showArchived')"
            :ui="{ label: 'max-lg:text-base' }"
          />
          <UButton
            v-if="canWrite"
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
          {{ t('priceList.rows') }}
        </h2>
        <div
          class="focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-primary lg:overflow-x-auto"
          tabindex="0"
        >
          <UTable
            :data="lines"
            :columns="columns"
            class="lg:whitespace-nowrap"
            @select="(_event: Event, row: { original: PriceRowLine }) => openEdit(row.original)"
          >
            <template #from-cell="{ row }">
              <button
                v-if="canWrite"
                type="button"
                class="block min-h-7 w-full text-left font-medium max-lg:min-h-11 max-lg:text-base"
                :aria-label="routeOf(row.original)"
                @click="openEdit(row.original)"
              >
                {{ row.original.fromZoneName }}
              </button>
              <span
                v-else
                class="block font-medium"
              >{{ row.original.fromZoneName }}</span>
              <p class="mt-0.5 text-sm text-muted lg:hidden">
                {{ routeOf(row.original) }} · {{ row.original.className }} · <span class="tabular-nums">{{ row.original.amountLabel }}</span>
              </p>
            </template>
            <template #to-cell="{ row }">
              {{ row.original.toZoneName }}
            </template>
            <template #className-cell="{ row }">
              {{ row.original.className }}
            </template>
            <template #amount-cell="{ row }">
              <span class="tabular-nums">{{ row.original.amountLabel }}</span>
            </template>
            <template #status-cell="{ row }">
              {{ row.original.archivedAt ? t('priceList.archived') : '' }}
            </template>
            <template #actions-header>
              <span class="sr-only">{{ t('priceList.actions') }}</span>
            </template>
            <template #actions-cell="{ row }">
              <UDropdownMenu
                v-if="canWrite && row.original.archivedAt === null"
                :items="rowActions(row.original)"
                size="sm"
              >
                <UButton
                  type="button"
                  color="neutral"
                  variant="outline"
                  icon="i-lucide-ellipsis-vertical"
                  class="h-7 min-h-7 max-lg:h-11 max-lg:min-h-11"
                  :aria-label="t('priceList.actionsFor', { name: routeOf(row.original) })"
                  @click.stop
                />
              </UDropdownMenu>
            </template>
            <template #empty>
              <UEmpty
                :title="t('priceList.rowsEmpty')"
                icon="i-lucide-receipt"
                variant="naked"
              />
            </template>
          </UTable>
        </div>
      </template>
      <template #body="{ phone }">
        <UAlert
          v-if="formErrorKey"
          color="error"
          variant="subtle"
          role="alert"
          class="mb-4"
          :description="t(formErrorKey)"
        />
        <p
          v-if="archivedView"
          class="mb-4 text-sm text-muted"
        >
          {{ t('priceList.archived') }}
        </p>
        <UForm
          id="price-row-form"
          :schema="schema"
          :state="state"
          :validate-on="[]"
          class="space-y-4"
          :class="commandInputClass"
          @submit="onSubmit"
          @error="formErrorKey = null"
        >
          <UFormField
            v-if="formMode === 'add'"
            :label="t('priceList.fromZone')"
            name="fromZoneId"
            :size="phone ? 'xl' : 'sm'"
          >
            <USelect
              v-model="state.fromZoneId"
              name="fromZoneId"
              :items="zoneItems"
              :placeholder="t('priceList.chooseZone')"
              class="w-full"
            />
            <template #error="{ error }">
              <span
                v-if="error"
                role="alert"
              >{{ error }}</span>
            </template>
          </UFormField>
          <UFormField
            v-if="formMode === 'add'"
            :label="t('priceList.toZone')"
            name="toZoneId"
            :size="phone ? 'xl' : 'sm'"
          >
            <USelect
              v-model="state.toZoneId"
              name="toZoneId"
              :items="zoneItems"
              :placeholder="t('priceList.chooseZone')"
              class="w-full"
            />
            <template #error="{ error }">
              <span
                v-if="error"
                role="alert"
              >{{ error }}</span>
            </template>
          </UFormField>
          <UFormField
            v-if="formMode === 'add'"
            :label="t('priceList.className')"
            name="vehicleClassId"
            :size="phone ? 'xl' : 'sm'"
          >
            <USelect
              v-model="state.vehicleClassId"
              name="vehicleClassId"
              :items="classItems"
              :placeholder="t('priceList.chooseClass')"
              class="w-full"
            />
            <template #error="{ error }">
              <span
                v-if="error"
                role="alert"
              >{{ error }}</span>
            </template>
          </UFormField>
          <p
            v-if="formMode === 'edit' && editing"
            class="text-sm"
          >
            {{ routeOf(editing) }} · {{ editing.className }}
          </p>
          <UFormField
            :label="t('priceList.amount')"
            name="amount"
            :size="phone ? 'xl' : 'sm'"
          >
            <UInput
              v-model="state.amount"
              name="amount"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              class="w-full tabular-nums"
              :disabled="archivedView"
            />
            <template #error="{ error }">
              <span
                v-if="error"
                role="alert"
              >{{ error }}</span>
            </template>
          </UFormField>
        </UForm>
      </template>
      <template #footer="{ phone }">
        <UButton
          type="button"
          color="neutral"
          variant="outline"
          :size="commandControlSize(phone)"
          class="w-full justify-center sm:w-auto"
          :class="commandControlClass(phone)"
          :disabled="saving"
          @click="formOpen = false"
        >
          {{ t('priceList.cancel') }}
        </UButton>
        <UButton
          v-if="!archivedView"
          type="submit"
          form="price-row-form"
          :size="commandControlSize(phone)"
          class="w-full justify-center sm:w-auto"
          :class="commandControlClass(phone)"
          :loading="saving"
        >
          {{ submitLabel }}
        </UButton>
      </template>
    </CatalogPanel>

    <UModal
      v-model:open="archiveOpen"
      :title="t('priceList.archive')"
      :dismissible="archivingId === null"
      :ui="{ footer: 'flex-col sm:flex-row sm:justify-end' }"
    >
      <template #body>
        <p
          v-if="confirming"
          class="mb-2 font-medium"
        >
          {{ routeOf(confirming) }}
        </p>
        <p>{{ t('priceList.confirmArchiveRow') }}</p>
        <UAlert
          v-if="archiveErrorKey"
          color="error"
          variant="subtle"
          role="alert"
          class="mt-4"
          :description="t(archiveErrorKey)"
        />
      </template>
      <template #footer>
        <UButton
          type="button"
          color="neutral"
          variant="outline"
          size="xl"
          class="w-full justify-center sm:w-auto"
          :disabled="archivingId !== null"
          @click="archiveOpen = false"
        >
          {{ t('priceList.cancel') }}
        </UButton>
        <UButton
          type="button"
          size="xl"
          class="w-full justify-center sm:w-auto"
          :loading="archivingId !== null"
          @click="confirmArchive"
        >
          {{ t('priceList.archive') }}
        </UButton>
      </template>
    </UModal>
  </section>
</template>
