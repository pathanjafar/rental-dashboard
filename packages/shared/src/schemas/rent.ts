import { z } from 'zod'
import {
  ADJUSTMENT_TYPES,
  OBLIGATION_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  type AdjustmentType,
  type ObligationOverride,
  type ObligationStatus,
  type PaymentMethod,
  type PaymentStatus,
} from '../enums'
import { positiveMoneySchema } from '../money'
import { localDateSchema, paginationQuerySchema, uuidSchema } from './common'
import type { PlannedObligationDto, RevisionDto, ScheduleDto } from './tenancy'

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional()
const reason = z.string().trim().min(3, 'Give a reason (at least 3 characters)').max(500)

// ───────────── Obligations ─────────────

/** Convenience groupings on top of the nine exact statuses. */
export const OBLIGATION_VIEWS = ['OPEN', 'OVERDUE', 'PAID'] as const
export type ObligationView = (typeof OBLIGATION_VIEWS)[number]

export const listObligationsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(OBLIGATION_STATUSES).optional(),
  /** OPEN = anything still owed; OVERDUE = owed and past grace (includes part-paid); PAID = settled. */
  view: z.enum(OBLIGATION_VIEWS).optional(),
  tenantId: uuidSchema.optional(),
  leaseId: uuidSchema.optional(),
  propertyId: uuidSchema.optional(),
  unitId: uuidSchema.optional(),
  /** Due-date range, inclusive. */
  from: localDateSchema.optional(),
  to: localDateSchema.optional(),
  sort: z.enum(['dueDate', '-dueDate']).default('dueDate'),
})
export type ListObligationsQuery = z.infer<typeof listObligationsQuerySchema>

export const overrideObligationSchema = z.object({ reason })

export interface ObligationDto {
  id: string
  leaseId: string
  tenant: { id: string; fullName: string }
  unit: { id: string; name: string; unitNumber: string }
  property: { id: string; name: string }
  periodStart: string
  periodEnd: string
  dueDate: string
  graceDays: number
  graceEndDate: string
  expectedAmount: string
  paidAmount: string
  outstandingAmount: string
  isProrated: boolean
  settledOn: string | null
  override: ObligationOverride | null
  overrideReason: string | null
  status: ObligationStatus
  isOverdue: boolean
  daysOverdue: number
  lateDays: number | null
  lateDaysBeyondGrace: number | null
}

export interface ObligationPaymentDto {
  allocationId: string
  paymentId: string
  receiptNo: string
  amount: string
  paymentDate: string
  method: PaymentMethod
  reversed: boolean
}

export interface ObligationDetailDto extends ObligationDto {
  payments: ObligationPaymentDto[]
}

// ───────────── Payments ─────────────

const allocationInput = z.object({ obligationId: uuidSchema, amount: positiveMoneySchema })
const uniqueObligations = (list: { obligationId: string }[]) => new Set(list.map((a) => a.obligationId)).size === list.length

/**
 * How to apply a payment when `allocations` is not given.
 *   DUE       oldest first, across obligations due on or before the payment date
 *   ALL_OPEN  oldest first, across every open obligation, including upcoming ones
 *   NONE      apply nothing; the whole amount is held as advance credit
 */
export const AUTO_ALLOCATE_MODES = ['DUE', 'ALL_OPEN', 'NONE'] as const
export type AutoAllocateMode = (typeof AUTO_ALLOCATE_MODES)[number]

export const createPaymentSchema = z.object({
  leaseId: uuidSchema,
  amount: positiveMoneySchema,
  /** The day the money was actually received. */
  paymentDate: localDateSchema,
  method: z.enum(PAYMENT_METHODS),
  reference: optionalText(120),
  notes: optionalText(1000),
  /** Exactly which obligations this payment settles. Anything left over is advance credit. */
  allocations: z
    .array(allocationInput)
    .max(100)
    .refine(uniqueObligations, { message: 'Each obligation may appear only once' })
    .optional(),
  autoAllocate: z.enum(AUTO_ALLOCATE_MODES).default('DUE'),
  /** Set after the user has confirmed a payment that looks like one already recorded. */
  confirmDuplicate: z.boolean().default(false),
  /** Alternative to the `Idempotency-Key` header. */
  idempotencyKey: z.string().trim().min(8).max(100).optional(),
})
export type CreatePaymentInput = z.infer<typeof createPaymentSchema>

export const reversePaymentSchema = z.object({ reason })

export const correctPaymentSchema = z
  .object({
    amount: positiveMoneySchema.optional(),
    paymentDate: localDateSchema.optional(),
    method: z.enum(PAYMENT_METHODS).optional(),
    reference: optionalText(120),
    notes: optionalText(1000),
    reason,
    idempotencyKey: z.string().trim().min(8).max(100).optional(),
  })
  .refine((v) => v.amount !== undefined || v.paymentDate !== undefined || v.method !== undefined || v.reference !== undefined || v.notes !== undefined, {
    message: 'Change at least one of amount, date, method, reference or notes',
  })
export type CorrectPaymentInput = z.infer<typeof correctPaymentSchema>

export const allocateCreditSchema = z.object({
  allocations: z
    .array(allocationInput)
    .min(1)
    .max(100)
    .refine(uniqueObligations, { message: 'Each obligation may appear only once' }),
})
export type AllocateCreditInput = z.infer<typeof allocateCreditSchema>

export const listPaymentsQuerySchema = paginationQuerySchema.extend({
  tenantId: uuidSchema.optional(),
  leaseId: uuidSchema.optional(),
  propertyId: uuidSchema.optional(),
  unitId: uuidSchema.optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  status: z.enum(PAYMENT_STATUSES).optional(),
  /** Payment-date range, inclusive. */
  from: localDateSchema.optional(),
  to: localDateSchema.optional(),
})
export type ListPaymentsQuery = z.infer<typeof listPaymentsQuerySchema>

export interface PaymentAllocationDto {
  id: string
  obligationId: string
  amount: string
  periodStart: string
  periodEnd: string
  dueDate: string
  reversed: boolean
}

export interface PaymentDto {
  id: string
  receiptNo: string
  leaseId: string | null
  tenant: { id: string; fullName: string }
  unit: { id: string; name: string; unitNumber: string }
  property: { id: string; name: string }
  amount: string
  allocatedAmount: string
  /** Advance credit still sitting on this payment. Zero for a reversed payment. */
  unallocatedAmount: string
  paymentDate: string
  method: PaymentMethod
  reference: string | null
  notes: string | null
  status: PaymentStatus
  reversedAt: string | null
  reversalReason: string | null
  reversedBy: { id: string; name: string } | null
  correctsPaymentId: string | null
  correctedByPaymentId: string | null
  createdBy: { id: string; name: string } | null
  createdAt: string
  allocations: PaymentAllocationDto[]
}

export interface CreatePaymentResultDto {
  payment: PaymentDto
  /** True when this key had been used before and the original payment was returned. */
  idempotentReplay: boolean
}

// ───────────── Schedule and revision previews ─────────────

export interface ScheduleChangePreviewDto {
  applied: boolean
  closingSchedule: ScheduleDto | null
  newSchedule: Omit<ScheduleDto, 'id'> & { id: string | null }
  /** Future, entirely unpaid obligations that are replaced. They are kept as CANCELLED. */
  toCancel: ObligationDto[]
  planned: PlannedObligationDto[]
}

export interface RevisionPreviewDto {
  applied: boolean
  revision: RevisionDto | null
  previousAmount: string
  newAmount: string
  effectiveDate: string
  /** Existing obligations that overlap the new rate and may be re-priced. */
  repriceable: { obligation: ObligationDto; newExpectedAmount: string }[]
  /** Existing obligations that overlap the new rate but are locked (paid, part-paid or past due). */
  locked: ObligationDto[]
  repriced: number
}

// ───────────── Ledger ─────────────

export const createAdjustmentSchema = z.object({
  type: z.enum(ADJUSTMENT_TYPES),
  amount: positiveMoneySchema,
  adjustmentDate: localDateSchema,
  reason,
  leaseId: uuidSchema.optional(),
})
export type CreateAdjustmentInput = z.infer<typeof createAdjustmentSchema>

export const voidSchema = z.object({ reason })

export const ledgerQuerySchema = z.object({
  from: localDateSchema.optional(),
  to: localDateSchema.optional(),
  leaseId: uuidSchema.optional(),
})
export type LedgerQuery = z.infer<typeof ledgerQuerySchema>

export const LEDGER_ENTRY_TYPES = [
  'OPENING_BALANCE',
  'RENT',
  'PAYMENT',
  'PAYMENT_REVERSAL',
  'WAIVER',
  'CHARGE',
  'CREDIT',
] as const
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number]

export interface LedgerEntryDto {
  date: string
  type: LedgerEntryType
  description: string
  /** Increases what the tenant owes. */
  debit: string | null
  /** Reduces what the tenant owes. */
  credit: string | null
  /** Running balance after this entry. Positive = tenant owes; negative = tenant is in credit. */
  balance: string
  ref: { kind: 'obligation' | 'payment' | 'adjustment'; id: string }
  /** For RENT lines: where that obligation stands today. */
  status?: ObligationStatus
  outstanding?: string
}

export interface DepositTxnDto {
  id: string
  type: 'RECEIVED' | 'DEDUCTION' | 'REFUND'
  amount: string
  txnDate: string
  method: PaymentMethod | null
  reference: string | null
  reason: string | null
  status: 'POSTED' | 'VOIDED'
  voidReason: string | null
  createdBy: { id: string; name: string } | null
  createdAt: string
}

export interface DepositDto {
  leaseId: string
  agreedAmount: string
  received: string
  deductions: string
  refunds: string
  /** received − deductions − refunds. Never counted as rental income. */
  balance: string
  transactions: DepositTxnDto[]
}

export interface LedgerDto {
  tenant: { id: string; fullName: string; phone: string }
  from: string | null
  to: string | null
  /** Balance carried in from before `from`. */
  openingBalance: string
  entries: LedgerEntryDto[]
  closingBalance: string
  totals: {
    charged: string
    paid: string
    /** Owed on obligations that are due. */
    outstanding: string
    overdue: string
    /** Received but not applied to any obligation. */
    unallocatedCredit: string
  }
  /** Listed apart from the rent ledger: deposits are not income and not rent. */
  deposits: DepositDto[]
  generatedAt: string
}

export interface AdjustmentDto {
  id: string
  tenantId: string
  leaseId: string | null
  type: AdjustmentType
  amount: string
  adjustmentDate: string
  reason: string
  status: 'POSTED' | 'VOIDED'
  createdAt: string
}

// ───────────── Deposits ─────────────

export const createDepositTxnSchema = z
  .object({
    type: z.enum(['RECEIVED', 'DEDUCTION', 'REFUND']),
    amount: positiveMoneySchema,
    txnDate: localDateSchema,
    method: z.enum(PAYMENT_METHODS).optional(),
    reference: optionalText(120),
    reason: optionalText(500),
  })
  .refine((v) => v.type !== 'DEDUCTION' || !!v.reason, { path: ['reason'], message: 'A deduction needs a reason' })
export type CreateDepositTxnInput = z.infer<typeof createDepositTxnSchema>
