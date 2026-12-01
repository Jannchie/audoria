/**
 * The widths (CSS px) at which the layout changes shape. Everything that asks
 * "how wide is the window" goes through the names in `MEDIA`, so the numbers
 * are written once:
 * - JS: `useMediaQuery(MEDIA.wide)`
 * - CSS, in .css files and SFC style blocks alike: `@media (--wide) { ... }`
 * - Utility classes: `phone:sr-only` (uno.config.ts turns each name into a variant)
 * - index.html: `media="(--phone)"`
 * The `(--name)` form is expanded at build time by vite.config.ts.
 */
const BREAKPOINTS = {
  /** A button has room for its text beside its icon. */
  narrow: 480,
  /** A page's content has room for a second column. */
  compact: 640,
  /** The sidebar appears, as an icon rail, and the player bar becomes one row. */
  wide: 768,
  /** The sidebar shows its labels. */
  full: 1024,
} as const

function from(px: number): string {
  return `(min-width: ${px}px)`
}

// Widths can be fractional (browser zoom, display scaling), so "below 768" is
// not `max-width: 767px`: that leaves a gap where neither side matches. 0.02px
// is under any step a browser reports. The range form (`width < 768px`) would
// say this exactly, but matchMedia strings are not transpiled for older
// browsers the way built CSS is, and JS and CSS must agree to the pixel.
function below(px: number): string {
  return `(max-width: ${px - 0.02}px)`
}

export const MEDIA = {
  // ---- The shell ----
  /** A phone: no sidebar, tabs under a compact player bar. */
  phone: below(BREAKPOINTS.wide),
  /** The wide shell: sidebar beside the page, player bar across the window. */
  wide: from(BREAKPOINTS.wide),
  /** The wide shell while the sidebar is still an icon rail. */
  rail: `${from(BREAKPOINTS.wide)} and ${below(BREAKPOINTS.full)}`,
  /** The wide shell with the full sidebar. */
  full: from(BREAKPOINTS.full),

  // ---- A page's own content ----
  // These fall inside the phone shell: a large phone or a small window still
  // has room a narrow phone does not.
  /** Too narrow for a labelled button beside a title or a field: it is just its icon. */
  narrow: below(BREAKPOINTS.narrow),
  /** One column: details that a wider page shows beside the main thing are dropped or stacked. */
  compact: below(BREAKPOINTS.compact),
  /** Room for a second column; the complement of `compact`. */
  roomy: from(BREAKPOINTS.compact),
} as const

export type MediaName = keyof typeof MEDIA

/**
 * Replace each `(--name)` in a media query list with the query it stands for.
 * An unknown name throws rather than passing through: left alone it would be
 * an invalid query, which a browser drops without a word.
 */
export function expandCustomMedia(query: string): string {
  return query.replaceAll(/\(--([\w-]+)\)/g, (_, name: string) => {
    if (!Object.hasOwn(MEDIA, name)) {
      throw new Error(`Unknown media name "--${name}"; the known ones are ${Object.keys(MEDIA).map(key => `--${key}`).join(', ')}`)
    }
    return MEDIA[name as MediaName]
  })
}
