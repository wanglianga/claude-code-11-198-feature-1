import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 纯静态构建：dist/ 可整体交给任意静态主机（Nginx / OSS / CDN）。
// 多入口（相对工程根，npm 脚本与 Docker 均在工程根执行 vite build）：
//   index.html       现场侧屏（本题修订对象，根路径 /）
//   side.html        现场侧屏的等价别名路径
//   publication.html 已冻结的主任务公开阅读目录（保留 0-1 交付验收）
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'es2020',
    sourcemap: false,
    rollupOptions: {
      input: {
        main: 'index.html',
        side: 'side.html',
        publication: 'publication.html',
      },
    },
  },
});
