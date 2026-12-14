<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import AudoriaLogo from '../components/AudoriaLogo.vue'
import { useAuth } from '../composables/useAuth'

const { t } = useI18n()
const router = useRouter()
const { login } = useAuth()

const token = ref('')
const error = ref('')
const loading = ref(false)

async function handleSubmit(): Promise<void> {
  if (!token.value.trim()) {
    return
  }
  error.value = ''
  loading.value = true
  const result = await login(token.value.trim())
  loading.value = false
  if (result.ok) {
    router.push('/library')
  }
  else {
    error.value = result.message
  }
}
</script>

<template>
  <div class="login-page">
    <main class="panel login-card">
      <span class="login-brand">
        <span class="login-brand__mark">
          <AudoriaLogo :size="20" />
        </span>
        <span>Audoria</span>
      </span>

      <form
        class="login-form"
        @submit.prevent="handleSubmit"
      >
        <h1 class="page-title login-title">
          {{ t('auth.loginPrompt') }}
        </h1>

        <input
          v-model="token"
          class="input input--lg"
          type="password"
          :placeholder="t('auth.tokenPlaceholder')"
          :aria-label="t('auth.tokenLabel')"
          :aria-invalid="error ? 'true' : undefined"
          autocomplete="off"
          autofocus
          :disabled="loading"
        >

        <p
          v-if="error"
          class="field__hint field__hint--danger"
          role="alert"
        >
          {{ error }}
        </p>

        <button
          type="submit"
          class="btn btn--primary btn--wide login-submit"
          :disabled="!token.trim() || loading"
        >
          <span
            v-if="loading"
            class="i-jannchie-loading-spinner"
            aria-hidden="true"
          />
          <span v-else>
            {{ t('common.actions.login') }}
          </span>
        </button>
      </form>

      <button
        type="button"
        class="text-link login-back"
        @click="router.push('/library')"
      >
        <span
          class="i-jannchie-arrow-left"
          aria-hidden="true"
        />
        {{ t('auth.goBack') }}
      </button>
    </main>
  </div>
</template>

<style scoped>
/* Outside the app shell: the form alone, as a card (a .panel) in the middle
   of the window, on the same face the pages have. Sits a little above centre,
   where the eye lands. Pinned to the window's edges like the shell, not
   sized in dvh, which an installed iOS app can get short of the screen;
   it scrolls itself when the window is too short for the card. */
.login-page {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  justify-content: safe center;
  overflow-y: auto;
  padding:
    calc(1.5rem + env(safe-area-inset-top, 0px))
    var(--page-pad)
    calc(1.5rem + env(safe-area-inset-bottom, 0px));
  background: var(--surface);
}

/* As the shell does (App.vue): the installed iOS app's window edges can stop
   short of the screen, vh does not. */
@media (display-mode: standalone) {
  .login-page {
    bottom: auto;
    height: 100vh;
  }
}

.login-page::after {
  flex: 0 1 12vh;
  content: '';
}

.login-card {
  display: grid;
  gap: 1.25rem;
  width: 100%;
  max-width: 22.5rem;
  padding: 1.5rem;
}

.login-brand {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--text);
}

.login-brand__mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 2rem;
  height: 2rem;
  border-radius: var(--radius-md);
  background: var(--fill);
}

.login-form {
  display: grid;
  gap: 0.625rem;
}

.login-title {
  margin-bottom: 0.25rem;
  white-space: normal;
}

.login-submit {
  height: 2.25rem;
}

.login-back {
  justify-self: start;
}

.login-back > [class^='i-'] {
  width: 0.875rem;
  height: 0.875rem;
}

@media (pointer: coarse) {
  .login-submit {
    height: 2.75rem;
  }

  /* A full touch target that does not push the card's padding out. */
  .login-back {
    min-height: 2.75rem;
    margin-block: -0.625rem;
  }
}
</style>
