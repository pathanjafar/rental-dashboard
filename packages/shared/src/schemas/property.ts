import { z } from 'zod'
import { PROPERTY_TYPES, UNIT_STATUSES, type PropertyType, type UnitStatus } from '../enums'
import { moneySchema } from '../money'
import { paginationQuerySchema, uuidSchema } from './common'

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

const propertyFields = {
  name: text(120).min(1, 'Name is required'),
  type: z.enum(PROPERTY_TYPES),
  customType: optionalText(60),
  addressLine1: text(200).min(1, 'Address is required'),
  addressLine2: optionalText(200),
  city: optionalText(80),
  state: optionalText(80),
  postalCode: optionalText(20),
  description: optionalText(2000),
}

export const createPropertySchema = z
  .object(propertyFields)
  .refine((v) => v.type !== 'CUSTOM' || !!v.customType, { path: ['customType'], message: 'Describe the custom property type' })
export type CreatePropertyInput = z.infer<typeof createPropertySchema>

export const updatePropertySchema = z
  .object({ ...propertyFields, isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' })
export type UpdatePropertyInput = z.infer<typeof updatePropertySchema>

export const listPropertiesQuerySchema = paginationQuerySchema.extend({
  type: z.enum(PROPERTY_TYPES).optional(),
  isActive: booleanQuery,
})
export type ListPropertiesQuery = z.infer<typeof listPropertiesQuerySchema>

/** OCCUPIED is set by leases, never by hand. */
const manualUnitStatus = z.enum(['VACANT', 'UNAVAILABLE'])

const unitFields = {
  name: text(120).min(1, 'Unit name is required'),
  unitNumber: text(40).min(1, 'Unit number is required'),
  defaultRent: moneySchema,
  description: optionalText(2000),
}

export const createUnitSchema = z.object({ ...unitFields, status: manualUnitStatus.default('VACANT') })
export type CreateUnitInput = z.infer<typeof createUnitSchema>

export const updateUnitSchema = z
  .object({ ...unitFields, status: manualUnitStatus })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' })
export type UpdateUnitInput = z.infer<typeof updateUnitSchema>

export const listUnitsQuerySchema = paginationQuerySchema.extend({
  propertyId: uuidSchema.optional(),
  status: z.enum(UNIT_STATUSES).optional(),
})
export type ListUnitsQuery = z.infer<typeof listUnitsQuerySchema>

export interface UnitCounts {
  total: number
  occupied: number
  vacant: number
  unavailable: number
}

export interface PropertyDto {
  id: string
  name: string
  type: PropertyType
  customType: string | null
  addressLine1: string
  addressLine2: string | null
  city: string | null
  state: string | null
  postalCode: string | null
  description: string | null
  isActive: boolean
  unitCounts: UnitCounts
  createdAt: string
  updatedAt: string
}

export interface UnitLeaseSummary {
  leaseId: string
  tenantId: string
  tenantName: string
  startDate: string
  endDate: string | null
  currentRent: string
}

export interface UnitDto {
  id: string
  propertyId: string
  propertyName: string
  name: string
  unitNumber: string
  defaultRent: string
  status: UnitStatus
  description: string | null
  currentLease: UnitLeaseSummary | null
  createdAt: string
  updatedAt: string
}

export interface OccupancyRecordDto {
  leaseId: string
  tenantId: string
  tenantName: string
  startDate: string
  endDate: string | null
  moveOutDate: string | null
  status: string
  rentAtStart: string | null
}
