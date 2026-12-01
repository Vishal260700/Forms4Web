import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backendOrigin = process.env.FORMS4WEB_BACKEND_ORIGIN || 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [react()],
  optimizeDeps: { include: ['pdfjs-dist/legacy/build/pdf.mjs'] },
  server: {
    port: 4173,
    strictPort: true,
    proxy: { '/api': backendOrigin },
  },
  preview: {
    proxy: { '/api': backendOrigin },
  },
});
