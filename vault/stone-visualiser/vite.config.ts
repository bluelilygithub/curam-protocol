import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Run with `npm run dev` (port 5179). `base` is where Vault will serve it from M3.
export default defineConfig({
  base: '/stone-visualiser/',
  plugins: [react()],
  server: { port: 5179, strictPort: true },
  build: { outDir: '../dist/stone-visualiser', emptyOutDir: true },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
} as never);
