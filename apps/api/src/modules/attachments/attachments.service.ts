import { randomUUID } from 'node:crypto'
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  MAX_ATTACHMENT_BYTES,
  type AttachmentDto,
  type AttachmentEntityType,
  type AttachmentKind,
  type Permission,
} from '@rental/shared'
import { assertPermission, canAccessProperty, type AuthContext } from '../../lib/auth-context'
import { now } from '../../lib/clock'
import { AppError, badRequest, notFound } from '../../lib/errors'
import type { RequestMeta } from '../../lib/http'
import { prisma, type Prisma } from '../../lib/prisma'
import { StorageNotFoundError, storage } from '../../lib/storage'
import { recordAudit } from '../audit/audit.service'
import { tenantScopeWhere } from '../tenants/tenants.service'

const attachmentInclude = { uploadedBy: { select: { id: true, name: true } } } satisfies Prisma.AttachmentInclude
type AttachmentRow = Prisma.AttachmentGetPayload<{ include: typeof attachmentInclude }>

const toDto = (a: AttachmentRow): AttachmentDto => ({
  id: a.id,
  entityType: a.entityType as AttachmentEntityType,
  entityId: a.entityId,
  kind: a.kind,
  fileName: a.fileName,
  mimeType: a.mimeType,
  sizeBytes: a.sizeBytes,
  uploadedBy: a.uploadedBy,
  createdAt: a.createdAt.toISOString(),
})

/** A file follows the rules of the record it is attached to. */
const PERMISSIONS: Record<AttachmentEntityType, { view: Permission; write: Permission }> = {
  lease: { view: 'leases.view', write: 'leases.manage' },
  tenant: { view: 'tenants.view', write: 'tenants.create' },
  payment: { view: 'payments.view', write: 'payments.record' },
  expense: { view: 'expenses.view', write: 'expenses.record' },
}

/** Confirms the record exists and that the caller may see (or change) it. */
async function assertEntityAccess(entityType: AttachmentEntityType, entityId: string, auth: AuthContext, mode: 'view' | 'write'): Promise<void> {
  assertPermission(auth, PERMISSIONS[entityType][mode])
  const missing = notFound(`${entityType.charAt(0).toUpperCase()}${entityType.slice(1)}`)

  switch (entityType) {
    case 'lease': {
      const lease = await prisma.lease.findUnique({ where: { id: entityId }, select: { unit: { select: { propertyId: true } } } })
      if (!lease || !canAccessProperty(auth, lease.unit.propertyId)) throw missing
      return
    }
    case 'tenant': {
      const tenant = await prisma.tenant.findFirst({ where: { id: entityId, deletedAt: null, AND: [tenantScopeWhere(auth)] }, select: { id: true } })
      if (!tenant) throw missing
      return
    }
    case 'payment': {
      const payment = await prisma.payment.findUnique({ where: { id: entityId }, select: { propertyId: true } })
      if (!payment || !canAccessProperty(auth, payment.propertyId)) throw missing
      return
    }
    case 'expense': {
      const expense = await prisma.expense.findUnique({ where: { id: entityId }, select: { propertyId: true } })
      const visible = expense && (expense.propertyId ? canAccessProperty(auth, expense.propertyId) : auth.propertyScope === 'ALL')
      if (!visible) throw missing
      return
    }
  }
}

/**
 * What the file actually is, judged by its first bytes. The browser-supplied
 * content type and the file extension are both under the uploader's control,
 * so neither is trusted.
 */
function sniffMimeType(data: Buffer): string | null {
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf'
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

const EXTENSION: Record<string, string> = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }

/** Keeps a readable name for display, with anything path-like or control-like removed. */
function cleanFileName(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? ''
  const cleaned = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 150)
  return cleaned || 'file'
}

export interface UploadedFile {
  originalName: string
  data: Buffer
}

export async function uploadAttachment(
  file: UploadedFile,
  target: { entityType: AttachmentEntityType; entityId: string; kind: AttachmentKind },
  auth: AuthContext,
  meta: RequestMeta,
): Promise<AttachmentDto> {
  await assertEntityAccess(target.entityType, target.entityId, auth, 'write')

  if (file.data.length === 0) throw badRequest('EMPTY_FILE', 'The file is empty')
  if (file.data.length > MAX_ATTACHMENT_BYTES) throw badRequest('FILE_TOO_LARGE', 'Files can be at most 10 MB')
  const mimeType = sniffMimeType(file.data)
  if (!mimeType || !(ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(mimeType)) {
    throw badRequest('UNSUPPORTED_FILE_TYPE', 'Only PDF, JPEG, PNG and WebP files can be attached')
  }

  // The stored name is generated here; nothing from the upload reaches the file system.
  const storageKey = `${target.entityType}/${target.entityId}/${randomUUID()}${EXTENSION[mimeType]}`
  await storage.put(storageKey, file.data, mimeType)

  try {
    const row = await prisma.$transaction(async (tx) => {
      const created = await tx.attachment.create({
        data: {
          entityType: target.entityType,
          entityId: target.entityId,
          kind: target.kind,
          fileName: cleanFileName(file.originalName),
          mimeType,
          sizeBytes: file.data.length,
          storageKey,
          uploadedById: auth.userId,
        },
        include: attachmentInclude,
      })
      await recordAudit(tx, { actorId: auth.userId, action: 'attachment.uploaded', entityType: target.entityType, entityId: target.entityId, after: toDto(created), meta })
      return created
    })
    return toDto(row)
  } catch (err) {
    await storage.remove(storageKey) // do not leave an orphan behind a failed insert
    throw err
  }
}

export async function listAttachments(entityType: AttachmentEntityType, entityId: string, auth: AuthContext): Promise<AttachmentDto[]> {
  await assertEntityAccess(entityType, entityId, auth, 'view')
  const rows = await prisma.attachment.findMany({ where: { entityType, entityId, deletedAt: null }, include: attachmentInclude, orderBy: { createdAt: 'desc' } })
  return rows.map(toDto)
}

async function findAttachment(id: string, auth: AuthContext, mode: 'view' | 'write'): Promise<AttachmentRow> {
  const row = await prisma.attachment.findFirst({ where: { id, deletedAt: null }, include: attachmentInclude })
  if (!row) throw notFound('Attachment')
  await assertEntityAccess(row.entityType as AttachmentEntityType, row.entityId, auth, mode)
  return row
}

export async function readAttachment(id: string, auth: AuthContext): Promise<{ attachment: AttachmentDto; data: Buffer }> {
  const row = await findAttachment(id, auth, 'view')
  try {
    return { attachment: toDto(row), data: await storage.read(row.storageKey) }
  } catch (err) {
    // The record exists but its file is gone (e.g. lost from a wiped disk): say so plainly.
    if (err instanceof StorageNotFoundError) throw new AppError(410, 'FILE_MISSING', 'This file is no longer in storage')
    throw err
  }
}

/** Hides the attachment. The file itself is kept, as with every other record. */
export async function removeAttachment(id: string, auth: AuthContext, meta: RequestMeta): Promise<void> {
  const row = await findAttachment(id, auth, 'write')
  await prisma.$transaction(async (tx) => {
    await tx.attachment.update({ where: { id }, data: { deletedAt: now() } })
    await recordAudit(tx, { actorId: auth.userId, action: 'attachment.removed', entityType: row.entityType, entityId: row.entityId, before: toDto(row), meta })
  })
}
