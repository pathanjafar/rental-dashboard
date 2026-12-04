import type { CreateTenantInput, ListTenantsQuery, Paginated, TenantDto, UpdateTenantInput } from '@rental/shared'
import { canAccessProperty, type AuthContext } from '../../lib/auth-context'
import { dateOut, dateOutOpt } from '../../lib/clock'
import { notFound } from '../../lib/errors'
import { pageArgs, pageMeta, type RequestMeta } from '../../lib/http'
import { prisma, type Db, type Prisma } from '../../lib/prisma'
import { recordAudit } from '../audit/audit.service'

const tenantInclude = {
  leases: {
    orderBy: { startDate: 'desc' },
    include: { unit: { select: { id: true, name: true, unitNumber: true, propertyId: true, property: { select: { id: true, name: true } } } } },
  },
} satisfies Prisma.TenantInclude

type TenantRow = Prisma.TenantGetPayload<{ include: typeof tenantInclude }>

/**
 * Which tenants a caller may see. Owner and admin: all. Staff: tenants with a
 * lease on one of their assigned properties, plus tenants with no lease yet
 * (so that a tenant they have just added does not vanish before being placed).
 */
export function tenantScopeWhere(auth: AuthContext): Prisma.TenantWhereInput {
  if (auth.propertyScope === 'ALL') return {}
  return {
    OR: [{ leases: { some: { unit: { propertyId: { in: [...auth.propertyScope] } } } } }, { leases: { none: {} } }],
  }
}

function toTenantDto(row: TenantRow, auth: AuthContext): TenantDto {
  return {
    id: row.id,
    fullName: row.fullName,
    phone: row.phone,
    email: row.email,
    address: row.address,
    idType: row.idType,
    idNumber: row.idNumber,
    notes: row.notes,
    isActive: row.isActive,
    // A staff user sees only the tenancies on their own properties.
    leases: row.leases
      .filter((lease) => canAccessProperty(auth, lease.unit.propertyId))
      .map((lease) => ({
        leaseId: lease.id,
        status: lease.status,
        unitId: lease.unit.id,
        unitName: lease.unit.name,
        unitNumber: lease.unit.unitNumber,
        propertyId: lease.unit.property.id,
        propertyName: lease.unit.property.name,
        startDate: dateOut(lease.startDate),
        endDate: dateOutOpt(lease.moveOutDate ?? lease.endDate),
      })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function listTenants(query: ListTenantsQuery, auth: AuthContext): Promise<Paginated<TenantDto>> {
  if (query.propertyId && !canAccessProperty(auth, query.propertyId)) throw notFound('Property')
  const where: Prisma.TenantWhereInput = {
    deletedAt: null,
    AND: [
      tenantScopeWhere(auth),
      query.propertyId ? { leases: { some: { unit: { propertyId: query.propertyId } } } } : {},
      query.search
        ? {
            OR: [
              { fullName: { contains: query.search, mode: 'insensitive' } },
              { phone: { contains: query.search } },
              { email: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {},
    ],
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
  }
  const [total, rows] = await prisma.$transaction([
    prisma.tenant.count({ where }),
    prisma.tenant.findMany({ where, include: tenantInclude, orderBy: [{ fullName: 'asc' }, { id: 'asc' }], ...pageArgs(query.page, query.pageSize) }),
  ])
  return { data: rows.map((r) => toTenantDto(r, auth)), meta: pageMeta(total, query.page, query.pageSize) }
}

export async function findTenant(db: Db, id: string, auth: AuthContext): Promise<TenantRow> {
  const row = await db.tenant.findFirst({ where: { id, deletedAt: null, AND: [tenantScopeWhere(auth)] }, include: tenantInclude })
  if (!row) throw notFound('Tenant')
  return row
}

export async function getTenant(id: string, auth: AuthContext): Promise<TenantDto> {
  return toTenantDto(await findTenant(prisma, id, auth), auth)
}

export async function createTenant(input: CreateTenantInput, auth: AuthContext, meta: RequestMeta): Promise<TenantDto> {
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.tenant.create({
      data: {
        fullName: input.fullName,
        phone: input.phone,
        email: input.email ?? null,
        address: input.address ?? null,
        idType: input.idType ?? null,
        idNumber: input.idNumber ?? null,
        notes: input.notes ?? null,
      },
      include: tenantInclude,
    })
    await recordAudit(tx, { actorId: auth.userId, action: 'tenant.created', entityType: 'tenant', entityId: created.id, after: snapshot(created), meta })
    return created
  })
  return toTenantDto(row, auth)
}

export async function updateTenant(id: string, input: UpdateTenantInput, auth: AuthContext, meta: RequestMeta): Promise<TenantDto> {
  const existing = await findTenant(prisma, id, auth)
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.tenant.update({
      where: { id },
      data: {
        ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.idType !== undefined ? { idType: input.idType } : {}),
        ...(input.idNumber !== undefined ? { idNumber: input.idNumber } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
      include: tenantInclude,
    })
    // Before and after are both stored: nothing about a tenant is ever silently overwritten.
    await recordAudit(tx, {
      actorId: auth.userId,
      action: 'tenant.updated',
      entityType: 'tenant',
      entityId: id,
      before: snapshot(existing),
      after: snapshot(updated),
      meta,
    })
    return updated
  })
  return toTenantDto(row, auth)
}

function snapshot(row: TenantRow) {
  const { leases: _leases, ...fields } = row
  return fields
}
