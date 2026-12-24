import { isValidTimeZone } from '@rental/shared'
import { z } from 'zod'

/** A setting that may be absent or blank; blank means "not set". */
const optionalText = z
  .string()
  .optional()
  .transform((v) => (v?.trim() ? v.trim() : undefined))

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(0).max(65535).default(4100),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    JWT_ACCESS_SECRET: z
      .string()
      .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters')
      .refine((v) => !v.startsWith('replace-'), 'JWT_ACCESS_SECRET still holds the placeholder value'),
    ACCESS_TOKEN_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      ),
    COOKIE_SECURE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
    BUSINESS_TIMEZONE: z.string().default('Asia/Kolkata').refine(isValidTimeZone, 'Unknown timezone'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    /** Directory for uploaded agreements and receipts. Must be outside any web-served folder. */
    UPLOAD_DIR: z.string().min(1).default('uploads'),
    /** Built web app (apps/web/dist). When set, the API serves it at /. */
    WEB_DIST_DIR: z.string().min(1).optional(),
    /** Path to a Google service account key (JSON). Enables the Google Sheets mirror. Keep it out of the repository. */
    GOOGLE_SERVICE_ACCOUNT_KEY_FILE: optionalText,
    /** Private server-side JSON for hosts without a mounted secret file. */
    GOOGLE_SERVICE_ACCOUNT_JSON: optionalText,

    /**
     * Database TLS. `disable` for a local database; `require` encrypts without
     * checking the certificate; `verify` also checks it against DATABASE_CA_CERT
     * (PEM text, e.g. Supabase's "server root certificate").
     */
    DATABASE_SSL: z.enum(['disable', 'require', 'verify']).default('disable'),
    DATABASE_CA_CERT: optionalText,
    /** Most database connections the app opens. Keep it below the pooler's limit (Supabase free: 15 in session mode). */
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

    /**
     * Where uploaded files are kept. `local` = UPLOAD_DIR on this server's disk.
     * `s3` = any S3-compatible store (Supabase Storage, Cloudflare R2, MinIO), needed
     * on hosts whose disk is wiped on restart, such as Render's free plan.
     */
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    S3_ENDPOINT: optionalText,
    S3_REGION: z.string().trim().min(1).default('auto'),
    S3_BUCKET: optionalText,
    S3_ACCESS_KEY_ID: optionalText,
    S3_SECRET_ACCESS_KEY: optionalText,
    S3_FORCE_PATH_STYLE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),

    /** Nightly database backup into the file store (needs pg_dump on the server). */
    BACKUP_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    BACKUP_KEEP_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    PG_DUMP_PATH: z.string().trim().min(1).default('pg_dump'),

    /** This app's public address. Render sets it by itself; it turns on the keep-awake ping. */
    RENDER_EXTERNAL_URL: optionalText,
  })
  .refine((v) => v.NODE_ENV !== 'production' || v.COOKIE_SECURE, {
    path: ['COOKIE_SECURE'],
    message: 'COOKIE_SECURE must be true in production',
  })
  .refine((v) => v.STORAGE_DRIVER !== 's3' || (v.S3_ENDPOINT && v.S3_BUCKET && v.S3_ACCESS_KEY_ID && v.S3_SECRET_ACCESS_KEY), {
    path: ['STORAGE_DRIVER'],
    message: 'STORAGE_DRIVER=s3 needs S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY',
  })
  .refine((v) => v.DATABASE_SSL !== 'verify' || v.DATABASE_CA_CERT, {
    path: ['DATABASE_CA_CERT'],
    message: 'DATABASE_SSL=verify needs DATABASE_CA_CERT (the PEM text of the server certificate authority)',
  })

const parsed = envSchema.safeParse(process.env)

if (!parsed.success) {
  const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n')
  // Fail at start-up, loudly, rather than half-running with a bad configuration.
  throw new Error(`Invalid environment configuration:\n${problems}`)
}

export const env = parsed.data
export type Env = typeof env
