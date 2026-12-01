// Bundles the main process and the self-check utility process into ./app/dist.
// Native and binary-shipping packages stay external: they are installed flat
// into ./app/node_modules and unpacked from the asar archive at packaging time.
import { build } from 'esbuild'

await build({
  entryPoints: {
    main: 'src/main.ts',
    selfcheck: 'src/selfcheck.ts',
  },
  outdir: 'app/dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: true,
  external: ['electron', 'better-sqlite3', 'sharp', 'onnxruntime-node', 'ffmpeg-static', 'ffprobe-static'],
  logLevel: 'info',
})
