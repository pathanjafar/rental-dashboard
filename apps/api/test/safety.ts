/**
 * The tests TRUNCATE every table. This guard makes it impossible for them to do
 * that to anything other than a local, explicitly-named test database — no
 * matter what DATABASE_URL has been set to.
 */
export function assertSafeTestDatabase(databaseUrl: string | undefined): asserts databaseUrl is string {
  if (!databaseUrl) throw new Error('DATABASE_URL is not set for tests (expected in apps/api/.env.test)')

  let url: URL
  try {
    url = new URL(databaseUrl)
  } catch {
    throw new Error('DATABASE_URL for tests is not a valid URL')
  }

  const database = url.pathname.replace(/^\//, '')
  const isLocal = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)

  if (!isLocal) {
    throw new Error(`Refusing to run tests: database host "${url.hostname}" is not local`)
  }
  if (!database.endsWith('_test')) {
    throw new Error(`Refusing to run tests: database "${database}" does not end in "_test"`)
  }
}
