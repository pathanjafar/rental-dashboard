import type { AuditLogDto, AuditLogQuery, Paginated } from '@rental/shared'
import { pageArgs, pageMeta, type RequestMeta } from '../../lib/http'
import { prisma, type Db, type Prisma } from '../../lib/prisma'

export interface AuditEntry {
  /** NULL when nobody is signed in (failed login) or the system acted. */
  actorId: string | null
  /** `<entity>.<verb>`, e.g. `payment.reversed`, `user.permissions_changed`. */
  action: string
  entityType: string
  entityId?: string | null
  before?: unknown
  after?: unknown
  meta?: RequestMeta
}

const SECRET_KEYS = new Set(['password', 'newPassword', 'currentPassword', 'passwordHash', 'tokenHash', 'refreshToken'])

/**
 * Writes one audit row. Pass the transaction client so the entry commits or
 * rolls back together with the change it describes — an action must never be
 * recorded without having happened, or happen without being recorded.
 */
export async function recordAudit(db: Db, entry: AuditEntry): Promise<void> {
  await db.auditLog.create({
    data: {
      actorId: entry.actorId,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId ?? null,
      before: toJson(entry.before),
      after: toJson(entry.after),
      ip: entry.meta?.ip ?? null,
      userAgent: entry.meta?.userAgent ?? null,
      requestId: entry.meta?.requestId ?? null,
    },
  })
}

/**
 * Snapshot a value for storage: plain JSON, with secrets stripped. Dates become
 * ISO strings and Decimals become strings through their own `toJSON`.
 */
function toJson(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined || value === null) return undefined
  return JSON.parse(
    JSON.stringify(value, (key, v: unknown) => (SECRET_KEYS.has(key) ? undefined : v)),
  ) as Prisma.InputJsonValue
}

export async function listAuditLogs(query: AuditLogQuery): Promise<Paginated<AuditLogDto>> {
  const where: Prisma.AuditLogWhereInput = {
    ...(query.entityType ? { entityType: query.entityType } : {}),
    ...(query.entityId ? { entityId: query.entityId } : {}),
    ...(query.actorId ? { actorId: query.actorId } : {}),
    ...(query.action ? { action: query.action } : {}),
    ...(query.from || query.to
      ? {
          createdAt: {
            ...(query.from ? { gte: new Date(query.from) } : {}),
            ...(query.to ? { lte: new Date(query.to) } : {}),
          },
        }
      : {}),
  }

  const [total, rows] = await prisma.$transaction([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: { actor: { select: { id: true, name: true, email: true } } },
      ...pageArgs(query.page, query.pageSize),
    }),
  ])

  return {
    data: rows.map((row) => ({
      id: row.id,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      actor: row.actor,
      before: row.before,
      after: row.after,
      ip: row.ip,
      requestId: row.requestId,
      createdAt: row.createdAt.toISOString(),
    })),
    meta: pageMeta(total, query.page, query.pageSize),
  }
}
