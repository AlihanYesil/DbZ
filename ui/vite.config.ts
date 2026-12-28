import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: {
          codemirror: [
            '@codemirror/view',
            '@codemirror/state',
            '@codemirror/commands',
            '@codemirror/language',
            '@codemirror/lang-sql',
            '@codemirror/autocomplete',
            '@codemirror/search',
            '@lezer/highlight',
          ],
          formatter: ['sql-formatter'],
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
})
