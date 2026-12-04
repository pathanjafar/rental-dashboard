/**
 * Runs the S3 file store against a real S3-compatible server: the SeaweedFS
 * container from docker-compose.yml (`docker compose --profile s3 up -d s3`).
 * Supabase Storage and Cloudflare R2 speak the same protocol.
 *
 * Skipped, with a message, when that server is not running.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { CreateBucketCommand, DeleteObjectCommand, HeadObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const ENDPOINT = process.env.S3_TEST_ENDPOINT ?? 'http://127.0.0.1:9100'
const BUCKET = 'rental-test'
const CREDENTIALS = { accessKeyId: 'rental_s3_local', secretAccessKey: 'rental_s3_local_dev_secret' }

async function serverIsUp(): Promise<boolean> {
  try {
    await fetch(ENDPOINT, { signal: AbortSignal.timeout(1500) })
    return true
  } catch {
    return false
  }
}

const available = await serverIsUp()
if (!available) console.warn(`[s3-storage] skipped: no S3 server at ${ENDPOINT}. Start one with: docker compose --profile s3 up -d s3`)

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')

describe.skipIf(!available)('S3 file storage', () => {
  const admin = new S3Client({ endpoint: ENDPOINT, region: 'us-east-1', forcePathStyle: true, credentials: CREDENTIALS })

  async function emptyBucket(): Promise<void> {
    const listed = await admin.send(new ListObjectsV2Command({ Bucket: BUCKET }))
    for (const item of listed.Contents ?? []) await admin.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: item.Key }))
  }

  // The whole app is loaded fresh with STORAGE_DRIVER=s3, exactly as a Render deployment runs it.
  let h: typeof import('./helpers')
  let lib: typeof import('../src/lib/storage')

  beforeAll(async () => {
    try {
      await admin.send(new CreateBucketCommand({ Bucket: BUCKET }))
    } catch (err) {
      const name = (err as { name?: string }).name
      if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw err
    }
    vi.stubEnv('STORAGE_DRIVER', 's3')
    vi.stubEnv('S3_ENDPOINT', ENDPOINT)
    vi.stubEnv('S3_REGION', 'us-east-1')
    vi.stubEnv('S3_BUCKET', BUCKET)
    vi.stubEnv('S3_ACCESS_KEY_ID', CREDENTIALS.accessKeyId)
    vi.stubEnv('S3_SECRET_ACCESS_KEY', CREDENTIALS.secretAccessKey)
    vi.resetModules()
    h = await import('./helpers')
    lib = await import('../src/lib/storage')
  })

  afterAll(() => {
    vi.unstubAllEnvs()
  })

  beforeEach(async () => {
    await emptyBucket()
    await h.resetDb()
    h.setToday('2026-11-15')
  })

  it('is the store the app picked from the environment', () => {
    expect(lib.storage.kind).toBe('s3')
  })

  it('stores, lists, reads back and removes a file', async () => {
    const { storage, StorageNotFoundError } = lib
    await storage.put('lease/abc/one.pdf', PDF, 'application/pdf')
    await storage.put('lease/abc/two.pdf', PDF, 'application/pdf')
    await storage.put('lease/xyz/three.pdf', PDF, 'application/pdf')

    const head = await admin.send(new HeadObjectCommand({ Bucket: BUCKET, Key: 'lease/abc/one.pdf' }))
    expect(head.ContentType).toBe('application/pdf')
    expect(Buffer.compare(await storage.read('lease/abc/one.pdf'), PDF)).toBe(0)

    const listed = await storage.list('lease/abc/')
    expect(listed.map((o) => o.key).sort()).toEqual(['lease/abc/one.pdf', 'lease/abc/two.pdf'])
    expect(listed[0]!.size).toBe(PDF.length)

    await storage.remove('lease/abc/one.pdf')
    await expect(storage.read('lease/abc/one.pdf')).rejects.toBeInstanceOf(StorageNotFoundError)
  })

  it('refuses keys that try to climb out of their folder', async () => {
    for (const key of ['../escape.pdf', '/abs.pdf', 'a//b.pdf', 'a\\b.pdf', '']) {
      await expect(lib.storage.put(key, PDF)).rejects.toThrow(/Unsafe storage key/)
    }
  })

  it('fails with the wrong secret, so the credentials are really checked', async () => {
    const wrong = new lib.S3Storage({ endpoint: ENDPOINT, region: 'us-east-1', bucket: BUCKET, accessKeyId: CREDENTIALS.accessKeyId, secretAccessKey: 'not-the-secret', forcePathStyle: true })
    await expect(wrong.put('lease/abc/x.pdf', PDF)).rejects.toThrow()
  })

  it('keeps uploaded agreements in the bucket, not on the server disk', async () => {
    const t = await h.createStaffTrio()
    const { lease } = await h.standardTenancy(t.ownerSession)

    const res = await h
      .api()
      .post(h.url('/attachments'))
      .set(h.as(t.ownerSession))
      .field('entityType', 'lease')
      .field('entityId', lease.id)
      .field('kind', 'AGREEMENT')
      .attach('file', PDF, { filename: 'agreement.pdf', contentType: 'application/pdf' })
    expect(res.status).toBe(201)

    const row = await h.prisma.attachment.findUniqueOrThrow({ where: { id: res.body.id } })
    expect(row.storageKey).toMatch(new RegExp(`^lease/${lease.id}/[0-9a-f-]+\\.pdf$`))
    const head = await admin.send(new HeadObjectCommand({ Bucket: BUCKET, Key: row.storageKey }))
    expect(head.ContentLength).toBe(PDF.length)
    expect(existsSync(path.resolve('.test-uploads', row.storageKey))).toBe(false)

    const file = await h.api().get(h.url(`/attachments/${row.id}/download`)).set(h.as(t.ownerSession)).responseType('blob')
    expect(file.status).toBe(200)
    expect(Buffer.compare(file.body, PDF)).toBe(0)

    // If the object is lost, the app says so instead of failing with a server error.
    await admin.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: row.storageKey }))
    const gone = await h.api().get(h.url(`/attachments/${row.id}/download`)).set(h.as(t.ownerSession))
    expect(gone.status).toBe(410)
    expect(gone.body.error.code).toBe('FILE_MISSING')
  })
})
