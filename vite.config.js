import { defineConfig } from 'vite';

// base './' -> funciona en la raíz del dominio o en una subcarpeta
export default defineConfig({
  base: './',
  build: { chunkSizeWarningLimit: 1500 },
});
