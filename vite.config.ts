/// <reference types="vitest/config" />
import { execSync } from 'node:child_process'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

/**
 * alphaTab draws a "rendered by alphaTab" line under every score, with no setting to turn it off.
 * BePro lays out its own pages, so that step is skipped (alphaTab is credited in Settings → About).
 */
const hideAlphaTabAnnotation = {
  name: 'bepro-hide-alphatab-annotation',
  transform(code: string, id: string) {
    if (!id.includes('@coderline/alphatab') || !code.includes('rendered by alphaTab')) return null
    return { code: code.replace('_layoutAndRenderAnnotation(y) {', '_layoutAndRenderAnnotation(y) { return y;'), map: null }
  },
}

/** The version shown in Settings: the commit it was built from and the build date. */
function appVersion() {
  const date = new Date().toISOString().slice(0, 10)
  try {
    return `${execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()} · ${date}`
  } catch {
    return `dev · ${date}`
  }
}

export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(appVersion()) },
  plugins: [
    hideAlphaTabAnnotation,
    react(),
    VitePWA({
      // The app decides when a new version takes over (see UpdatePrompt): not in the middle of work.
      registerType: 'prompt',
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'BossBePro',
        short_name: 'BossBePro',
        description: 'String instrument practice & score notebook',
        theme_color: '#ffffff',
        background_color: '#ececec',
        display: 'standalone',
        start_url: '.',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // CJK font files are large and split by unicode-range: cache them on first use instead of precaching all.
        globPatterns: ['**/*.{js,css,html,svg,png,webp}', '**/carlito-*.woff2', '**/lexend-exa-*.woff2', '**/kaushan-script-latin-400*.woff2', 'alphatab/font/Bravura.woff2', 'alphatab/soundfont/sonivox.sf2', 'assets/alphaTab.*.mjs'],
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.includes('noto-sans-tc'),
            handler: 'CacheFirst',
            options: { cacheName: 'fonts-cjk', expiration: { maxEntries: 400 } },
          },
        ],
      },
    }),
  ],
  // Pre-bundling would move alphaTab away from its worker files (resolved relative to the module) in dev.
  optimizeDeps: { exclude: ['@coderline/alphatab'] },
  test: {
    environment: 'node',
  },
})
