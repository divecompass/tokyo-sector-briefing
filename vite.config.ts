import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
// SINGLE=1 で 1 ファイル版（index.html だけで動く）を出力
export default defineConfig({
  base: './',
  plugins: process.env.SINGLE ? [viteSingleFile()] : [],
  build: { outDir: process.env.SINGLE ? 'dist-single' : 'dist', chunkSizeWarningLimit: 2000 },
});
