import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globals: true,
    // Tests deliberately stub global fetch to prove offline paths; restore it between files.
    restoreMocks: true,
  },
});
