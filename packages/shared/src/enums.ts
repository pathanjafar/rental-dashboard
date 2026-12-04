/**
 * Enumerations shared by the API, web and mobile apps.
 * The values mirror the PostgreSQL enums declared in apps/api/prisma/schema.prisma —
 * a test in the API package fails if the two ever diverge.
 */

export const ROLES = ['OWNER', 'ADMIN', 'STAFF'] as const
export type Role = (typeof ROLES)[number]

export const PROPERTY_TYPES = ['RESIDENTIAL', 'COMMERCIAL', 'SHOP', 'APARTMENT', 'ROOM', 'CUSTOM'] as const
export type PropertyType = (typeof PROPERTY_TYPES)[number]

export const UNIT_STATUSES = ['VACANT', 'OCCUPIED', 'UNAVAILABLE'] as const
export type UnitStatus = (typeof UNIT_STATUSES)[number]

export const LEASE_STATUSES = ['DRAFT', 'ACTIVE', 'ENDED', 'TERMINATED'] as const
export type LeaseStatus = (typeof LEASE_STATUSES)[number]

export const RENT_FREQUENCIES = ['WEEKLY', 'EVERY_15_DAYS', 'MONTHLY', 'CUSTOM'] as const
export type RentFrequency = (typeof RENT_FREQUENCIES)[number]

export const INTERVAL_UNITS = ['DAY', 'WEEK', 'MONTH'] as const

export const OBLIGATION_OVERRIDES = ['WAIVED', 'CANCELLED'] as const
export type ObligationOverride = (typeof OBLIGATION_OVERRIDES)[number]

/** Computed by the status engine — never stored. */
export const OBLIGATION_STATUSES = [
  'UPCOMING',
  'DUE_TODAY',
  'PENDING',
  'OVERDUE',
  'PARTIALLY_PAID',
  'PAID_ON_TIME',
  'PAID_LATE',
  'WAIVED',
  'CANCELLED',
] as const
export type ObligationStatus = (typeof OBLIGATION_STATUSES)[number]

export const PAYMENT_METHODS = ['CASH', 'UPI', 'BANK_TRANSFER', 'OTHER'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

export const PAYMENT_STATUSES = ['POSTED', 'REVERSED'] as const
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]

export const ENTRY_STATUSES = ['POSTED', 'VOIDED'] as const
export type EntryStatus = (typeof ENTRY_STATUSES)[number]

export const ADJUSTMENT_TYPES = ['OPENING_BALANCE', 'CHARGE', 'CREDIT'] as const
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number]

export const DEPOSIT_TXN_TYPES = ['RECEIVED', 'DEDUCTION', 'REFUND'] as const
export type DepositTxnType = (typeof DEPOSIT_TXN_TYPES)[number]

export const EXPENSE_SCOPES = ['PROPERTY', 'UNIT', 'GENERAL'] as const
export type ExpenseScope = (typeof EXPENSE_SCOPES)[number]

export const ATTACHMENT_KINDS = ['AGREEMENT', 'RECEIPT', 'ID_PROOF', 'OTHER'] as const
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number]

/** Seeded on first run; the owner can add more. */
export const DEFAULT_EXPENSE_CATEGORIES = [
  'Maintenance',
  'Electricity',
  'Water',
  'Repairs',
  'Cleaning',
  'Property tax',
  'Insurance',
  'Plumbing',
  'Painting',
  'Other',
] as const
