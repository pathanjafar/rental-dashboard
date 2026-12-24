import { z } from 'zod'
import {
  INTERVAL_UNITS,
  LEASE_STATUSES,
  RENT_FREQUENCIES,
  type LeaseStatus,
  type RentFrequency,
} from '../enums'
import { isBefore, type IntervalUnit } from '../local-date'
import { moneySchema, positiveMoneySchema } from '../money'
import { emailSchema } from './auth'
import { localDateSchema, paginationQuerySchema, uuidSchema } from './common'

const text = (max: number) => z.string().trim().max(max)
const optionalText = (max: number) =>
  text(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()
const booleanQuery = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .optional()

// ───────────── Tenants ─────────────

const tenantFields = {
  fullName: text(160).min(1, 'Full name is required'),
  phone: text(20).regex(/^\+?[0-9][0-9\s-]{5,18}$/, 'Enter a valid phone number'),
  email: z
    .union([z.literal(''), emailSchema])
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional(),
  address: optionalText(500),
  idType: optionalText(60),
  idNumber: optionalText(60),
  notes: optionalText(2000),
}

export const createTenantSchema = z.object(tenantFields)
export type CreateTenantInput = z.infer<typeof createTenantSchema>

export const updateTenantSchema = z
  .object({ ...tenantFields, isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' })
export type UpdateTenantInput = z.infer<typeof updateTenantSchema>

export const listTenantsQuerySchema = paginationQuerySchema.extend({
  isActive: booleanQuery,
  propertyId: uuidSchema.optional(),
})
export type ListTenantsQuery = z.infer<typeof listTenantsQuerySchema>

export interface TenantLeaseRef {
  leaseId: string
  status: LeaseStatus
  unitId: string
  unitName: string
  unitNumber: string
  propertyId: string
  propertyName: string
  startDate: string
  endDate: string | null
}

export interface TenantDto {
  id: string
  fullName: string
  phone: string
  email: string | null
  address: string | null
  idType: string | null
  idNumber: string | null
  notes: string | null
  isActive: boolean
  leases: TenantLeaseRef[]
  createdAt: string
  updatedAt: string
}

// ───────────── Leases ─────────────

const cadenceFields = {
  frequency: z.enum(RENT_FREQUENCIES),
  /** Required when frequency is CUSTOM; ignored otherwise. */
  intervalUnit: z.enum(INTERVAL_UNITS).optional(),
  intervalCount: z.number().int().min(1).max(366).optional(),
  firstDueDate: localDateSchema,
}

const needsCustomInterval = (v: { frequency: RentFrequency; intervalUnit?: IntervalUnit | undefined; intervalCount?: number | undefined }) =>
  v.frequency !== 'CUSTOM' || (v.intervalUnit !== undefined && v.intervalCount !== undefined)
const customIntervalIssue = { path: ['intervalCount'], message: 'A custom frequency needs an interval unit and count' }

const leaseTerms = {
  startDate: localDateSchema,
  /** Null or omitted = open-ended. */
  endDate: localDateSchema.nullable().optional(),
  rentAmount: positiveMoneySchema,
  ...cadenceFields,
  /** First day of a billing cycle. Defaults to the start date (no partial first period). */
  cycleAnchorDate: localDateSchema.optional(),
}

const endNotBeforeStart = (v: { startDate: string; endDate?: string | null | undefined }) =>
  !v.endDate || !isBefore(v.endDate, v.startDate)
const endIssue = { path: ['endDate'], message: 'End date cannot be before the start date' }

export const createLeaseSchema = z
  .object({
    tenantId: z.uuid({ error: 'Choose a tenant for this lease.' }),
    unitId: z.uuid({ error: 'Choose a unit for this lease.' }),
    ...leaseTerms,
    /** Defaults to the system's default grace period. */
    graceDays: z.number().int().min(0).max(60).optional(),
    depositAmount: moneySchema.default('0.00'),
    notes: optionalText(2000),
    /** false keeps the lease as a draft: no obligations, unit not occupied. */
    activate: z.boolean().default(true),
  })
  .refine(needsCustomInterval, customIntervalIssue)
  .refine(endNotBeforeStart, endIssue)
export type CreateLeaseInput = z.infer<typeof createLeaseSchema>

export const previewScheduleSchema = z
  .object({ ...leaseTerms, periods: z.number().int().min(1).max(60).default(12) })
  .refine(needsCustomInterval, customIntervalIssue)
  .refine(endNotBeforeStart, endIssue)
export type PreviewScheduleInput = z.infer<typeof previewScheduleSchema>

export const updateLeaseSchema = z
  .object({
    notes: optionalText(2000),
    /** Applies to obligations generated from now on; existing ones keep theirs. */
    graceDays: z.number().int().min(0).max(60),
    /** Extend, or clear to make open-ended. To shorten a lease, end it. */
    endDate: localDateSchema.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' })
export type UpdateLeaseInput = z.infer<typeof updateLeaseSchema>

export const endLeaseSchema = z.object({
  /** The tenant's last day in the unit. */
  moveOutDate: localDateSchema,
  reason: optionalText(500),
  /** Reduce the final period's rent to the days actually occupied. */
  prorateFinalPeriod: z.boolean().default(true),
})
export type EndLeaseInput = z.infer<typeof endLeaseSchema>

export const changeScheduleSchema = z
  .object({
    /** Must be the first day of a billing cycle of the current schedule. */
    effectiveFrom: localDateSchema,
    ...cadenceFields,
    /** true returns what would happen without changing anything. */
    dryRun: z.boolean().default(false),
  })
  .refine(needsCustomInterval, customIntervalIssue)
export type ChangeScheduleInput = z.infer<typeof changeScheduleSchema>

export const createRevisionSchema = z.object({
  effectiveDate: localDateSchema,
  amount: positiveMoneySchema,
  reason: optionalText(500),
  /**
   * Also re-price obligations that already exist, are entirely unpaid and not yet
   * due. Paid, part-paid and past-due obligations are never changed.
   */
  applyToExisting: z.boolean().default(false),
  dryRun: z.boolean().default(false),
})
export type CreateRevisionInput = z.infer<typeof createRevisionSchema>

export const listLeasesQuerySchema = paginationQuerySchema.extend({
  tenantId: uuidSchema.optional(),
  unitId: uuidSchema.optional(),
  propertyId: uuidSchema.optional(),
  status: z.enum(LEASE_STATUSES).optional(),
})
export type ListLeasesQuery = z.infer<typeof listLeasesQuerySchema>

export interface ScheduleDto {
  id: string
  frequency: RentFrequency
  intervalUnit: IntervalUnit
  intervalCount: number
  cycleAnchorDate: string
  firstDueDate: string
  effectiveFrom: string
  effectiveTo: string | null
}

export interface RevisionDto {
  id: string
  effectiveDate: string
  amount: string
  previousAmount: string | null
  reason: string | null
  createdAt: string
  createdBy: { id: string; name: string } | null
}

export interface LeaseDto {
  id: string
  status: LeaseStatus
  tenant: { id: string; fullName: string; phone: string }
  unit: { id: string; name: string; unitNumber: string }
  property: { id: string; name: string }
  startDate: string
  endDate: string | null
  moveOutDate: string | null
  graceDays: number
  depositAmount: string
  /** Rent in force today (or at the start, for a lease that has not begun). */
  currentRent: string
  schedule: ScheduleDto | null
  terminationReason: string | null
  notes: string | null
  generatedThrough: string | null
  createdAt: string
  updatedAt: string
}

export interface LeaseBalancesDto {
  /** Owed on obligations whose due date has arrived. */
  outstanding: string
  overdue: string
  /** Payments received but not yet applied to any obligation. */
  unallocatedCredit: string
  depositHeld: string
}

export interface LeaseDetailDto extends LeaseDto {
  schedules: ScheduleDto[]
  revisions: RevisionDto[]
  balances: LeaseBalancesDto
  /** Present only on the response to an update that needs the user's attention. */
  warnings?: string[]
}

export interface PlannedObligationDto {
  periodStart: string
  periodEnd: string
  dueDate: string
  expectedAmount: string
  isProrated: boolean
  billedDays: number
  fullPeriodDays: number
}

export interface EndLeaseResultDto {
  lease: LeaseDetailDto
  cancelledObligations: number
  proratedObligationId: string | null
  /** Things the user should look at: e.g. obligations after move-out that already hold payments. */
  warnings: string[]
}
