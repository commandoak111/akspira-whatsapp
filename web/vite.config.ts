import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': 'http://localhost:4174' } },
  build: {
    // Vendor chunk caches across app deploys on slow mobile data; the app
    // chunk stays the only thing re-downloaded when UI changes.
    rollupOptions: { output: { manualChunks: { react: ['react', 'react-dom'] } } },
  },
});
