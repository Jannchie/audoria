<script setup lang="ts">
import { useI18n } from 'vue-i18n'

// The header of the three pages that add music: Explore, Parse, Upload.

defineProps<{
  /** The name of the page this header is on. */
  title: string
}>()

const { t } = useI18n()
</script>

<template>
  <header class="page-header">
    <!-- On a phone the switch below already names the page, so the title is
         left to screen readers. -->
    <div class="page-header__title phone:sr-only">
      <h1 class="page-title">
        {{ title }}
      </h1>
    </div>
    <!-- A phone has no sidebar, and its tab bar carries only Explore, so there
         the three pages reach each other through this switch. -->
    <nav class="segmented segmented--wide add-nav">
      <RouterLink
        class="segmented__option"
        to="/import"
      >
        {{ t('nav.explore') }}
      </RouterLink>
      <RouterLink
        class="segmented__option"
        to="/parse"
      >
        {{ t('nav.parse') }}
      </RouterLink>
      <RouterLink
        class="segmented__option"
        to="/upload"
      >
        {{ t('nav.upload') }}
      </RouterLink>
    </nav>
  </header>
</template>

<style scoped>
/* ---- Explore / Parse / Upload switch (phones only) ---- */
.add-nav {
  display: none;
}

@media (--phone) {
  .add-nav {
    display: flex;
    flex: 1;
  }
}
</style>
