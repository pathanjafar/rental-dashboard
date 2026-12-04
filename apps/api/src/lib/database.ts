import type { ConnectionOptions } from 'node:tls'
import { env } from '../config/env'

/**
 * URL parameters that only some tools understand. The Prisma CLI (migrations)
 * reads `sslmode` and `schema` from DATABASE_URL; the `pg` driver the app runs on
 * would read `sslmode=require` as "verify the certificate fully", which fails
 * against poolers such as Supabase's. So the app removes them and sets TLS from
 * DATABASE_SSL instead.
 */
const CLI_ONLY_PARAMS = ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'sslaccept', 'uselibpqcompat', 'schema']

export interface DatabaseTarget {
  host: string
  port: number
  user: string
  password: string
  database: string
  /** PostgreSQL schema the app's tables live in. */
  schema: string
}

export function parseDatabaseUrl(url: string): DatabaseTarget {
  const u = new URL(url)
  if (u.protocol !== 'postgresql:' && u.protocol !== 'postgres:') throw new Error('DATABASE_URL must be a postgresql:// URL')
  return {
    host: decodeURIComponent(u.hostname),
    port: u.port ? Number(u.port) : 5432,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')) || 'postgres',
    schema: u.searchParams.get('schema') || 'public',
  }
}

/** DATABASE_URL without the parameters meant for the Prisma CLI. */
export function driverConnectionString(url: string = env.DATABASE_URL): string {
  const u = new URL(url)
  for (const param of CLI_ONLY_PARAMS) u.searchParams.delete(param)
  return u.toString()
}

/** TLS settings for the `pg` driver, from DATABASE_SSL. */
export function driverSsl(mode = env.DATABASE_SSL, ca = env.DATABASE_CA_CERT): false | ConnectionOptions {
  switch (mode) {
    case 'disable':
      return false
    case 'require':
      // Encrypted, but the certificate is not checked (like libpq's sslmode=require).
      return { rejectUnauthorized: false }
    case 'verify':
      return { rejectUnauthorized: true, ca }
  }
}
