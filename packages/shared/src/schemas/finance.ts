import { z } from 'zod'
import { DATE_PRESETS, type DatePreset } from '../date-range'
import {
  ATTACHMENT_KINDS,
  ENTRY_STATUSES,
  EXPENSE_SCOPES,
  PAYMENT_METHODS,
  type AttachmentKind,
  type EntryStatus,
  type ExpenseScope,
  type ObligationStatus,
  type PaymentMethod,
} from '../enums'
import { positiveMoneySchema } from '../money'
import type { BehaviourLabel } from '../reliability'
import { localDateSchema, paginationQuerySchema, uuidSchema } from './common'

const text = (max: number) => z.string().trim().max(max)
const optionalText = (max: number) =>
  text(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()

// ───────────── Expenses ─────────────

const expenseFields = {
  title: text(160).min(1, 'Title is required'),
  amount: positiveMoneySchema,
  categoryId: uuidSchema,
  scope: z.enum(EXPENSE_SCOPES),
  propertyId: uuidSchema.nullable().optional(),
  unitId: uuidSchema.nullable().optional(),
  /** The day the expense was actually paid. */
  expenseDate: localDateSchema,
  method: z.enum(PAYMENT_METHODS),
  vendor: optionalText(160),
  description: optionalText(2000),
}

const scopeMatchesTarget = (v: { scope?: ExpenseScope | undefined; propertyId?: string | null | undefined; unitId?: string | null | undefined }) => {
  if (v.scope === 'GENERAL') return !v.propertyId && !v.unitId
  if (v.scope === 'PROPERTY') return !!v.propertyId && !v.unitId
  if (v.scope === 'UNIT') return !!v.unitId
  return true
}
const scopeIssue = {
  path: ['scope'],
  message: 'A property expense needs a property, a unit expense needs a unit, and a general expense needs neither',
}

export const createExpenseSchema = z.object(expenseFields).refine(scopeMatchesTarget, scopeIssue)
export type CreateExpenseInput = z.infer<typeof createExpenseSchema>

export const updateExpenseSchema = z
  .object(expenseFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' })
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>

export const listExpensesQuerySchema = paginationQuerySchema.extend({
  propertyId: uuidSchema.optional(),
  unitId: uuidSchema.optional(),
  categoryId: uuidSchema.optional(),
  scope: z.enum(EXPENSE_SCOPES).optional(),
  status: z.enum(ENTRY_STATUSES).optional(),
  from: localDateSchema.optional(),
  to: localDateSchema.optional(),
})
export type ListExpensesQuery = z.infer<typeof listExpensesQuerySchema>

export const createCategorySchema = z.object({ name: text(60).min(1, 'Name is required') })
export const updateCategorySchema = z
  .object({ name: text(60).min(1), isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' })

export interface ExpenseCategoryDto {
  id: string
  name: string
  isSystem: boolean
  isActive: boolean
}

export interface ExpenseDto {
  id: string
  title: string
  amount: string
  category: { id: string; name: string }
  scope: ExpenseScope
  property: { id: string; name: string } | null
  unit: { id: string; name: string; unitNumber: string } | null
  expenseDate: string
  method: PaymentMethod
  vendor: string | null
  description: string | null
  status: EntryStatus
  voidReason: string | null
  createdBy: { id: string; name: string } | null
  createdAt: string
  updatedAt: string
}

// ───────────── Attachments ─────────────

export const ATTACHMENT_ENTITY_TYPES = ['lease', 'tenant', 'payment', 'expense'] as const
export type AttachmentEntityType = (typeof ATTACHMENT_ENTITY_TYPES)[number]

export const ALLOWED_ATTACHMENT_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'] as const
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

export const attachmentTargetSchema = z.object({
  entityType: z.enum(ATTACHMENT_ENTITY_TYPES),
  entityId: uuidSchema,
})
export const uploadAttachmentSchema = attachmentTargetSchema.extend({ kind: z.enum(ATTACHMENT_KINDS).default('OTHER') })

export interface AttachmentDto {
  id: string
  entityType: AttachmentEntityType
  entityId: string
  kind: AttachmentKind
  fileName: string
  mimeType: string
  sizeBytes: number
  uploadedBy: { id: string; name: string } | null
  createdAt: string
}

// ───────────── Dashboard, analytics, reports ─────────────

export const reportFilterSchema = z
  .object({
    preset: z.enum(DATE_PRESETS).default('this_month'),
    from: localDateSchema.optional(),
    to: localDateSchema.optional(),
    propertyId: uuidSchema.optional(),
    unitId: uuidSchema.optional(),
    tenantId: uuidSchema.optional(),
  })
  .refine((v) => v.preset !== 'custom' || (!!v.from && !!v.to), {
    path: ['from'],
    message: 'A custom range needs both a start and an end date',
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { path: ['to'], message: 'End date cannot be before the start date' })
export type ReportFilter = z.infer<typeof reportFilterSchema>

export interface ResolvedFilterDto {
  preset: DatePreset
  from: string
  to: string
  today: string
  propertyId: string | null
  unitId: string | null
  tenantId: string | null
}

export interface DashboardSummaryDto {
  filter: ResolvedFilterDto
  portfolio: {
    properties: number
    units: number
    occupiedUnits: number
    vacantUnits: number
    unavailableUnits: number
    /** Occupied ÷ total units, 0–100. */
    occupancyRate: number
    activeTenants: number
  }
  money: {
    /** Rent falling due in the range (by due date). */
    expectedRent: string
    /** Payments actually received in the range (by payment date). Never includes deposits. */
    collectedRent: string
    /** Unpaid rent on obligations due up to the end of the range (or today, if earlier). */
    outstandingRent: string
    /** The part of outstanding that is past its grace period. */
    overdueRent: string
    /** Expenses paid in the range (by expense date). */
    expenses: string
    /** collectedRent − expenses */
    netCashFlow: string
    /** Share of the range's expected rent that has been paid, 0–100. Null when nothing was expected. */
    collectionRate: number | null
    depositsHeld: string
  }
  attention: {
    overdueCount: number
    dueTodayCount: number
    leasesEndingSoon: number
  }
}

export interface MonthlyPointDto {
  /** "2026-11" */
  month: string
  expected: string
  collected: string
  expenses: string
  net: string
  /**
   * Unpaid rent on everything due by the end of that month, as it stood at month
   * end (today, for the current month). Null for months that have not started.
   */
  outstanding: string | null
}

export interface DashboardChartsDto {
  filter: ResolvedFilterDto
  monthly: MonthlyPointDto[]
  propertyIncome: { propertyId: string; name: string; expected: string; collected: string; expenses: string; net: string }[]
  expenseByCategory: { categoryId: string; name: string; amount: string }[]
  monthlyExpenseByCategory: { month: string; byCategory: Record<string, string> }[]
  occupancy: { propertyId: string; name: string; total: number; occupied: number; vacant: number; rate: number }[]
  statusDistribution: { status: ObligationStatus; count: number; amount: string }[]
  tenantPerformance: TenantAnalyticsDto[]
}

export interface TenantAnalyticsDto {
  tenantId: string
  fullName: string
  phone: string
  isActive: boolean
  totalObligations: number
  totalExpected: string
  totalPaid: string
  outstanding: string
  overdue: string
  overdueCount: number
  assessedCount: number
  onTimeCount: number
  lateCount: number
  earlyCount: number
  averageDelayDays: number
  consecutiveLate: number
  reliabilityScore: number | null
  components: { onTimeRate: number; delay: number; arrears: number } | null
  trend: 'IMPROVING' | 'DECLINING' | 'STABLE' | null
  labels: BehaviourLabel[]
}

export const listAnalyticsQuerySchema = paginationQuerySchema.extend({
  propertyId: uuidSchema.optional(),
  label: z
    .enum(['CONSISTENTLY_LATE', 'REPEATED_OUTSTANDING', 'PAYS_EARLY', 'IMPROVING', 'DECLINING', 'RELIABLE', 'INSUFFICIENT_HISTORY'])
    .optional(),
  sort: z.enum(['score', '-score', 'outstanding', 'name']).default('score'),
})
export type ListAnalyticsQuery = z.infer<typeof listAnalyticsQuerySchema>

export interface PropertyReportDto {
  filter: ResolvedFilterDto
  property: { id: string; name: string }
  totals: { expectedRent: string; collectedRent: string; outstandingRent: string; expenses: string; netCashFlow: string }
  units: {
    unitId: string
    name: string
    unitNumber: string
    status: string
    tenantName: string | null
    expected: string
    collected: string
    outstanding: string
    expenses: string
  }[]
  expenseByCategory: { name: string; amount: string }[]
}

export interface RentRollRowDto {
  leaseId: string
  propertyName: string
  unitName: string
  unitNumber: string
  tenantName: string
  tenantPhone: string
  startDate: string
  endDate: string | null
  currentRent: string
  frequency: string
  nextDueDate: string | null
  outstanding: string
  overdue: string
  depositHeld: string
}

export const EXPORT_FORMATS = ['pdf', 'xlsx'] as const
export type ExportFormat = (typeof EXPORT_FORMATS)[number]
export const EXPORT_TYPES = ['rent-roll', 'payments', 'expenses', 'obligations', 'property', 'tenant-analytics'] as const
export type ExportType = (typeof EXPORT_TYPES)[number]

export const exportQuerySchema = z.object({
  type: z.enum(EXPORT_TYPES),
  format: z.enum(EXPORT_FORMATS).default('xlsx'),
  preset: z.enum(DATE_PRESETS).default('this_month'),
  from: localDateSchema.optional(),
  to: localDateSchema.optional(),
  propertyId: uuidSchema.optional(),
  unitId: uuidSchema.optional(),
  tenantId: uuidSchema.optional(),
})
export type ExportQuery = z.infer<typeof exportQuerySchema>

export const ledgerExportQuerySchema = z.object({
  format: z.enum(EXPORT_FORMATS).default('pdf'),
  from: localDateSchema.optional(),
  to: localDateSchema.optional(),
  leaseId: uuidSchema.optional(),
})
