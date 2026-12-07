import type { MusicDlSource } from '../api/types.gen'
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

const appDisplays = {
  NeteaseMusicClient: { label: 'Netease', icon: 'i-simple-icons-neteasecloudmusic', accent: '#d43c33' },
  QQMusicClient: { label: 'QQ', icon: 'i-simple-icons-qq', accent: '#12b7f5' },
  KuwoMusicClient: { label: 'Kuwo', icon: 'i-jannchie-disc', accent: '#f59e0b' },
  MiguMusicClient: { label: 'Migu', icon: 'i-arcticons-migu', accent: '#60a5fa' },
  JamendoMusicClient: { label: 'Jamendo', icon: 'i-arcticons-jamendo', accent: '#f472b6' },
  Bilibili: { label: 'Bilibili', icon: 'i-simple-icons-bilibili', accent: NEUTRAL },
  Youtube: { label: 'YouTube', icon: 'i-simple-icons-youtube', accent: NEUTRAL },
} satisfies Record<MusicDlSource | 'Bilibili' | 'Youtube', Omit<SourceDisplay, 'href'>>

type AppKey = keyof typeof appDisplays

/** Hosts (and their subdomains) that belong to a known app. */
const appHosts: Array<[hosts: string[], app: AppKey]> = [
  [['music.163.com', '163cn.tv'], 'NeteaseMusicClient'],
  [['y.qq.com'], 'QQMusicClient'],
  [['kuwo.cn'], 'KuwoMusicClient'],
  [['migu.cn'], 'MiguMusicClient'],
  [['jamendo.com'], 'JamendoMusicClient'],
  [['bilibili.com', 'b23.tv'], 'Bilibili'],
  [['youtube.com', 'youtu.be'], 'Youtube'],
]

export function isKnownSource(value: string): value is MusicDlSource {
  return value in appDisplays && value !== 'Bilibili' && value !== 'Youtube'
}

/** The source as a web link, when it is one. */
export function sourceLink(source: string | null | undefined): URL | null {
  if (!source || !/^https?:\/\//i.test(source.trim())) {
    return null
  }
  try {
    return new URL(source.trim())
  }
  catch {
    return null
  }
}

function appOfHost(hostname: string): AppKey | undefined {
  return appHosts.find(([hosts]) => hosts.some(host => hostname === host || hostname.endsWith(`.${host}`)))?.[1]
}

export function getSourceDisplay(source: string | null | undefined): SourceDisplay {
  if (source && source in appDisplays) {
    return appDisplays[source as AppKey]
  }
  const link = sourceLink(source)
  if (link) {
    const app = appOfHost(link.hostname)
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
