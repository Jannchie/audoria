import type { MusicDlSource, MusicDlUrlSource } from '../api/types.gen'
import { translate } from '../i18n'

// Where a track came from: an app it was fetched from (by its key), any name the user wrote, or a
// link to the page it came from. A link to a known service shows that service's mark.

export interface SourceDisplay {
  accent: string
  icon: string
  label: string
  /** The page the track came from, when the source is a link. */
  href?: string
}

const NEUTRAL = '#8e8e99'

/** Apps tracks are searched for and fetched from. */
const musicDlDisplays = {
  NeteaseMusicClient: { label: 'Netease', icon: 'i-simple-icons-neteasecloudmusic', accent: '#d43c33' },
  QQMusicClient: { label: 'QQ', icon: 'i-simple-icons-qq', accent: '#12b7f5' },
  KuwoMusicClient: { label: 'Kuwo', icon: 'i-jannchie-disc', accent: '#f59e0b' },
  MiguMusicClient: { label: 'Migu', icon: 'i-arcticons-migu', accent: '#60a5fa' },
  JamendoMusicClient: { label: 'Jamendo', icon: 'i-arcticons-jamendo', accent: '#f472b6' },
} satisfies Record<MusicDlSource, SourceDisplay>

/** Sites tracks are fetched from by a link to a video. */
const urlSourceDisplays = {
  Bilibili: { label: 'Bilibili', icon: 'i-simple-icons-bilibili', accent: NEUTRAL },
  Youtube: { label: 'YouTube', icon: 'i-simple-icons-youtube', accent: NEUTRAL },
} satisfies Record<MusicDlUrlSource, SourceDisplay>

const appDisplays: Record<SourceApp, SourceDisplay> = { ...musicDlDisplays, ...urlSourceDisplays }

export type SourceApp = MusicDlSource | MusicDlUrlSource

/** Every app a source can name, in the order they are offered. */
export const sourceApps = Object.keys(appDisplays) as SourceApp[]

/** The app each host (and its subdomains) belongs to. */
const appOfHostname: Record<string, SourceApp> = {
  'music.163.com': 'NeteaseMusicClient',
  '163cn.tv': 'NeteaseMusicClient',
  'y.qq.com': 'QQMusicClient',
  'kuwo.cn': 'KuwoMusicClient',
  'migu.cn': 'MiguMusicClient',
  'jamendo.com': 'JamendoMusicClient',
  'bilibili.com': 'Bilibili',
  'b23.tv': 'Bilibili',
  'youtube.com': 'Youtube',
  'youtu.be': 'Youtube',
}

export function isKnownSource(value: string): value is MusicDlSource {
  return value in musicDlDisplays
}

export function isUrlSource(value: string): value is MusicDlUrlSource {
  return value in urlSourceDisplays
}

/** The text as a web link, when it is one. */
export function sourceLink(text: string | null | undefined): URL | null {
  const trimmed = text?.trim()
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
    return null
  }
  try {
    return new URL(trimmed)
  }
  catch {
    return null
  }
}

/** The app a link points into, if it is a known one. */
export function appOfLink(link: URL): SourceApp | undefined {
  const labels = link.hostname.toLowerCase().split('.')
  for (let start = 0; start < labels.length - 1; start++) {
    const app = appOfHostname[labels.slice(start).join('.')]
    if (app) {
      return app
    }
  }
  return undefined
}

export function getSourceDisplay(source: string | null | undefined): SourceDisplay {
  if (source && source in appDisplays) {
    return appDisplays[source as SourceApp]
  }
  const link = sourceLink(source)
  if (link) {
    const app = appOfLink(link)
    return {
      ...(app ? appDisplays[app] : { icon: 'i-jannchie-link', accent: NEUTRAL }),
      label: link.hostname.replace(/^www\./, ''),
      href: link.href,
    }
  }
  return {
    accent: NEUTRAL,
    icon: 'i-jannchie-globe',
    label: source || translate('common.unknown'),
  }
}
