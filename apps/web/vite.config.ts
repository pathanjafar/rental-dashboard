import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// The API is reached through the dev server's own origin (/api → localhost:4000).
// Same origin means the httpOnly, SameSite=Strict refresh cookie just works, and
// the browser never needs to know where the API really lives.
const API_TARGET = process.env.VITE_API_TARGET ?? 'http://localhost:4100'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: API_TARGET, changeOrigin: false } },
  },
  preview: {
    port: 5173,
    proxy: { '/api': { target: API_TARGET, changeOrigin: false } },
  },
  build: { sourcemap: false, chunkSizeWarningLimit: 900 },
  test: { environment: 'jsdom', include: ['test/**/*.test.{ts,tsx}'], globals: false },
})
