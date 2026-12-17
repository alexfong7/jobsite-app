import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { writeFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { BRAND, brandCss, brandIconSvg } from '../../packages/shared/src/brand';

const API = process.env.API_ORIGIN || 'http://127.0.0.1:8787';
// DEVICE=1: serve on the local network over HTTPS (self-signed) so real phones can test camera
// capture, offline storage and the installable app. Development only; see docs/device-testing.md.
const DEVICE = process.env.DEVICE === '1';

export default defineConfig({
  plugins: [
    react(),
    ...(DEVICE ? [basicSsl({ name: 'jobsite-local-test' })] : []),
    {
      name: 'brand',
      // 'pre' so the brand CSS is in place before Vite processes inline styles.
      transformIndexHtml: {
        order: 'pre' as const,
        handler: (html: string) => html.replaceAll('__APP_NAME__', BRAND.name).replace('__THEME__', BRAND.colors.sidebar).replace('__BRAND_CSS__', brandCss()),
      },
      // The SVG icon is drawn from the brand colours on every start and build.
      configResolved: (cfg: { root: string }) => { writeFileSync(`${cfg.root}/public/icon.svg`, brandIconSvg()); },
    },
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false, // registered in src/main.tsx
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: BRAND.name,
        short_name: BRAND.shortName,
        description: BRAND.tagline,
        theme_color: BRAND.colors.sidebar,
        background_color: '#efefec',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // The app shell works offline; API calls and signed file links always go to the network.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/files\//],
      },
      devOptions: { enabled: false },
    }),
  ],
  server: { port: 5173, host: DEVICE ? '0.0.0.0' : 'localhost', proxy: { '/api': API, '/files': API } },
  preview: { port: 4173, proxy: { '/api': API, '/files': API } },
});
