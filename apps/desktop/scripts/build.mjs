// Bundles the desktop app into ./app/dist:
// - main.cjs, preload.cjs, selfcheck.cjs: CommonJS, as Electron's main process
//   and sandboxed preloads expect;
// - server.mjs: the embedded API, bundled from api/src/desktop.ts. It must be
//   ESM: the api's config module uses top-level await and import.meta.url.
// Native and binary-shipping packages stay external: they are installed flat
// into ./app/node_modules and unpacked from the asar archive at packaging time.
import { copyFile } from 'node:fs/promises'
import { build } from 'esbuild'

const external = [
  'electron',
  'better-sqlite3',
  'sharp',
  'onnxruntime-node',
  'ffmpeg-static',
  'ffprobe-static',
  // Reads the packaged app-update.yml relative to itself; kept as installed.
  'electron-updater',
  // Found through require.resolve to read its dictionary files.
  'kuromoji',
  // Only the cover mask loads it, and the desktop app leaves masks out.
  '@huggingface/transformers',
]

const common = {
  outdir: 'app/dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  external,
  // Workspace packages point their `source` condition at TypeScript sources,
  // so the bundle does not depend on them having been built.
  conditions: ['source'],
  logLevel: 'info',
}

await build({
  ...common,
  entryPoints: {
    main: 'src/main.ts',
    preload: 'src/preload.ts',
    titlebarPreload: 'src/titlebarPreload.ts',
    selfcheck: 'src/selfcheck.ts',
  },
  outExtension: { '.js': '.cjs' },
  format: 'cjs',
})

await build({
  ...common,
  entryPoints: { server: '../../api/src/desktop.ts' },
  outExtension: { '.js': '.mjs' },
  format: 'esm',
  // Keeps lazily imported modules (the cover mask, which pulls in the absent
  // @huggingface/transformers) in chunks of their own, loaded only when used.
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  // CommonJS dependencies bundled into ESM still call require() for Node's
  // built-ins, and some read __dirname.
  banner: {
    js: [
      `import { createRequire as __createRequire } from 'node:module'`,
      `import { fileURLToPath as __fileURLToPath } from 'node:url'`,
      `import { dirname as __dirnameOf } from 'node:path'`,
      `const require = __createRequire(import.meta.url)`,
      `const __filename = __fileURLToPath(import.meta.url)`,
      `const __dirname = __dirnameOf(__filename)`,
    ].join('\n'),
  },
})

// The title bar's page, loaded from next to the main process.
await copyFile('src/titlebar.html', 'app/dist/titlebar.html')
// The tray's icon; the window's comes from the executable.
await copyFile('build/icon.ico', 'app/dist/icon.ico')
