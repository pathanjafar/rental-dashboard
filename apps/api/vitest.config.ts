import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { defineConfig } from 'vitest/config'

// Tests run against the settings in .env.test — never .env — so they can only
// ever reach the throwaway rental_test database.
const testEnv = parseEnv(readFileSync(new URL('./.env.test', import.meta.url), 'utf8'))

export default defineConfig({
  test: {
    env: testEnv,
    include: ['test/**/*.test.ts'],
    globalSetup: ['./test/global-setup.ts'],
    // Every file shares one database and truncates it between tests.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
})
