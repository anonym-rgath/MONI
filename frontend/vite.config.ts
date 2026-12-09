import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// Tests format numbers and dates with the default locale: pin it so CI and every machine agree (forked workers inherit the env).
if (process.env.VITEST) process.env.LC_ALL = 'en_US.UTF-8'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    sourcemap: false,
    assetsInlineLimit: 0, // the CSP (font-src 'self') allows no data: fonts
  },
  server: {
    // dev only: the manager runs over HTTPS with a self-signed certificate
    proxy: { '/api': { target: 'https://localhost:8443', secure: false } },
  },
  test: {
    exclude: ['e2e/**', 'node_modules/**'],
    environment: 'jsdom',
    pool: 'forks', // ICU reads the locale per process, so worker threads would not pick up LC_ALL
    setupFiles: ['./src/test/setup.ts'],
    css: false,
  },
})
