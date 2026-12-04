import { z } from 'zod'
import { PERMISSIONS, isGrantable, type Permission } from '../permissions'
import { emailSchema, newPasswordSchema, type UserDto } from './auth'
import { paginationQuerySchema, uuidSchema } from './common'

/** The owner account is created by the seed script; the API only creates admins and staff. */
export const ASSIGNABLE_ROLES = ['ADMIN', 'STAFF'] as const
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number]

const nameSchema = z.string().trim().min(1, 'Name is required').max(120)
const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9\s-]{5,18}$/, 'Enter a valid phone number')

export const createUserSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  phone: phoneSchema.optional(),
  role: z.enum(ASSIGNABLE_ROLES),
  password: newPasswordSchema,
})
export type CreateUserInput = z.infer<typeof createUserSchema>

export const updateUserSchema = z
  .object({
    name: nameSchema,
    phone: phoneSchema.nullable(),
    role: z.enum(ASSIGNABLE_ROLES),
    isActive: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Provide at least one field to update' })
export type UpdateUserInput = z.infer<typeof updateUserSchema>

export const resetPasswordSchema = z.object({ newPassword: newPasswordSchema })

export const listUsersQuerySchema = paginationQuerySchema.extend({
  role: z.enum(['OWNER', 'ADMIN', 'STAFF']).optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
})
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>

const grantablePermissionSchema = z
  .enum(PERMISSIONS)
  .refine((p: Permission) => isGrantable(p), { message: 'This permission is reserved for the owner' })

/** Replaces the user's whole override list. An empty list returns them to their role defaults. */
export const setPermissionOverridesSchema = z.object({
  overrides: z
    .array(z.object({ permission: grantablePermissionSchema, granted: z.boolean() }))
    .max(PERMISSIONS.length)
    .refine((list) => new Set(list.map((o) => o.permission)).size === list.length, {
      message: 'Each permission may appear only once',
    }),
})
export type SetPermissionOverridesInput = z.infer<typeof setPermissionOverridesSchema>

/** Replaces the list of properties a staff user may work on. */
export const setPropertyAccessSchema = z.object({
  propertyIds: z
    .array(uuidSchema)
    .max(500)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'Each property may appear only once' }),
})
export type SetPropertyAccessInput = z.infer<typeof setPropertyAccessSchema>

export interface UserDetailDto {
  user: UserDto
  permissions: Permission[]
  overrides: { permission: Permission; granted: boolean }[]
  propertyIds: string[]
}
