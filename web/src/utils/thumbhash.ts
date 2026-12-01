import { thumbHashToAverageRGBA, thumbHashToDataURL } from 'thumbhash'
import { toLightColor } from './colorPalette'

const dataUrlCache = new Map<string, string | null>()
const lightColorCache = new Map<string, string | undefined>()

export function thumbhashToDataUrl(value: string | null | undefined): string | null {
  if (!value) {
    return null
  }

  const cached = dataUrlCache.get(value)
  if (cached !== undefined) {
    return cached
  }

  try {
    const binary = atob(value)
    const hash = Uint8Array.from(binary, char => char.charCodeAt(0))
    const dataUrl = thumbHashToDataURL(hash)
    dataUrlCache.set(value, dataUrl)
    return dataUrl
  }
  catch {
    dataUrlCache.set(value, null)
    return null
  }
}

export function thumbhashPlaceholderStyle(value: string | null | undefined): Record<string, string> {
  const dataUrl = thumbhashToDataUrl(value)
  if (!dataUrl) {
    return {}
  }
  return {
    backgroundImage: `url("${dataUrl}")`,
    backgroundPosition: 'center',
    backgroundSize: 'cover',
  }
}

/**
 * A light colour for a cover, from its thumbhash alone — no image load, so it
 * is cheap enough to call per list row. Bind it as `--c` on the row.
 */
export function thumbhashLightColor(value: string | null | undefined): string | undefined {
  if (!value) {
    return undefined
  }
  if (lightColorCache.has(value)) {
    return lightColorCache.get(value)
  }
  let color: string | undefined
  try {
    const hash = Uint8Array.from(atob(value), char => char.charCodeAt(0))
    const { r, g, b } = thumbHashToAverageRGBA(hash)
    const hex = [r, g, b]
      .map(channel => Math.round(Math.max(0, Math.min(1, channel)) * 255).toString(16).padStart(2, '0'))
      .join('')
    color = toLightColor(`#${hex}`)
  }
  catch {
    color = undefined
  }
  lightColorCache.set(value, color)
  return color
}
