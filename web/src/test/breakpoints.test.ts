import { describe, expect, it } from 'vitest'
import { expandCustomMedia, MEDIA } from '../utils/breakpoints'

describe('shell breakpoints', () => {
  it('leaves no width between a phone and the wide shell', () => {
    expect(MEDIA.phone).toBe('(max-width: 767.98px)')
    expect(MEDIA.wide).toBe('(min-width: 768px)')
  })

  it('ends the rail where the full sidebar begins', () => {
    expect(MEDIA.rail).toBe('(min-width: 768px) and (max-width: 1023.98px)')
    expect(MEDIA.full).toBe('(min-width: 1024px)')
  })

  it('leaves no width between a compact page and a roomy one', () => {
    expect(MEDIA.compact).toBe('(max-width: 639.98px)')
    expect(MEDIA.roomy).toBe('(min-width: 640px)')
  })

  it('ends a narrow page just under 480px', () => {
    expect(MEDIA.narrow).toBe('(max-width: 479.98px)')
  })
})

describe('expanding media names', () => {
  it('replaces a name with its query', () => {
    expect(expandCustomMedia('(--wide)')).toBe(MEDIA.wide)
    expect(expandCustomMedia('(--rail)')).toBe(MEDIA.rail)
    expect(expandCustomMedia('(--compact)')).toBe(MEDIA.compact)
  })

  it('replaces every name in a list and keeps the rest', () => {
    expect(expandCustomMedia('(--phone), print and (--full)'))
      .toBe(`${MEDIA.phone}, print and ${MEDIA.full}`)
  })

  it('leaves ordinary queries alone', () => {
    expect(expandCustomMedia('(min-width: 640px)')).toBe('(min-width: 640px)')
    expect(expandCustomMedia('(prefers-reduced-motion: reduce)')).toBe('(prefers-reduced-motion: reduce)')
  })

  it('refuses a name it does not know', () => {
    expect(() => expandCustomMedia('(--tablet)')).toThrow('--tablet')
  })
})
