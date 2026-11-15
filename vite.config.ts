import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // 队友各自在自己机器上跑，不要 auto-open 抢浏览器。
    open: false,
  },
});
