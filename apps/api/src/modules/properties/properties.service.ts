import {
  type CreatePropertyInput,
  type CreateUnitInput,
  type ListPropertiesQuery,
  type ListUnitsQuery,
  type LocalDate,
  type OccupancyRecordDto,
  type Paginated,
  type PropertyDto,
  type UnitCounts,
  type UnitDto,
  type UpdatePropertyInput,
  type UpdateUnitInput,
} from '@rental/shared'
import { assertPropertyAccess, canAccessProperty, propertyIdFilter, type AuthContext } from '../../lib/auth-context'
import { dateOut, dateOutOpt, getToday, moneyOut, now } from '../../lib/clock'
import { badRequest, conflict, notFound } from '../../lib/errors'
import { pageArgs, pageMeta, type RequestMeta } from '../../lib/http'
import { prisma, type Db, type Prisma } from '../../lib/prisma'
import { recordAudit } from '../audit/audit.service'

// ───────────────────────── Properties ─────────────────────────

type PropertyRow = Prisma.PropertyGetPayload<object>

const EMPTY_COUNTS: UnitCounts = { total: 0, occupied: 0, vacant: 0, unavailable: 0 }

async function unitCountsFor(db: Db, propertyIds: string[]): Promise<Map<string, UnitCounts>> {
  const counts = new Map<string, UnitCounts>()
  if (propertyIds.length === 0) return counts
  const groups = await db.unit.groupBy({
    by: ['propertyId', 'status'],
    where: { propertyId: { in: propertyIds }, deletedAt: null },
    _count: { _all: true },
  })
  for (const group of groups) {
    const entry = counts.get(group.propertyId) ?? { ...EMPTY_COUNTS }
    const n = group._count._all
    entry.total += n
    if (group.status === 'OCCUPIED') entry.occupied += n
    else if (group.status === 'VACANT') entry.vacant += n
    else entry.unavailable += n
    counts.set(group.propertyId, entry)
  }
  return counts
}

function toPropertyDto(row: PropertyRow, counts: UnitCounts | undefined): PropertyDto {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    customType: row.customType,
    addressLine1: row.addressLine1,
    addressLine2: row.addressLine2,
    city: row.city,
    state: row.state,
    postalCode: row.postalCode,
    description: row.description,
    isActive: row.isActive,
    unitCounts: counts ?? { ...EMPTY_COUNTS },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function listProperties(query: ListPropertiesQuery, auth: AuthContext): Promise<Paginated<PropertyDto>> {
  const scope = propertyIdFilter(auth)
  const where: Prisma.PropertyWhereInput = {
    deletedAt: null,
    ...(scope ? { id: scope } : {}),
    ...(query.type ? { type: query.type } : {}),
    ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' } },
            { addressLine1: { contains: query.search, mode: 'insensitive' } },
            { city: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {}),
  }
  const [total, rows] = await prisma.$transaction([
    prisma.property.count({ where }),
    prisma.property.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], ...pageArgs(query.page, query.pageSize) }),
  ])
  const counts = await unitCountsFor(prisma, rows.map((r) => r.id))
  return { data: rows.map((r) => toPropertyDto(r, counts.get(r.id))), meta: pageMeta(total, query.page, query.pageSize) }
}

async function findProperty(db: Db, id: string, auth: AuthContext): Promise<PropertyRow> {
  // Scope first: an out-of-scope id must look exactly like a missing one.
  assertPropertyAccess(auth, id)
  const row = await db.property.findFirst({ where: { id, deletedAt: null } })
  if (!row) throw notFound('Property')
  return row
}

export async function getProperty(id: string, auth: AuthContext): Promise<PropertyDto> {
  const row = await findProperty(prisma, id, auth)
  return toPropertyDto(row, (await unitCountsFor(prisma, [id])).get(id))
}

export async function createProperty(input: CreatePropertyInput, auth: AuthContext, meta: RequestMeta): Promise<PropertyDto> {
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.property.create({
      data: {
        name: input.name,
        type: input.type,
        customType: input.type === 'CUSTOM' ? (input.customType ?? null) : null,
        addressLine1: input.addressLine1,
        addressLine2: input.addressLine2 ?? null,
        city: input.city ?? null,
        state: input.state ?? null,
        postalCode: input.postalCode ?? null,
        description: input.description ?? null,
        createdById: auth.userId,
      },
    })
    await recordAudit(tx, { actorId: auth.userId, action: 'property.created', entityType: 'property', entityId: created.id, after: created, meta })
    return created
  })
  return toPropertyDto(row, undefined)
}

export async function updateProperty(id: string, input: UpdatePropertyInput, auth: AuthContext, meta: RequestMeta): Promise<PropertyDto> {
  const existing = await findProperty(prisma, id, auth)
  const nextType = input.type ?? existing.type
  const nextCustom = input.customType !== undefined ? input.customType : existing.customType
  if (nextType === 'CUSTOM' && !nextCustom) throw badRequest('CUSTOM_TYPE_REQUIRED', 'Describe the custom property type')

  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.property.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        customType: nextType === 'CUSTOM' ? (nextCustom ?? null) : null,
        ...(input.addressLine1 !== undefined ? { addressLine1: input.addressLine1 } : {}),
        ...(input.addressLine2 !== undefined ? { addressLine2: input.addressLine2 } : {}),
        ...(input.city !== undefined ? { city: input.city } : {}),
        ...(input.state !== undefined ? { state: input.state } : {}),
        ...(input.postalCode !== undefined ? { postalCode: input.postalCode } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      },
    })
    await recordAudit(tx, { actorId: auth.userId, action: 'property.updated', entityType: 'property', entityId: id, before: existing, after: updated, meta })
    return updated
  })
  return toPropertyDto(row, (await unitCountsFor(prisma, [id])).get(id))
}

/** Archives a property. Its units, leases and financial history are all kept. */
export async function archiveProperty(id: string, auth: AuthContext, meta: RequestMeta): Promise<void> {
  const existing = await findProperty(prisma, id, auth)
  const activeLeases = await prisma.lease.count({ where: { status: 'ACTIVE', unit: { propertyId: id } } })
  if (activeLeases > 0) {
    throw conflict('PROPERTY_HAS_ACTIVE_LEASES', `This property has ${activeLeases} active lease(s). End them before archiving it`)
  }
  await prisma.$transaction(async (tx) => {
    await tx.property.update({ where: { id }, data: { deletedAt: now(), isActive: false } })
    await recordAudit(tx, { actorId: auth.userId, action: 'property.archived', entityType: 'property', entityId: id, before: existing, meta })
  })
}

// ─────────────────────────── Units ───────────────────────────

const unitInclude = {
  property: { select: { id: true, name: true } },
  leases: {
    where: { status: 'ACTIVE' },
    orderBy: { startDate: 'asc' },
    include: {
      tenant: { select: { id: true, fullName: true } },
      revisions: { orderBy: { effectiveDate: 'asc' } },
    },
  },
} satisfies Prisma.UnitInclude

type UnitRow = Prisma.UnitGetPayload<{ include: typeof unitInclude }>

/** Rent in force on a date: the latest revision on or before it (or the first, before the lease starts). */
export function rentOn(revisions: readonly { effectiveDate: Date; amount: Prisma.Decimal }[], on: LocalDate): string | null {
  let current = revisions[0]
  for (const revision of revisions) {
    if (dateOut(revision.effectiveDate) <= on) current = revision
  }
  return current ? moneyOut(current.amount) : null
}

function toUnitDto(row: UnitRow, today: LocalDate): UnitDto {
  // The lease in effect today if there is one, otherwise the next one to start.
  const inEffect = row.leases.find((l) => dateOut(l.startDate) <= today) ?? row.leases[0]
  return {
    id: row.id,
    propertyId: row.propertyId,
    propertyName: row.property.name,
    name: row.name,
    unitNumber: row.unitNumber,
    defaultRent: moneyOut(row.defaultRent),
    status: row.status,
    description: row.description,
    currentLease: inEffect
      ? {
          leaseId: inEffect.id,
          tenantId: inEffect.tenant.id,
          tenantName: inEffect.tenant.fullName,
          startDate: dateOut(inEffect.startDate),
          endDate: dateOutOpt(inEffect.endDate),
          currentRent: rentOn(inEffect.revisions, today) ?? moneyOut(row.defaultRent),
        }
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function listUnits(query: ListUnitsQuery, auth: AuthContext): Promise<Paginated<UnitDto>> {
  if (query.propertyId && !canAccessProperty(auth, query.propertyId)) throw notFound('Property')
  const scope = propertyIdFilter(auth)
  const where: Prisma.UnitWhereInput = {
    deletedAt: null,
    property: { deletedAt: null },
    ...(query.propertyId ? { propertyId: query.propertyId } : scope ? { propertyId: scope } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: 'insensitive' } },
            { unitNumber: { contains: query.search, mode: 'insensitive' } },
            { property: { name: { contains: query.search, mode: 'insensitive' } } },
          ],
        }
      : {}),
  }
  const [total, rows, today] = await Promise.all([
    prisma.unit.count({ where }),
    prisma.unit.findMany({
      where,
      include: unitInclude,
      orderBy: [{ property: { name: 'asc' } }, { unitNumber: 'asc' }, { id: 'asc' }],
      ...pageArgs(query.page, query.pageSize),
    }),
    getToday(),
  ])
  return { data: rows.map((r) => toUnitDto(r, today)), meta: pageMeta(total, query.page, query.pageSize) }
}

async function findUnit(db: Db, id: string, auth: AuthContext): Promise<UnitRow> {
  const row = await db.unit.findFirst({ where: { id, deletedAt: null, property: { deletedAt: null } }, include: unitInclude })
  if (!row || !canAccessProperty(auth, row.propertyId)) throw notFound('Unit')
  return row
}

export async function getUnit(id: string, auth: AuthContext): Promise<UnitDto> {
  return toUnitDto(await findUnit(prisma, id, auth), await getToday())
}

const UNIT_NUMBER_TAKEN = () =>
  conflict('UNIT_NUMBER_IN_USE', 'Another unit in this property already uses that unit number (archived units keep theirs)')

export async function createUnit(propertyId: string, input: CreateUnitInput, auth: AuthContext, meta: RequestMeta): Promise<UnitDto> {
  await findProperty(prisma, propertyId, auth)
  const clash = await prisma.unit.findUnique({ where: { propertyId_unitNumber: { propertyId, unitNumber: input.unitNumber } }, select: { id: true } })
  if (clash) throw UNIT_NUMBER_TAKEN()

  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.unit.create({
      data: {
        propertyId,
        name: input.name,
        unitNumber: input.unitNumber,
        defaultRent: input.defaultRent,
        status: input.status,
        description: input.description ?? null,
      },
      include: unitInclude,
    })
    await recordAudit(tx, { actorId: auth.userId, action: 'unit.created', entityType: 'unit', entityId: created.id, after: unitSnapshot(created), meta })
    return created
  })
  return toUnitDto(row, await getToday())
}

export async function updateUnit(id: string, input: UpdateUnitInput, auth: AuthContext, meta: RequestMeta): Promise<UnitDto> {
  const existing = await findUnit(prisma, id, auth)

  if (input.status !== undefined && input.status !== existing.status && existing.leases.length > 0) {
    throw conflict('UNIT_HAS_ACTIVE_LEASE', 'This unit has an active lease; its status is managed by the lease')
  }
  if (input.unitNumber !== undefined && input.unitNumber !== existing.unitNumber) {
    const clash = await prisma.unit.findUnique({
      where: { propertyId_unitNumber: { propertyId: existing.propertyId, unitNumber: input.unitNumber } },
      select: { id: true },
    })
    if (clash) throw UNIT_NUMBER_TAKEN()
  }

  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.unit.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.unitNumber !== undefined ? { unitNumber: input.unitNumber } : {}),
        ...(input.defaultRent !== undefined ? { defaultRent: input.defaultRent } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
      },
      include: unitInclude,
    })
    await recordAudit(tx, {
      actorId: auth.userId,
      action: 'unit.updated',
      entityType: 'unit',
      entityId: id,
      before: unitSnapshot(existing),
      after: unitSnapshot(updated),
      meta,
    })
    return updated
  })
  return toUnitDto(row, await getToday())
}

export async function archiveUnit(id: string, auth: AuthContext, meta: RequestMeta): Promise<void> {
  const existing = await findUnit(prisma, id, auth)
  if (existing.leases.length > 0) throw conflict('UNIT_HAS_ACTIVE_LEASE', 'End the active lease before archiving this unit')
  await prisma.$transaction(async (tx) => {
    await tx.unit.update({ where: { id }, data: { deletedAt: now() } })
    await recordAudit(tx, { actorId: auth.userId, action: 'unit.archived', entityType: 'unit', entityId: id, before: unitSnapshot(existing), meta })
  })
}

/** Everyone who has ever held the unit, most recent first. Drafts are not occupancy. */
export async function occupancyHistory(unitId: string, auth: AuthContext): Promise<OccupancyRecordDto[]> {
  await findUnit(prisma, unitId, auth)
  const leases = await prisma.lease.findMany({
    where: { unitId, status: { not: 'DRAFT' } },
    orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
    include: { tenant: { select: { id: true, fullName: true } }, revisions: { orderBy: { effectiveDate: 'asc' }, take: 1 } },
  })
  return leases.map((lease) => ({
    leaseId: lease.id,
    tenantId: lease.tenant.id,
    tenantName: lease.tenant.fullName,
    startDate: dateOut(lease.startDate),
    endDate: dateOutOpt(lease.endDate),
    moveOutDate: dateOutOpt(lease.moveOutDate),
    status: lease.status,
    rentAtStart: lease.revisions[0] ? moneyOut(lease.revisions[0].amount) : null,
  }))
}

function unitSnapshot(unit: UnitRow) {
  return {
    id: unit.id,
    propertyId: unit.propertyId,
    name: unit.name,
    unitNumber: unit.unitNumber,
    defaultRent: moneyOut(unit.defaultRent),
    status: unit.status,
    description: unit.description,
  }
}
