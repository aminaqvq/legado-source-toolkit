import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  root: 'web',
  base: '/',
  build: {
    outDir: '../dist-web',
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.LST_E2E_WEB_PORT ?? 5173),
    proxy: {
      // All /api/* requests go to Fastify backend on port 5178.
      // Vite's own module requests (/@vite/, /@react-refresh, /main.tsx, etc.)
      // are not matched because they don't start with /api.
      '/api': {
        target: `http://127.0.0.1:${process.env.API_PORT ?? '5178'}`,
        changeOrigin: true,
      },
    },
  },
});
