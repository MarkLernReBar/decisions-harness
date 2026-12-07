import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // live.mjs serves the build at /surface/ and its assets under /surface/assets/.
  base: '/surface/',
  build: {target: 'es2024'},
});
