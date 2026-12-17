/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: "Levi's Ledger",
        short_name: "Levi's Ledger",
        description: 'Private family ledger and budget',
        id: '/',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        categories: ['finance'],
        background_color: '#ffffff',
        theme_color: '#166534',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      injectRegister: false,
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        // The OCR engine (about 7 MB) is not precached; the browser caches it on first use.
        globIgnores: ['ocr/**'],
        // Never cache API or auth responses; only the app shell.
        navigateFallbackDenylist: [/^\/auth/, /^\/rest/, /^\/storage/],
        runtimeCaching: [],
        // Phone notifications: show pushes and open the app when one is tapped (public/push-sw.js).
        importScripts: ['push-sw.js'],
      },
    }),
  ],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.ts'],
    fileParallelism: false,   // API tests share one local database (and its single Levi account)
  },
})
