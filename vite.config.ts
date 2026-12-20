import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { fileURLToPath } from 'node:url';
// SINGLE=1 で 1 ファイル版（index.html だけで動く）を出力
export default defineConfig({
  base: './',
  plugins: process.env.SINGLE ? [viteSingleFile()] : [],
  build: {
    outDir: process.env.SINGLE ? 'dist-single' : 'dist',
    chunkSizeWarningLimit: 2000,
    // 2 つのサービス：index.html（TOKYO SCHOOL ROUTE）と map.html（TOKYO SCHOOL MAP）。1 ファイル版は従来どおり index.html だけ
    rollupOptions: process.env.SINGLE ? undefined : { input: { index: fileURLToPath(new URL('./index.html', import.meta.url)), map: fileURLToPath(new URL('./map.html', import.meta.url)) } },
  },
});
