// @ts-check
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const apiPort = process.env.API_PORT ?? '3001';

export default defineConfig({
  plugins: [vue()],
  server: {
    proxy: {
      '/api': `http://localhost:${apiPort}`,
    },
  },
});
