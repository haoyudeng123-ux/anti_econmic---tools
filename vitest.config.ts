import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@anti-economic/core': path.resolve(rootDir, 'packages/core/src/index.ts'),
      '@anti-economic/storage-node': path.resolve(rootDir, 'packages/storage-node/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: [
      'packages/**/tests/**/*.test.ts',
      'apps/**/tests/**/*.test.{ts,tsx}',
    ],
  },
});
