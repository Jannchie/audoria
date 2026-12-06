import type { AppFeature } from './composables/useAppConfig'
import { nextTick } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import { isFeatureOn } from './composables/useAppConfig'
import { useAppScroll } from './composables/useAppScroll'
import { authStatus, whenAuthResolved } from './composables/useAuth'
import LoginPage from './pages/LoginPage.vue'

// A route says how the app shell should stand around its page; App.vue and
// the player bar read this instead of matching on paths.
declare module 'vue-router' {
  interface RouteMeta {
    /**
     * How the shell frames the page. Left out: the page scrolls inside the panel.
     * - `bleed`: the page fills the panel, scrolls on its own and, on a phone,
     *   paints under the status bar.
     * - `bare`: no shell around the page at all.
     */
    shell?: 'default' | 'bleed' | 'bare'
    /**
     * When the player bar (with the tabs under it on a phone) is shown. Left
     * out: always.
     * - `wide-only`: in the wide shell; on a phone the page has its own controls.
     * - `never`: the page brings its own controls at every width.
     */
    bottomBar?: 'always' | 'wide-only' | 'never'
    /**
     * The page is the player bar opened up: the bar's expand key closes it,
     * and the document gives up overscroll to the page's own gestures.
     */
    expandedPlayer?: boolean
    /**
     * The page changes the library (adding music, editing lyrics), which a
     * guest cannot do: a guest is sent to the library instead, and the shell
     * leaves the page out of its navigation.
     */
    requiresAccount?: boolean
    /**
     * The page belongs to a feature the deployment may leave out (the desktop
     * app has no Explore): where it is off, the page is unreachable and the
     * shell leaves it out of its navigation.
     */
    feature?: AppFeature
  }
}

// Pages scroll inside the shell's panel, not with the window, so positions
// are kept and put back by hand: where each address was left, or the top.
const scrollPositions = new Map<string, number>()

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      redirect: '/library',
    },
    {
      path: '/login',
      name: 'login',
      // Imported eagerly: it can be the first thing on screen.
      component: LoginPage,
      meta: { shell: 'bare' },
    },
    {
      path: '/library',
      name: 'library',
      component: () => import('./pages/LibraryPage.vue'),
    },
    {
      path: '/playlists',
      name: 'playlists',
      component: () => import('./pages/PlaylistListPage.vue'),
    },
    {
      path: '/playlists/:id',
      name: 'playlist-detail',
      component: () => import('./pages/PlaylistDetailPage.vue'),
    },
    {
      path: '/upload',
      name: 'upload',
      component: () => import('./pages/UploadPage.vue'),
      meta: { requiresAccount: true },
    },
    {
      path: '/import',
      name: 'import',
      component: () => import('./pages/ImportPage.vue'),
      meta: { requiresAccount: true, feature: 'explore' },
    },
    {
      path: '/parse',
      name: 'parse',
      component: () => import('./pages/ParsePage.vue'),
      meta: { requiresAccount: true, feature: 'explore' },
    },
    {
      path: '/player',
      name: 'player',
      component: () => import('./pages/PlayerPage.vue'),
      meta: { shell: 'bleed', bottomBar: 'wide-only', expandedPlayer: true },
    },
    {
      path: '/lyrics-editor/:id',
      name: 'lyrics-editor',
      component: () => import('./pages/LyricsEditorPage.vue'),
      meta: { shell: 'bleed', bottomBar: 'never', requiresAccount: true },
    },
    {
      path: '/score-editor/:id/:scoreId',
      name: 'score-editor',
      component: () => import('./pages/ScoreEditorPage.vue'),
      meta: { shell: 'bleed', bottomBar: 'never', requiresAccount: true },
    },
    // The statistics page is hidden for now; StatsPage.vue is kept to bring it back.
    {
      path: '/stats',
      redirect: '/library',
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('./pages/SettingsPage.vue'),
    },
  ],
})

const { scroller } = useAppScroll()

router.beforeEach(async (to, from) => {
  if (scroller.value && from.matched.length > 0) {
    scrollPositions.set(from.fullPath, scroller.value.scrollTop)
  }
  if (to.meta.requiresAccount) {
    // Opened straight from a link, the page is asked for before the auth check
    // (App.vue starts it) has come back. Only these pages wait for it: every
    // other one keeps loading alongside the check.
    await whenAuthResolved()
    if (authStatus.value === 'guest') {
      return '/library'
    }
  }
  if (to.meta.feature && !await isFeatureOn(to.meta.feature)) {
    return '/library'
  }
  if (authStatus.value === 'authenticated' && to.name === 'login') {
    return '/library'
  }
})

router.afterEach((to, from) => {
  if (to.fullPath === from.fullPath) {
    return
  }
  void nextTick(() => {
    scroller.value?.scrollTo({ top: scrollPositions.get(to.fullPath) ?? 0 })
  })
})

export default router
