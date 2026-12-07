import { describe, expect, it } from 'vitest'
import { getSourceDisplay, sourceLink } from '../utils/source'

describe('track sources', () => {
  it('shows an app by its own mark', () => {
    expect(getSourceDisplay('NeteaseMusicClient')).toMatchObject({ label: 'Netease', icon: 'i-simple-icons-neteasecloudmusic' })
    expect(getSourceDisplay('NeteaseMusicClient').href).toBeUndefined()
  })

  it('names a link by its site and keeps it to open', () => {
    expect(getSourceDisplay('https://www.example.com/a/b')).toMatchObject({ label: 'example.com', icon: 'i-jannchie-link', href: 'https://www.example.com/a/b' })
  })

  it('gives a link to a known service that service\'s mark', () => {
    expect(getSourceDisplay('https://www.bilibili.com/video/BV1xx411c7mD')).toMatchObject({ icon: 'i-simple-icons-bilibili', label: 'bilibili.com' })
    expect(getSourceDisplay('https://youtu.be/dQw4w9WgXcQ').icon).toBe('i-simple-icons-youtube')
    expect(getSourceDisplay('https://music.163.com/#/song?id=1').icon).toBe('i-simple-icons-neteasecloudmusic')
  })

  it('takes only web links as links', () => {
    expect(sourceLink('javascript:alert(1)')).toBeNull()
    expect(sourceLink('CD rip')).toBeNull()
    expect(getSourceDisplay('CD rip')).toMatchObject({ label: 'CD rip', icon: 'i-jannchie-globe' })
  })
})
