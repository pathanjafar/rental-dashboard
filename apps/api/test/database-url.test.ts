import { describe, expect, it } from 'vitest'
import { driverConnectionString, driverSsl, parseDatabaseUrl } from '../src/lib/database'

const SUPABASE = 'postgresql://postgres.abcdefghij:p%40ss%2Fword@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=require&schema=public'

describe('database connection settings', () => {
  it('reads the parts of a pooler URL, decoding the password', () => {
    expect(parseDatabaseUrl(SUPABASE)).toEqual({
      host: 'aws-0-ap-southeast-1.pooler.supabase.com',
      port: 5432,
      user: 'postgres.abcdefghij',
      password: 'p@ss/word',
      database: 'postgres',
      schema: 'public',
    })
    expect(parseDatabaseUrl('postgres://u@localhost/db')).toMatchObject({ port: 5432, password: '', schema: 'public' })
    expect(() => parseDatabaseUrl('mysql://u@h/db')).toThrow(/postgresql/)
  })

  it('hands the driver a URL without the settings meant for the Prisma CLI', () => {
    const url = driverConnectionString(SUPABASE)
    expect(url).not.toMatch(/sslmode|schema/)
    expect(url).toBe('postgresql://postgres.abcdefghij:p%40ss%2Fword@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres')
    expect(driverConnectionString('postgresql://u:p@h:5434/db?schema=public&application_name=rent')).toBe('postgresql://u:p@h:5434/db?application_name=rent')
  })

  it('turns DATABASE_SSL into driver TLS settings', () => {
    expect(driverSsl('disable', undefined)).toBe(false)
    expect(driverSsl('require', undefined)).toEqual({ rejectUnauthorized: false })
    expect(driverSsl('verify', 'PEM')).toEqual({ rejectUnauthorized: true, ca: 'PEM' })
  })
})
