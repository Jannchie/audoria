import type { MediaName } from './src/utils/breakpoints'
import presetIcons from '@unocss/preset-icons'
import { defineConfig, presetWind4 } from 'unocss'
import { MEDIA } from './src/utils/breakpoints'

interface IconSet {
  icons: Record<string, object>
}

// Jannchie Icons leave a wide margin on the 24 grid; crop it so glyphs read ~12%
// larger in the same box. The widest icon in use, stroke included, reaches 10.7
// units from the center, so a 21.5 box still fits. Icons that sit off-center and
// would be clipped get their own `left` in `nudge`.
function crop<T extends IconSet>(set: T, nudge: Record<string, number> = {}): T {
  const icons = { ...set.icons }
  for (const [name, left] of Object.entries(nudge)) {
    icons[name] = { ...icons[name], left }
  }
  return { ...set, icons, left: 1.25, top: 1.25, width: 21.5, height: 21.5 }
}

export default defineConfig({
  content: {
    pipeline: {
      // Composables pick icons for menus and toasts in plain .ts files.
      include: [/\.vue($|\?)/, /src[\\/](composables|utils)[\\/].*\.ts$/],
    },
  },
  safelist: [
    'i-simple-icons-neteasecloudmusic',
    'i-simple-icons-qq',
    'i-simple-icons-bilibili',
    'i-simple-icons-youtube',
    'i-jannchie-disc',
    'i-arcticons-migu',
    'i-arcticons-jamendo',
    'i-jannchie-globe',
    'i-jannchie-link',
  ],
  presets: [
    presetIcons({
      collections: {
        // Bold (2px) matches the weight of the Tabler set this replaced.
        // `sequence` carries its arrow out to x=23.
        'jannchie': () => import('@jannchie/iconify-json/bold.json')
          .then(m => crop(m.default, { sequence: 1.5 })),
        // Solid shapes, for transport controls: `i-jannchie-fill-play`.
        'jannchie-fill': () => import('@jannchie/iconify-json/fill-bold.json')
          .then(m => crop(m.default)),
      },
      extraProperties: {
        'display': 'inline-block',
        'vertical-align': 'middle',
      },
    }),
    presetWind4(),
  ],
  variants: [
    // `phone:sr-only`, `roomy:grid`: the widths named in src/utils/breakpoints.ts
    // as utility prefixes. The preset's own `md:` / `max-md:` end a hair away
    // from them (`calc(48rem - 0.1px)`), so a utility written with those would
    // disagree with the stylesheets about where a phone stops.
    (matcher) => {
      const name = Object.keys(MEDIA).find(key => matcher.startsWith(`${key}:`))
      if (!name) {
        return matcher
      }
      return {
        matcher: matcher.slice(name.length + 1),
        parent: `@media ${MEDIA[name as MediaName]}`,
      }
    },
  ],
  // No shortcuts: shared component classes (.btn, .input, .list-row, ...) are
  // plain CSS in src/styles/components.css. The tokens in src/style.css also
  // override the preset theme variables of the same name (--font-sans,
  // --font-mono, --radius-sm/md/lg), so `font-mono` or `rounded-md` already
  // follow the design.
})
