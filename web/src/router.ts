import { h, nextTick } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import { useAppScroll } from './composables/useAppScroll'
import { authStatus, GUEST_RESTRICTED_PATHS } from './composables/useAuth'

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
      component: { render: () => h('div') },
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
    },
    {
      path: '/import',
      name: 'import',
      component: () => import('./pages/ImportPage.vue'),
    },
    {
      path: '/parse',
      name: 'parse',
      component: () => import('./pages/ParsePage.vue'),
    },
    {
      path: '/player',
      name: 'player',
      component: () => import('./pages/PlayerPage.vue'),
    },
    {
      path: '/lyrics-editor/:id',
      name: 'lyrics-editor',
      component: () => import('./pages/LyricsEditorPage.vue'),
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

router.beforeEach((to, from) => {
  if (scroller.value && from.matched.length > 0) {
    scrollPositions.set(from.fullPath, scroller.value.scrollTop)
  }
  if (authStatus.value === 'guest' && GUEST_RESTRICTED_PATHS.some(path => to.path.startsWith(path))) {
    return '/library'
  }
  if (authStatus.value === 'authenticated' && to.path === '/login') {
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
