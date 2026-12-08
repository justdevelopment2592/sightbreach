import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    port: 5173
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    target: 'es2020'
  }
});
