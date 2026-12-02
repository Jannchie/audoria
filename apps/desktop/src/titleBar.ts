import type { MenuItemConstructorOptions } from 'electron'
import type { DesktopMode } from './desktopConfig'
import type { UpdateState } from './updater'
import { app } from 'electron'

// What the title bar (titlebar.html) says and offers: the update status at its
// right, and the menu its brand opens. The texts live here, in the main
// process, since the title bar is the app's own and has no i18n of its own.

type Locale = 'en' | 'ja' | 'zh'

function locale(): Locale {
  const name = app.getLocale()
  return name.startsWith('zh') ? 'zh' : name.startsWith('ja') ? 'ja' : 'en'
}

export function localText<T>(texts: Record<Locale, T>): T {
  return texts[locale()]
}

const texts = {
  en: {
    checking: 'Checking for updates…',
    downloading: (version: string, percent: number) => `Downloading ${version} · ${percent}%`,
    restart: 'Restart to update',
    downloaded: (version: string) => `Version ${version} has been downloaded`,
    upToDate: 'Audoria is up to date',
    failed: 'Couldn’t check for updates',
    checkForUpdates: 'Check for updates',
    noUpdates: 'Development build: no updates',
    syncing: (origin: string) => `Syncing with ${origin}`,
    stopSyncing: 'Stop syncing',
    showing: (origin: string) => `Showing ${origin}`,
    useLocal: 'Use this computer’s library',
    connect: 'Connect to a server…',
    openFolder: 'Open library folder',
  },
  ja: {
    checking: 'アップデートを確認中…',
    downloading: (version: string, percent: number) => `${version} をダウンロード中 · ${percent}%`,
    restart: '再起動して更新',
    downloaded: (version: string) => `バージョン ${version} をダウンロードしました`,
    upToDate: '最新バージョンです',
    failed: 'アップデートを確認できませんでした',
    checkForUpdates: 'アップデートを確認',
    noUpdates: '開発版のため更新はありません',
    syncing: (origin: string) => `${origin} と同期中`,
    stopSyncing: '同期を解除',
    showing: (origin: string) => `${origin} を表示中`,
    useLocal: 'このコンピューターのライブラリを使う',
    connect: 'サーバーに接続…',
    openFolder: 'ライブラリのフォルダを開く',
  },
  zh: {
    checking: '正在检查更新…',
    downloading: (version: string, percent: number) => `正在下载 ${version} · ${percent}%`,
    restart: '重启以更新',
    downloaded: (version: string) => `新版本 ${version} 已下载`,
    upToDate: '已是最新版本',
    failed: '检查更新失败',
    checkForUpdates: '检查更新',
    noUpdates: '开发版不检查更新',
    syncing: (origin: string) => `正在与 ${origin} 同步`,
    stopSyncing: '停止同步',
    showing: (origin: string) => `正在显示 ${origin}`,
    useLocal: '改用本机曲库',
    connect: '连接服务器…',
    openFolder: '打开曲库文件夹',
  },
} satisfies Record<Locale, unknown>

/** What the title bar shows at its right: nothing, a status, or the restart button. */
export interface TitleBarStatus {
  text: string
  title?: string
  /** The restart button, rather than a status. */
  installable: boolean
}

export function titleBarStatus(state: UpdateState): TitleBarStatus | null {
  const text = localText(texts)
  switch (state.kind) {
    case 'checking': {
      return { text: text.checking, installable: false }
    }
    case 'downloading': {
      return { text: text.downloading(state.version, state.percent), installable: false }
    }
    case 'ready': {
      return { text: text.restart, title: text.downloaded(state.version), installable: true }
    }
    case 'up-to-date': {
      return { text: text.upToDate, installable: false }
    }
    case 'failed': {
      return { text: text.failed, installable: false }
    }
    default: {
      return null
    }
  }
}

export interface TitleBarMenuActions {
  checkForUpdates: () => void
  installUpdate: () => void
  useLocalLibrary: () => void
  openConnectSettings: () => void
  openLibraryFolder: () => void
}

/** The menu the title bar's brand opens: the version and updates, then where the library lives. */
export function titleBarMenu(mode: DesktopMode, update: UpdateState, actions: TitleBarMenuActions): MenuItemConstructorOptions[] {
  const text = localText(texts)
  const updateItem: MenuItemConstructorOptions = update.kind === 'unsupported'
    ? { label: text.noUpdates, enabled: false }
    : update.kind === 'ready'
      ? { label: text.restart, click: actions.installUpdate }
      : update.kind === 'checking' || update.kind === 'downloading'
        ? { label: titleBarStatus(update)!.text, enabled: false }
        : { label: text.checkForUpdates, click: actions.checkForUpdates }

  const library: MenuItemConstructorOptions[] = mode.mode === 'sync'
    ? [
        { label: text.syncing(mode.serverOrigin), enabled: false },
        { label: text.stopSyncing, click: actions.useLocalLibrary },
        { label: text.openFolder, click: actions.openLibraryFolder },
      ]
    : mode.mode === 'remote'
      ? [
          { label: text.showing(mode.serverOrigin), enabled: false },
          { label: text.useLocal, click: actions.useLocalLibrary },
        ]
      : [
          { label: text.connect, click: actions.openConnectSettings },
          { label: text.openFolder, click: actions.openLibraryFolder },
        ]

  return [
    { label: `Audoria ${app.getVersion()}`, enabled: false },
    updateItem,
    { type: 'separator' },
    ...library,
  ]
}
