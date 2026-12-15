<script setup lang="ts">
import type { DropdownMenuItem, FormSubmitEvent } from '@nuxt/ui'
import type { PriceListFailureKey, VehicleClass } from '../../shared'
import { z } from 'zod'
import { compareCatalogName, PRICE_LIST_NAME_MAX_LENGTH, priceListFailureKey, vehicleClassSchema } from '../../shared'
import { commandControlClass, commandControlSize, commandInputClass } from '../ride-detail'
import { errorCode, httpStatus } from '../transfer-day-http'

/**
 * Vehicle classes on the Cjenik screen (ADR-0071). Alphabetical, archived
 * rather than deleted. A Dispatcher sees the list and no write control.
 */
const props = defineProps<{
  canWrite: boolean
}>()

const { t } = useI18n()
const { notifyAuditChanged } = useAuditRefresh()
const { classes, load } = usePriceListCatalog()
const titleId = useId()

const includeArchived = ref(false)
const saving = ref(false)
const archivingId = ref<string | null>(null)
const formMode = ref<'add' | 'edit' | null>(null)
const editingId = ref<string | null>(null)
const openedName = ref('')
const confirming = ref<VehicleClass | null>(null)
const formErrorKey = ref<PriceListFailureKey | null>(null)
const archiveErrorKey = ref<PriceListFailureKey | null>(null)
const state = reactive({ name: '' })

const phoneColumn = { class: { td: 'max-lg:hidden', th: 'max-lg:hidden' } }
const columns = computed(() => [
  { accessorKey: 'name' as const, header: t('priceList.className') },
  { id: 'status', header: '', meta: phoneColumn },
  { id: 'actions', header: '' },
])

const visibleClasses = computed(() =>
  classes.value
    .filter(item => includeArchived.value || item.archivedAt === null)
    .sort((left, right) => compareCatalogName(left.name, right.name) || left.id.localeCompare(right.id)),
)

const archivedView = computed(() => {
  if (formMode.value !== 'edit' || editingId.value === null)
    return false
  return classes.value.find(item => item.id === editingId.value)?.archivedAt != null
})

const schema = computed(() => z.object({
  name: z.string().trim().min(1, t('priceList.nameEmpty')).max(PRICE_LIST_NAME_MAX_LENGTH, t('priceList.nameTooLong')),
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

const formTitle = computed(() => formMode.value === 'edit' ? openedName.value : t('priceList.addClass'))
const submitLabel = computed(() => {
  if (saving.value)
    return formMode.value === 'edit' ? t('priceList.saving') : t('priceList.submittingClass')
  return formMode.value === 'edit' ? t('priceList.save') : t('priceList.submitClass')
})

function classActions(item: VehicleClass): DropdownMenuItem[][] {
  return [[{
    label: t('priceList.archive'),
    icon: 'i-lucide-archive',
    onSelect: () => askArchive(item),
  }]]
}

function openAdd() {
  editingId.value = null
  openedName.value = ''
  state.name = ''
  formErrorKey.value = null
  formMode.value = 'add'
}

function openEdit(item: VehicleClass) {
  if (!props.canWrite)
    return
  editingId.value = item.id
  openedName.value = item.name
  state.name = item.name
  formErrorKey.value = null
  formMode.value = 'edit'
}

function askArchive(item: VehicleClass) {
  archiveErrorKey.value = null
  confirming.value = item
}

async function onSubmit(event: FormSubmitEvent<{ name: string }>) {
  formErrorKey.value = null
  saving.value = true
  try {
    const body = { name: event.data.name }
    if (formMode.value === 'edit') {
      const id = editingId.value
      if (!id)
        return
      vehicleClassSchema.parse(await $fetch(`/api/vehicle-classes/${id}`, { method: 'PATCH', body }))
    }
    else {
      vehicleClassSchema.parse(await $fetch('/api/vehicle-classes', { method: 'POST', body }))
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
  const item = confirming.value
  if (!item || archivingId.value)
    return
  archivingId.value = item.id
  archiveErrorKey.value = null
  try {
    vehicleClassSchema.parse(await $fetch(`/api/vehicle-classes/${item.id}/archive`, { method: 'POST' }))
    confirming.value = null
    if (editingId.value === item.id)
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
            id="class-show-archived"
            v-model="includeArchived"
            name="show-archived-classes"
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
          {{ t('priceList.classes') }}
        </h2>
        <div
          class="focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-primary lg:overflow-x-auto"
          tabindex="0"
        >
          <UTable
            :data="visibleClasses"
            :columns="columns"
            class="lg:whitespace-nowrap"
            @select="(_event: Event, row: { original: VehicleClass }) => openEdit(row.original)"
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
              <p
                v-if="row.original.archivedAt"
                class="mt-0.5 text-sm text-muted lg:hidden"
              >
                {{ t('priceList.archived') }}
              </p>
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
                :items="classActions(row.original)"
                size="sm"
              >
                <UButton
                  type="button"
                  color="neutral"
                  variant="outline"
                  icon="i-lucide-ellipsis-vertical"
                  class="h-7 min-h-7 max-lg:h-11 max-lg:min-h-11"
                  :aria-label="t('priceList.actionsFor', { name: row.original.name })"
                  @click.stop
                />
              </UDropdownMenu>
            </template>
            <template #empty>
              <UEmpty
                :title="t('priceList.classesEmpty')"
                icon="i-lucide-car"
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
          id="vehicle-class-form"
          :schema="schema"
          :state="state"
          :validate-on="[]"
          class="space-y-4"
          :class="commandInputClass"
          @submit="onSubmit"
          @error="formErrorKey = null"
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
          form="vehicle-class-form"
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
          {{ confirming.name }}
        </p>
        <p>{{ t('priceList.confirmArchiveClass') }}</p>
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
