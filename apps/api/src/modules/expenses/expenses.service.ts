import {
  isAfter,
  toDbDate,
  type CreateExpenseInput,
  type ExpenseCategoryDto,
  type ExpenseDto,
  type ExpenseScope,
  type ListExpensesQuery,
  type Paginated,
  type UpdateExpenseInput,
} from '@rental/shared'
import { canAccessProperty, propertyIdFilter, type AuthContext } from '../../lib/auth-context'
import { dateOut, getToday, moneyOut, now } from '../../lib/clock'
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors'
import { pageArgs, pageMeta, type RequestMeta } from '../../lib/http'
import { prisma, type Db, type Prisma } from '../../lib/prisma'
import { recordAudit } from '../audit/audit.service'

// ───────────────────────── Categories ─────────────────────────

const toCategoryDto = (c: Prisma.ExpenseCategoryGetPayload<object>): ExpenseCategoryDto => ({
  id: c.id,
  name: c.name,
  isSystem: c.isSystem,
  isActive: c.isActive,
})

export async function listCategories(): Promise<ExpenseCategoryDto[]> {
  const rows = await prisma.expenseCategory.findMany({ orderBy: [{ isSystem: 'desc' }, { name: 'asc' }] })
  return rows.map(toCategoryDto)
}

export async function createCategory(name: string, auth: AuthContext, meta: RequestMeta): Promise<ExpenseCategoryDto> {
  const clash = await prisma.expenseCategory.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } })
  if (clash) throw conflict('CATEGORY_EXISTS', 'An expense category with that name already exists')
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.expenseCategory.create({ data: { name } })
    await recordAudit(tx, { actorId: auth.userId, action: 'expense_category.created', entityType: 'expense_category', entityId: created.id, after: toCategoryDto(created), meta })
    return created
  })
  return toCategoryDto(row)
}

export async function updateCategory(id: string, input: { name?: string | undefined; isActive?: boolean | undefined }, auth: AuthContext, meta: RequestMeta): Promise<ExpenseCategoryDto> {
  const existing = await prisma.expenseCategory.findUnique({ where: { id } })
  if (!existing) throw notFound('Expense category')
  if (input.name !== undefined && input.name.toLowerCase() !== existing.name.toLowerCase()) {
    const clash = await prisma.expenseCategory.findFirst({ where: { name: { equals: input.name, mode: 'insensitive' }, id: { not: id } } })
    if (clash) throw conflict('CATEGORY_EXISTS', 'An expense category with that name already exists')
  }
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.expenseCategory.update({
      where: { id },
      data: { ...(input.name !== undefined ? { name: input.name } : {}), ...(input.isActive !== undefined ? { isActive: input.isActive } : {}) },
    })
    await recordAudit(tx, { actorId: auth.userId, action: 'expense_category.updated', entityType: 'expense_category', entityId: id, before: toCategoryDto(existing), after: toCategoryDto(updated), meta })
    return updated
  })
  return toCategoryDto(row)
}

// ───────────────────────── Expenses ─────────────────────────

const expenseInclude = {
  category: { select: { id: true, name: true } },
  property: { select: { id: true, name: true } },
  unit: { select: { id: true, name: true, unitNumber: true } },
  createdBy: { select: { id: true, name: true } },
} satisfies Prisma.ExpenseInclude

type ExpenseRow = Prisma.ExpenseGetPayload<{ include: typeof expenseInclude }>

const toExpenseDto = (e: ExpenseRow): ExpenseDto => ({
  id: e.id,
  title: e.title,
  amount: moneyOut(e.amount),
  category: e.category,
  scope: e.scope,
  property: e.property,
  unit: e.unit,
  expenseDate: dateOut(e.expenseDate),
  method: e.method,
  vendor: e.vendor,
  description: e.description,
  status: e.status,
  voidReason: e.voidReason,
  createdBy: e.createdBy,
  createdAt: e.createdAt.toISOString(),
  updatedAt: e.updatedAt.toISOString(),
})

/**
 * Staff see and record expenses only for their assigned properties. General
 * business expenses belong to no property, so they are owner-and-admin only.
 */
function canSee(auth: AuthContext, expense: { propertyId: string | null }): boolean {
  if (auth.propertyScope === 'ALL') return true
  return expense.propertyId !== null && canAccessProperty(auth, expense.propertyId)
}

export async function listExpenses(query: ListExpensesQuery, auth: AuthContext): Promise<Paginated<ExpenseDto>> {
  if (query.propertyId && !canAccessProperty(auth, query.propertyId)) throw notFound('Property')
  const scope = propertyIdFilter(auth)
  const where: Prisma.ExpenseWhereInput = {
    ...(query.propertyId ? { propertyId: query.propertyId } : scope ? { propertyId: scope } : {}),
    ...(query.unitId ? { unitId: query.unitId } : {}),
    ...(query.categoryId ? { categoryId: query.categoryId } : {}),
    ...(query.scope ? { scope: query.scope } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.from || query.to
      ? { expenseDate: { ...(query.from ? { gte: toDbDate(query.from) } : {}), ...(query.to ? { lte: toDbDate(query.to) } : {}) } }
      : {}),
    ...(query.search
      ? {
          OR: [
            { title: { contains: query.search, mode: 'insensitive' } },
            { vendor: { contains: query.search, mode: 'insensitive' } },
            { description: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {}),
  }
  const [total, rows] = await prisma.$transaction([
    prisma.expense.count({ where }),
    prisma.expense.findMany({ where, include: expenseInclude, orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }], ...pageArgs(query.page, query.pageSize) }),
  ])
  return { data: rows.map(toExpenseDto), meta: pageMeta(total, query.page, query.pageSize) }
}

async function findExpense(db: Db, id: string, auth: AuthContext): Promise<ExpenseRow> {
  const row = await db.expense.findUnique({ where: { id }, include: expenseInclude })
  if (!row || !canSee(auth, row)) throw notFound('Expense')
  return row
}

export async function getExpense(id: string, auth: AuthContext): Promise<ExpenseDto> {
  return toExpenseDto(await findExpense(prisma, id, auth))
}

/** Works out the property and unit an expense belongs to, and checks the caller may charge it there. */
async function resolveTarget(
  target: { scope: ExpenseScope; propertyId: string | null; unitId: string | null },
  auth: AuthContext,
): Promise<{ propertyId: string | null; unitId: string | null }> {
  if (target.scope === 'GENERAL') {
    if (auth.propertyScope !== 'ALL') throw forbidden('General business expenses can only be recorded by the owner or an admin')
    return { propertyId: null, unitId: null }
  }

  if (target.scope === 'UNIT') {
    if (!target.unitId) throw badRequest('UNIT_REQUIRED', 'A unit expense needs a unit')
    const unit = await prisma.unit.findFirst({ where: { id: target.unitId, deletedAt: null }, select: { id: true, propertyId: true } })
    if (!unit || !canAccessProperty(auth, unit.propertyId)) throw notFound('Unit')
    if (target.propertyId && target.propertyId !== unit.propertyId) throw badRequest('UNIT_PROPERTY_MISMATCH', 'That unit does not belong to the selected property')
    return { propertyId: unit.propertyId, unitId: unit.id }
  }

  if (!target.propertyId) throw badRequest('PROPERTY_REQUIRED', 'A property expense needs a property')
  if (!canAccessProperty(auth, target.propertyId)) throw notFound('Property')
  const property = await prisma.property.findFirst({ where: { id: target.propertyId, deletedAt: null }, select: { id: true } })
  if (!property) throw notFound('Property')
  return { propertyId: property.id, unitId: null }
}

async function assertUsableCategory(categoryId: string): Promise<void> {
  const category = await prisma.expenseCategory.findUnique({ where: { id: categoryId } })
  if (!category) throw notFound('Expense category')
  if (!category.isActive) throw badRequest('CATEGORY_INACTIVE', 'That expense category is no longer in use')
}

export async function createExpense(input: CreateExpenseInput, auth: AuthContext, meta: RequestMeta): Promise<ExpenseDto> {
  if (isAfter(input.expenseDate, await getToday())) throw badRequest('DATE_IN_FUTURE', 'An expense cannot be dated in the future')
  await assertUsableCategory(input.categoryId)
  const target = await resolveTarget({ scope: input.scope, propertyId: input.propertyId ?? null, unitId: input.unitId ?? null }, auth)

  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.expense.create({
      data: {
        title: input.title,
        amount: input.amount,
        categoryId: input.categoryId,
        scope: input.scope,
        propertyId: target.propertyId,
        unitId: target.unitId,
        expenseDate: toDbDate(input.expenseDate),
        method: input.method,
        vendor: input.vendor ?? null,
        description: input.description ?? null,
        createdById: auth.userId,
      },
      include: expenseInclude,
    })
    await recordAudit(tx, { actorId: auth.userId, action: 'expense.created', entityType: 'expense', entityId: created.id, after: toExpenseDto(created), meta })
    return created
  })
  return toExpenseDto(row)
}

export async function updateExpense(id: string, input: UpdateExpenseInput, auth: AuthContext, meta: RequestMeta): Promise<ExpenseDto> {
  const existing = await findExpense(prisma, id, auth)
  if (existing.status === 'VOIDED') throw conflict('EXPENSE_VOIDED', 'A voided expense cannot be edited')
  if (input.expenseDate && isAfter(input.expenseDate, await getToday())) throw badRequest('DATE_IN_FUTURE', 'An expense cannot be dated in the future')
  if (input.categoryId && input.categoryId !== existing.categoryId) await assertUsableCategory(input.categoryId)

  const scope = input.scope ?? existing.scope
  const targetChanged = input.scope !== undefined || input.propertyId !== undefined || input.unitId !== undefined
  const target = targetChanged
    ? await resolveTarget(
        {
          scope,
          propertyId: input.propertyId !== undefined ? (input.propertyId ?? null) : scope === existing.scope ? existing.propertyId : null,
          unitId: input.unitId !== undefined ? (input.unitId ?? null) : scope === existing.scope ? existing.unitId : null,
        },
        auth,
      )
    : { propertyId: existing.propertyId, unitId: existing.unitId }

  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.expense.update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.amount !== undefined ? { amount: input.amount } : {}),
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        scope,
        propertyId: target.propertyId,
        unitId: target.unitId,
        ...(input.expenseDate !== undefined ? { expenseDate: toDbDate(input.expenseDate) } : {}),
        ...(input.method !== undefined ? { method: input.method } : {}),
        ...(input.vendor !== undefined ? { vendor: input.vendor } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
      },
      include: expenseInclude,
    })
    // The previous values are kept in the audit entry, so an edit never erases what was recorded.
    await recordAudit(tx, { actorId: auth.userId, action: 'expense.updated', entityType: 'expense', entityId: id, before: toExpenseDto(existing), after: toExpenseDto(updated), meta })
    return updated
  })
  return toExpenseDto(row)
}

export async function voidExpense(id: string, reason: string, auth: AuthContext, meta: RequestMeta): Promise<ExpenseDto> {
  const existing = await findExpense(prisma, id, auth)
  if (existing.status === 'VOIDED') throw conflict('ALREADY_VOIDED', 'This expense has already been voided')
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.expense.update({
      where: { id },
      data: { status: 'VOIDED', voidReason: reason, voidedById: auth.userId, voidedAt: now() },
      include: expenseInclude,
    })
    await recordAudit(tx, { actorId: auth.userId, action: 'expense.voided', entityType: 'expense', entityId: id, before: toExpenseDto(existing), after: { status: 'VOIDED', reason }, meta })
    return updated
  })
  return toExpenseDto(row)
}
