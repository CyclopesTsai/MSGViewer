import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    // 與 App 相同：msgreader 的 iconv-lite 改走平台 TextDecoder
    alias: { 'iconv-lite': fileURLToPath(new URL('./src/core/iconvShim.ts', import.meta.url)) },
  },
  test: {
    include: ['test/**/*.test.ts'],
    server: { deps: { inline: ['@kenjiuno/msgreader'] } },
  },
});
