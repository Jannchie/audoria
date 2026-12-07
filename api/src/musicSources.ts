export const musicDlSources = [
  'NeteaseMusicClient',
  'QQMusicClient',
  'KuwoMusicClient',
  'MiguMusicClient',
  'JamendoMusicClient',
] as const

export type MusicDlSource = (typeof musicDlSources)[number]

export const musicDlUrlSources = ['Bilibili', 'Youtube'] as const

export type MusicDlUrlSource = (typeof musicDlUrlSources)[number]

export function isMusicDlSource(value: string): value is MusicDlSource {
  return (musicDlSources as readonly string[]).includes(value)
}

export function isMusicDlUrlSource(value: string): value is MusicDlUrlSource {
  return (musicDlUrlSources as readonly string[]).includes(value)
}

/** A track's source: an app key (one of the above), any name, or a link to the page it came from. */
export const TRACK_SOURCE_MAX = 2048
export const TRACK_SOURCE_DESCRIPTION = 'Where the track came from: an app such as NeteaseMusicClient, any name, or a link (http/https) to its page'
