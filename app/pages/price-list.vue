<script setup lang="ts">
// The office gate. A Driver and a signed-out visitor leave before this page loads.
// Layout is declared here so an overlapping sidebar navigation cannot drop it.
definePageMeta({
  middleware: 'office',
  layout: 'dashboard',
})

const {
  t,
  session,
  loadError,
  pending,
  shellError,
  signOut,
  loadMessage,
} = await useSessionShell({ redirectWhenSignedOut: true })

useHead({
  title: () => t('priceList.title'),
})

bindScreenTitle(() => t('priceList.title'))

const { ready, loadErrorKey, load } = usePriceListCatalog()

// The middleware is the gate. If a Driver still reaches this page, the list
// does not mount, so the browser does not request the collections.
const office = computed(() => isOfficeMember(session.value?.role))
const canWrite = computed(() => session.value?.role === 'admin')

onMounted(() => {
  if (office.value)
    void load()
})
</script>

<template>
  <PageMain class="box-border w-full p-4">
    <section v-if="loadError">
      <UAlert
        color="error"
        variant="subtle"
        role="alert"
        class="mb-4"
        :description="t(loadMessage)"
      />
      <UButton
        type="button"
        size="xl"
        :disabled="pending"
        @click="signOut"
      >
        {{ pending ? t('shell.signingOut') : t('shell.signOut') }}
      </UButton>
    </section>

    <section v-else-if="session">
      <template v-if="office">
        <UAlert
          v-if="loadErrorKey && !ready"
          color="error"
          variant="subtle"
          role="alert"
          class="mb-4"
          :description="t(loadErrorKey)"
        />
        <p
          v-else-if="!ready"
          role="status"
        >
          {{ t('priceList.loading') }}
        </p>
        <div
          v-else
          class="space-y-10"
        >
          <UAlert
            v-if="loadErrorKey"
            color="error"
            variant="subtle"
            role="alert"
            :description="t(loadErrorKey)"
          />
          <p
            v-if="!canWrite"
            class="text-sm text-muted"
          >
            {{ t('priceList.readOnly') }}
          </p>
          <VehicleClassList :can-write="canWrite" />
          <PriceZoneList :can-write="canWrite" />
          <PriceRowList :can-write="canWrite" />
        </div>
      </template>
      <UAlert
        v-if="shellError"
        color="error"
        variant="subtle"
        role="alert"
        class="mt-4"
        :description="t(shellError)"
      />
    </section>
  </PageMain>
</template>
