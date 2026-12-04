import { existsSync } from 'node:fs'
import { defineConfig } from 'prisma/config'

// The Prisma CLI does not read .env by itself. Load it only when DATABASE_URL was
// not supplied by the caller, so the test runner can point migrations at the test
// database without this file overriding it.
if (!process.env.DATABASE_URL && existsSync('.env')) {
  process.loadEnvFile('.env')
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env.DATABASE_URL,
  },
})
