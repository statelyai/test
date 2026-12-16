import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (file: string) =>
  fileURLToPath(new URL(`./src/${file}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@statelyai\/test$/, replacement: src('index.ts') },
      { find: /^@statelyai\/test\/(.*)$/, replacement: src('$1.ts') }
    ]
  },
  test: {
    globals: true,
    include: ['test/**/*.test.ts']
  }
});
