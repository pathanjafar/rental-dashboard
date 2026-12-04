import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import { assertSafeTestDatabase } from './safety'

/** Brings the test database up to the latest migration once, before any test file runs. */
export default function setup(): void {
  const apiRoot = fileURLToPath(new URL('..', import.meta.url))
  const testEnv = parseEnv(readFileSync(new URL('../.env.test', import.meta.url), 'utf8'))
  const databaseUrl = testEnv.DATABASE_URL
  assertSafeTestDatabase(databaseUrl)

  try {
    execSync('pnpm exec prisma migrate deploy', {
      cwd: apiRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    })
  } catch (err) {
    const output = (err as { stdout?: Buffer; stderr?: Buffer }).stderr?.toString() ?? ''
    throw new Error(
      `Could not migrate the test database. Is it running? Start it with "pnpm db:up" from the repository root.\n${output}`,
    )
  }
}
