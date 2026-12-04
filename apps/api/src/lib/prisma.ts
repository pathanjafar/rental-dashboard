import { PrismaPg } from '@prisma/adapter-pg'
import { env } from '../config/env'
import { Prisma, PrismaClient } from '../generated/prisma/client'
import { driverConnectionString, driverSsl, parseDatabaseUrl } from './database'

const schema = parseDatabaseUrl(env.DATABASE_URL).schema

export const prisma = new PrismaClient({
  adapter: new PrismaPg(
    {
      connectionString: driverConnectionString(),
      ssl: driverSsl(),
      max: env.DATABASE_POOL_MAX,
    },
    schema === 'public' ? undefined : { schema },
  ),
})

/** Either the root client or the client handed to a `$transaction` callback. */
export type Db = PrismaClient | Prisma.TransactionClient

export { Prisma }
