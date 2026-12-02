<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'
import AudoriaLogo from './components/AudoriaLogo.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'
import ContextMenu from './components/ContextMenu.vue'
import DesktopUpdateButton from './components/DesktopUpdateButton.vue'
import InputPromptDialog from './components/InputPromptDialog.vue'
import PlayerBar from './components/PlayerBar.vue'
import PlaylistCover from './components/PlaylistCover.vue'
import QueueDrawer from './components/QueueDrawer.vue'
import ShortcutHelpDialog from './components/ShortcutHelpDialog.vue'
import ToastHost from './components/ToastHost.vue'
import { useFeatures } from './composables/useAppConfig'
import { useAppScroll } from './composables/useAppScroll'
import { useInputPrompt } from './composables/useInputPrompt'
import { useKeyboardDetect } from './composables/useKeyboardDetect'
import { useKeyboardShortcuts } from './composables/useKeyboardShortcuts'
import { useCreatePlaylist, usePlaylistsQuery } from './composables/usePlaylists'
import { useReloadOnLibraryChanges } from './composables/useSync'
import { useTitleBarOverlay } from './composables/useTitleBarOverlay'
import { MEDIA } from './utils/breakpoints'

interface NavItem {
  name: string
  path: string
  icon: string
}

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const { status, isGuest, check } = useAuth()
const features = useFeatures()
const { visible: hasTitleBarOverlay } = useTitleBarOverlay()
// On a desktop that syncs, what the server sent shows up without a reload.
useReloadOnLibraryChanges()
const { scroller } = useAppScroll()

// The panel the pages scroll in, shared so the router can restore positions.
function setScroller(element: Element | ComponentPublicInstance | null): void {
  scroller.value = element instanceof HTMLElement ? element : null
}

onMounted(() => {
  check()
})

useKeyboardShortcuts()
useMediaSession()
const { isKeyboardOpen } = useKeyboardDetect()

const authReady = computed(() => status.value !== 'loading')

// A guest is not shown the way to a page the router would turn them away
// from. The route says which ones those are (meta.requiresAccount).
function withoutRestricted(items: NavItem[]): NavItem[] {
  return items.filter((item) => {
    const { requiresAccount, feature } = router.resolve(item.path).meta
    return !(requiresAccount && isGuest.value) && !(feature && !features.isOn(feature))
  })
}

// Labels are computed so they follow runtime locale changes.
const sidebarNavItems = computed(() => withoutRestricted([
  { name: t('nav.library'), path: '/library', icon: 'i-jannchie-library' },
  { name: t('nav.playlists'), path: '/playlists', icon: 'i-jannchie-list-music' },
  { name: t('nav.explore'), path: '/import', icon: 'i-jannchie-compass' },
  { name: t('nav.parse'), path: '/parse', icon: 'i-jannchie-link' },
  { name: t('nav.upload'), path: '/upload', icon: 'i-jannchie-cloud-upload' },
  { name: t('nav.player'), path: '/player', icon: 'i-jannchie-audio-lines' },
]))

const loginNavItem = computed<NavItem>(() => ({ name: t('nav.login'), path: '/login', icon: 'i-jannchie-login' }))

// Pinned to the foot of the sidebar.
const sidebarFooterItems = computed(() => [
  { name: t('nav.settings'), path: '/settings', icon: 'i-jannchie-settings' },
  ...(isGuest.value ? [loginNavItem.value] : []),
])

// A phone has room for the places you go, not for the ways to add music.
const tabItems = computed(() => [
  ...withoutRestricted([
    { name: t('nav.library'), path: '/library', icon: 'i-jannchie-library' },
    { name: t('nav.playlists'), path: '/playlists', icon: 'i-jannchie-list-music' },
    // Explore leads to the other ways of adding music; without it, Upload does.
    features.isOn('explore')
      ? { name: t('nav.explore'), path: '/import', icon: 'i-jannchie-compass' }
      : { name: t('nav.upload'), path: '/upload', icon: 'i-jannchie-cloud-upload' },
    { name: t('nav.settings'), path: '/settings', icon: 'i-jannchie-settings' },
  ]),
  ...(isGuest.value ? [loginNavItem.value] : []),
])

const currentPath = computed(() => route.path)
// The shell's shape comes from the route's meta (declared in router.ts), so a
// page says once how it wants to be framed.
const shellFrame = computed(() => route.meta.shell ?? 'default')
// Pages that fill the panel and bring their own playback controls.
const isFullBleedPage = computed(() => shellFrame.value === 'bleed')
const isBarePage = computed(() => shellFrame.value === 'bare')
// In the wide shell the player page keeps the player bar where every other page has
// it, so opening the player moves nothing; a phone gets its full-screen controls.
const isWideShell = useMediaQuery(MEDIA.wide)
const hidesBottom = computed(() => {
  const bottomBar = route.meta.bottomBar ?? 'always'
  return bottomBar === 'never' || (bottomBar === 'wide-only' && !isWideShell.value)
})

function isSection(path: string): boolean {
  return currentPath.value === path || currentPath.value.startsWith(`${path}/`)
}

// In the sidebar an open playlist is marked on its own row, not on "Playlists".
function isSidebarCurrent(path: string): boolean {
  return path === '/playlists' ? currentPath.value === path : isSection(path)
}

// ---- Playlists in the sidebar ----
const { data: playlists } = usePlaylistsQuery()
const createPlaylistMutation = useCreatePlaylist()
const { prompt } = useInputPrompt()

function playlistPath(id: string): string {
  return `/playlists/${id}`
}

async function createPlaylist(): Promise<void> {
  const name = await prompt({
    title: t('playlist.newPlaylist'),
    placeholder: t('playlist.newPlaylist'),
    confirmLabel: t('common.actions.save'),
  })
  if (!name) {
    return
  }
  try {
    const playlist = await createPlaylistMutation.mutateAsync({ name })
    await router.push(playlistPath(playlist.id))
  }
  catch {
    useToast().show({ message: t('playlist.createFailed'), tone: 'danger', icon: 'i-jannchie-alert-circle' })
  }
}

// ---- Labels for the icon-only sidebar ----
// One floating label, placed by hand: the playlist list scrolls, so a label
// drawn inside an item would be clipped.
const isRail = useMediaQuery(MEDIA.rail)
const railTip = ref<{ text: string, top: number } | null>(null)

function showRailTip(event: Event, text: string): void {
  if (!isRail.value || !(event.currentTarget instanceof HTMLElement)) {
    return
  }
  const rect = event.currentTarget.getBoundingClientRect()
  railTip.value = { text, top: rect.top + rect.height / 2 }
}

function hideRailTip(): void {
  railTip.value = null
}

watch([isRail, currentPath], hideRailTip)

watchEffect(() => {
  document.documentElement.classList.toggle('player-page-open', route.meta.expandedPlayer === true)
})
</script>

<template>
  <!-- Auth loading -->
  <div
    v-if="!authReady"
    class="auth-loading"
  >
    <span
      class="i-jannchie-loading-spinner"
      aria-hidden="true"
    />
  </div>

  <!-- The desktop window's title bar: an empty strip along the top edge to
       drag the window by, left of the window controls drawn over the page. -->
  <div
    v-if="hasTitleBarOverlay"
    class="titlebar-drag"
    aria-hidden="true"
  />
  <DesktopUpdateButton v-if="hasTitleBarOverlay" />

  <!-- A bare page (login) stands in place of the shell. -->
  <RouterView v-else-if="isBarePage" />

  <!-- App shell. Hidden rather than unmounted behind a bare page so the
       PlayerBar's <audio> keeps playing. -->
  <div
    v-if="authReady"
    v-show="!isBarePage"
    class="shell"
    :class="{ 'shell--bleed': isFullBleedPage, 'shell--no-bottom': hidesBottom, 'shell--titlebar': hasTitleBarOverlay }"
  >
    <!-- Sidebar: full, an icon rail, or absent on a phone (see utils/breakpoints.ts). -->
    <aside class="sidebar">
      <RouterLink
        to="/"
        class="sidebar-brand"
        aria-label="Audoria"
      >
        <AudoriaLogo :size="20" />
        <span class="sidebar-brand__name">Audoria</span>
      </RouterLink>

      <nav class="sidebar-nav">
        <RouterLink
          v-for="item in sidebarNavItems"
          :key="item.path"
          class="nav-item"
          :class="{ 'is-active': isSidebarCurrent(item.path) }"
          :to="item.path"
          :aria-current="isSidebarCurrent(item.path) ? 'page' : undefined"
          :aria-label="item.name"
          @pointerenter="showRailTip($event, item.name)"
          @pointerleave="hideRailTip"
          @focus="showRailTip($event, item.name)"
          @blur="hideRailTip"
        >
          <span
            class="nav-item__icon"
            :class="item.icon"
            aria-hidden="true"
          />
          <span class="nav-item__label">{{ item.name }}</span>
        </RouterLink>
      </nav>

      <section class="sidebar-playlists">
        <div class="sidebar-group-head">
          <h2 class="group-label">
            {{ t('nav.playlists') }}
          </h2>
          <button
            v-if="!isGuest"
            type="button"
            class="icon-btn icon-btn--sm sidebar-add"
            :aria-label="t('playlist.newPlaylist')"
            :title="t('playlist.newPlaylist')"
            :disabled="createPlaylistMutation.isPending.value"
            @click="createPlaylist"
          >
            <span
              class="i-jannchie-plus"
              aria-hidden="true"
            />
          </button>
        </div>
        <div class="sidebar-playlist-list">
          <RouterLink
            v-for="playlist in playlists ?? []"
            :key="playlist.id"
            class="nav-item"
            :class="{ 'is-active': currentPath === playlistPath(playlist.id) }"
            :to="playlistPath(playlist.id)"
            :aria-current="currentPath === playlistPath(playlist.id) ? 'page' : undefined"
            :aria-label="playlist.name"
            @pointerenter="showRailTip($event, playlist.name)"
            @pointerleave="hideRailTip"
            @focus="showRailTip($event, playlist.name)"
            @blur="hideRailTip"
          >
            <PlaylistCover
              class="nav-item__cover"
              size="xs"
              :urls="playlist.previewCoverUrls"
              :thumbhashes="playlist.previewCoverThumbhashes"
            />
            <span class="nav-item__label">{{ playlist.name }}</span>
            <span class="nav-item__count">{{ playlist.trackCount }}</span>
          </RouterLink>
        </div>
      </section>

      <nav class="sidebar-nav sidebar-nav--footer">
        <RouterLink
          v-for="item in sidebarFooterItems"
          :key="item.path"
          class="nav-item"
          :class="{ 'is-active': isSection(item.path) }"
          :to="item.path"
          :aria-current="isSection(item.path) ? 'page' : undefined"
          :aria-label="item.name"
          @pointerenter="showRailTip($event, item.name)"
          @pointerleave="hideRailTip"
          @focus="showRailTip($event, item.name)"
          @blur="hideRailTip"
        >
          <span
            class="nav-item__icon"
            :class="item.icon"
            aria-hidden="true"
          />
          <span class="nav-item__label">{{ item.name }}</span>
        </RouterLink>
      </nav>

      <div
        v-if="railTip"
        class="rail-tip"
        :style="{ top: `${railTip.top}px` }"
        aria-hidden="true"
      >
        {{ railTip.text }}
      </div>
    </aside>

    <!-- The page: an inset panel that scrolls on its own. -->
    <main
      :ref="setScroller"
      class="shell-main"
    >
      <!-- A bare page is drawn outside the shell, never twice. -->
      <RouterView v-if="!isBarePage" />
    </main>

    <!-- Player bar across the window, and on a phone the tabs under it.
         Hidden where a page brings its own controls (lyrics editor, the player
         page on a phone) and while the keyboard is open;
         hidden rather than unmounted because the PlayerBar owns the <audio>. -->
    <div
      v-show="!hidesBottom && !isKeyboardOpen"
      class="shell-bottom"
    >
      <PlayerBar />
      <nav class="tabs">
        <RouterLink
          v-for="item in tabItems"
          :key="item.path"
          class="tab"
          :class="{ 'is-active': isSection(item.path) }"
          :to="item.path"
          :aria-current="isSection(item.path) ? 'page' : undefined"
        >
          <span class="tab__icon">
            <span
              :class="item.icon"
              aria-hidden="true"
            />
          </span>
          <span class="tab__label">{{ item.name }}</span>
        </RouterLink>
      </nav>
    </div>

    <!-- Global context menu singleton -->
    <ContextMenu />

    <!-- Global playback queue drawer -->
    <QueueDrawer />

    <!-- Global input prompt dialog -->
    <InputPromptDialog />

    <!-- Global confirmation dialog -->
    <ConfirmDialog />

    <!-- Keyboard shortcut reference ("?") -->
    <ShortcutHelpDialog />

    <!-- Transient feedback -->
    <ToastHost />
  </div>
</template>

<style scoped>
.auth-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100dvh;
  background: var(--bg);
  font-size: 1.25rem;
  color: var(--text-3);
}

/* ---- Shell: page above, player bar and tabs below; sidebar in the wide shell ---- */
.shell {
  display: grid;
  grid-template:
    'main' minmax(0, 1fr)
    'bottom' auto / minmax(0, 1fr);
  height: 100dvh;
  padding-top: env(safe-area-inset-top, 0px);
  overflow: hidden;
  /* On a phone the page reaches the status bar, so the strip above it matches. */
  background: var(--surface);
}

/* A full-bleed page paints under the status bar itself. */
.shell--bleed {
  padding-top: 0;
}

.shell-main {
  grid-area: main;
  min-width: 0;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  background: var(--surface);
}

.shell--bleed .shell-main {
  overflow: hidden;
}

/* On a phone the player and the tabs are one sheet: one fill, no line
   between them, rounded where it meets the page. */
.shell-bottom {
  grid-area: bottom;
  min-width: 0;
  border-radius: 14px 14px 0 0;
  background: var(--pop);
}

@media (--wide) {
  .shell,
  .shell--bleed {
    grid-template:
      'side main' minmax(0, 1fr)
      'bottom bottom' auto / var(--sidebar-rail-w) minmax(0, 1fr);
    padding-top: env(safe-area-inset-top, 0px);
    background: var(--bg);
  }

  .shell-main {
    margin: 0.5rem 0.5rem 0 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
  }

  .shell-bottom {
    border-radius: 0;
    background: var(--bg);
  }

  /* Without the player bar the panel keeps its distance from the window edge. */
  .shell--no-bottom .shell-main {
    margin-bottom: 0.5rem;
  }
}

@media (--full) {
  .shell,
  .shell--bleed {
    grid-template-columns: var(--sidebar-w) minmax(0, 1fr);
  }
}

/* ---- Sidebar ---- */
.sidebar {
  display: none;
}

@media (--wide) {
  .sidebar {
    grid-area: side;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    min-height: 0;
    padding: 0.5rem 0.5rem 0;
  }
}

.sidebar-brand {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  height: 2.5rem;
  border-radius: var(--radius-md);
  color: var(--text);
  text-decoration: none;
}

.sidebar-brand__name {
  display: none;
  font-size: 0.9375rem;
  font-weight: 500;
  letter-spacing: -0.015em;
}

.sidebar-nav {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  gap: 1px;
}

/* The foot of the sidebar lines up with the panel's bottom edge. */
.sidebar-nav--footer {
  margin-top: auto;
}

/* A row of the sidebar. The current one is a filled block. */
.nav-item {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.625rem;
  height: 2.25rem;
  padding: 0;
  border-radius: var(--radius-md);
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--text-2);
  text-decoration: none;
  white-space: nowrap;
  transition:
    background-color var(--duration-fast) var(--ease),
    color var(--duration-fast) var(--ease);
}

.nav-item:hover {
  background: var(--fill-hover);
  color: var(--text);
}

.nav-item.is-active {
  background: var(--fill-active);
  color: var(--text);
}

.nav-item:focus-visible {
  outline-offset: -2px;
}

.nav-item__icon {
  flex-shrink: 0;
  font-size: 1.125rem;
}

.nav-item__label,
.nav-item__count {
  display: none;
}

.nav-item__label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.nav-item__count {
  flex-shrink: 0;
  font-size: 0.75rem;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.sidebar-playlists {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  /* On the icon rail a line stands in for the group's label. */
  padding-top: 0.75rem;
  border-top: 1px solid var(--line);
}

.sidebar-group-head {
  display: none;
}

.sidebar-playlist-list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: none;
}

.sidebar-playlist-list .nav-item {
  flex-shrink: 0;
}

.sidebar-playlist-list .nav-item__label {
  font-weight: 400;
}

.rail-tip {
  position: fixed;
  left: calc(var(--sidebar-rail-w) - 0.25rem);
  z-index: 60;
  max-width: 16rem;
  padding: 0.25rem 0.5rem;
  overflow: hidden;
  border: 1px solid var(--line-2);
  border-radius: var(--radius-sm);
  background: var(--pop);
  box-shadow: var(--shadow-pop);
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
  transform: translateY(-50%);
}

@media (--full) {
  .sidebar-brand {
    justify-content: flex-start;
    padding: 0 0.625rem;
  }

  .sidebar-brand__name {
    display: block;
  }

  .nav-item {
    justify-content: flex-start;
    height: 2rem;
    padding: 0 0.625rem;
  }

  .nav-item__icon {
    font-size: 1rem;
  }

  .nav-item__label,
  .nav-item__count {
    display: block;
  }

  .sidebar-playlists {
    padding-top: 0;
    border-top: none;
  }

  .sidebar-group-head {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: space-between;
    height: 1.75rem;
    margin-bottom: 0.125rem;
    padding: 0 0.125rem 0 0.625rem;
  }

  .sidebar-playlist-list {
    scrollbar-width: thin;
  }
}

/* ---- Tabs: phone only ---- */
/* The phone's navigation, under the player on the same sheet. */
.tabs {
  display: flex;
  height: calc(3.5rem + env(safe-area-inset-bottom, 0px));
  padding: 0 0.5rem env(safe-area-inset-bottom, 0px);
}

@media (--wide) {
  .tabs {
    display: none;
  }
}

.tab {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.125rem;
  min-width: 0;
  color: var(--text-3);
  text-decoration: none;
  transition: color var(--duration-fast) var(--ease);
}

/* The current tab: its icon sits on a filled pill. */
.tab__icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 3.25rem;
  height: 1.75rem;
  border-radius: var(--radius-full);
  font-size: 1.25rem;
  transition: background-color var(--duration-base) var(--ease);
}

.tab__label {
  max-width: 100%;
  overflow: hidden;
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tab.is-active {
  color: var(--text);
}

.tab.is-active .tab__icon {
  background: var(--fill-active);
}

.tab:focus-visible {
  outline-offset: -4px;
}

/* ---- Desktop title bar (see useTitleBarOverlay) ---- */
.titlebar-drag {
  position: fixed;
  z-index: 0;
  top: 0;
  left: 0;
  width: env(titlebar-area-width, 100%);
  height: env(titlebar-area-height, 0px);
  -webkit-app-region: drag;
  app-region: drag;
}

/* The brand sits in the strip, level with the window controls, and stays a link. */
.shell--titlebar .sidebar-brand {
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

/* On a phone-width window the page starts below the strip, which keeps the
   app base colour that the window controls are drawn on. */
.shell--titlebar,
.shell--titlebar.shell--bleed {
  padding-top: env(titlebar-area-height, 0px);
  background: linear-gradient(var(--bg) env(titlebar-area-height, 0px), var(--surface) 0);
}

@media (--wide) {
  /* The sidebar starts at the top edge with the brand in the strip; the panel
     starts below the strip, clear of the window controls. */
  .shell--titlebar,
  .shell--titlebar.shell--bleed {
    padding-top: 0;
    background: var(--bg);
  }

  .shell--titlebar .sidebar {
    padding-top: 0;
  }

  .shell--titlebar .sidebar-brand {
    height: env(titlebar-area-height, 2.5rem);
  }

  .shell--titlebar .shell-main {
    margin-top: env(titlebar-area-height, 0.5rem);
  }
}
</style>
