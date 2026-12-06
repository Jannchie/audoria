import type { Plugin } from 'vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { defaultClientConditions, defaultServerConditions, defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { expandCustomMedia } from './src/utils/breakpoints'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// The layout's breakpoints are named once, in src/utils/breakpoints.ts, and
// stylesheets refer to them as `@media (--wide)`. Browsers do not resolve such
// names, so they are expanded here. PostCSS sees every stylesheet Vite serves,
// scoped SFC blocks included, which is why this is not left to UnoCSS (its
// breakpoints only reach utility classes) or to a per-file `@custom-media`.
function breakpointNames(): Plugin {
  return {
    name: 'audoria:breakpoint-names',
    config: () => ({
      css: {
        postcss: {
          plugins: [{
            postcssPlugin: 'audoria-breakpoint-names',
            AtRule: {
              media(rule) {
                try {
                  rule.params = expandCustomMedia(rule.params)
                }
                catch (error) {
                  // Point at the rule in its source file, not at this config.
                  throw rule.error(error instanceof Error ? error.message : String(error))
                }
              },
            },
          }],
        },
      },
    }),
    // index.html picks the theme color by width.
    transformIndexHtml: html => html.replaceAll(
      /media="([^"]*)"/g,
      (_, query: string) => `media="${expandCustomMedia(query)}"`,
    ),
  }
}

// https://vitejs.dev/config/
export default defineConfig({
  envDir: '..',
  plugins: [
    vue(),
    UnoCSS(),
    breakpointNames(),
    Components({
      dirs: ['./src/components'],
      dts: './src/components.d.ts',
    }),
    AutoImport({
      imports: [
        'vue',
        '@vueuse/core',
      ],
      dirs: [
        './src/composables',
      ],
      dts: './src/auto-import.d.ts',
    }),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      includeAssets: ['audoria.svg'],
      manifest: {
        name: 'Audoria',
        short_name: 'Audoria',
        description: 'A modern music library and player',
        theme_color: '#161618',
        background_color: '#161618',
        display: 'standalone',
        orientation: 'portrait-primary',
        start_url: '/',
        scope: '/',
        icons: [
          // Standard PNG icons for Windows 11 / Edge compatibility
          { src: 'icon-48x48.png', sizes: '48x48', type: 'image/png', purpose: 'any' },
          { src: 'icon-72x72.png', sizes: '72x72', type: 'image/png', purpose: 'any' },
          { src: 'icon-96x96.png', sizes: '96x96', type: 'image/png', purpose: 'any' },
          { src: 'icon-128x128.png', sizes: '128x128', type: 'image/png', purpose: 'any' },
          { src: 'icon-144x144.png', sizes: '144x144', type: 'image/png', purpose: 'any' },
          { src: 'icon-150x150.png', sizes: '150x150', type: 'image/png', purpose: 'any' },
          { src: 'icon-152x152.png', sizes: '152x152', type: 'image/png', purpose: 'any' },
          { src: 'icon-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icon-256x256.png', sizes: '256x256', type: 'image/png', purpose: 'any' },
          { src: 'icon-384x384.png', sizes: '384x384', type: 'image/png', purpose: 'any' },
          { src: 'icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          // Maskable icons (solid background, content in safe zone)
          { src: 'icon-192x192.maskable.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: 'icon-512x512.maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          // Fallback SVG
          { src: 'audoria.svg', sizes: '512x512', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,json}'],
        // Sheet music is drawn by alphaTab, some 1.3 MB with its font, and loaded only when a
        // score is first opened (its own `alphatab` chunk, named in build below).
        // Precaching it would download it for everyone; it is cached when used instead.
        // alphaTab also emits a worker the player never starts (useWorkers is off).
        globIgnores: ['**/alphatab-*.js', '**/alphaTab.worker-*.js', '**/Bravura-*.woff2'],
        // Served by the server, not the SPA shell: the API (its reference page
        // included), and the MCP endpoint with the OAuth pages AI tools open.
        navigateFallbackDenylist: [/^\/api\//, /^\/oauth\//, /^\/\.well-known\//, /^\/mcp$/],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-stylesheets',
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-webfonts',
              expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
            },
          },
          {
            urlPattern: /\/assets\/(?:alphatab-.*\.js|Bravura-.*\.woff2)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'sheet-music',
              expiration: { maxEntries: 8 },
            },
          },
          {
            urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'images',
              expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
    // Workspace packages are bundled from their source, so the build never waits on theirs.
    conditions: ['source', 'onnxruntime-web-use-extern-wasm', ...defaultClientConditions],
  },
  ssr: {
    resolve: {
      conditions: ['source', ...defaultServerConditions],
    },
  },
  optimizeDeps: {
    // Pre-bundling would pick ONNX Runtime's build with the .wasm inlined.
    exclude: ['onnxruntime-web'],
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 8788,
    strictPort: true,
    proxy: {
      '/api/v1': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
    },
    allowedHosts: ['.trycloudflare.com'],
  },
  build: {
    chunkSizeWarningLimit: 800,
    rolldownOptions: {
      checks: {
        pluginTimings: false,
      },
      output: {
        // A fixed name, so the PWA rules above find alphaTab whichever files import it.
        codeSplitting: {
          groups: [{ name: 'alphatab', test: /[\\/]node_modules[\\/]@coderline[\\/]alphatab[\\/]/ }],
        },
      },
    },
  },
})
