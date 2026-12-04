import { z } from 'zod'
import type { Role } from '../enums'
import type { Permission } from '../permissions'

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Enter a valid email address' }).max(254))

export const PASSWORD_MIN_LENGTH = 10

/** Length is what matters; no composition rules that push people toward predictable patterns. */
export const newPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(128, 'Password must be at most 128 characters')

export const CLIENT_TYPES = ['web', 'mobile'] as const
export type ClientType = (typeof CLIENT_TYPES)[number]

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required').max(128),
  /**
   * `web` keeps the refresh token in an httpOnly cookie that page scripts cannot read.
   * `mobile` receives it in the response body and stores it in the device keystore.
   */
  client: z.enum(CLIENT_TYPES).default('web'),
})
export type LoginInput = z.infer<typeof loginSchema>

/**
 * Web sends no body — the token travels in the httpOnly cookie.
 * Mobile sends the token in the body and gets the rotated one back in the body.
 */
export const refreshSchema = z.object({
  refreshToken: z.string().min(1).max(512).optional(),
})
export type RefreshInput = z.infer<typeof refreshSchema>

export const logoutSchema = z.object({
  refreshToken: z.string().min(1).max(512).optional(),
})

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: newPasswordSchema,
  })
  .refine((v) => v.currentPassword !== v.newPassword, {
    path: ['newPassword'],
    message: 'New password must be different from the current one',
  })
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>

export interface UserDto {
  id: string
  name: string
  email: string
  phone: string | null
  role: Role
  isActive: boolean
  lastLoginAt: string | null
  createdAt: string
  updatedAt: string
}

export interface SessionDto {
  user: UserDto
  permissions: Permission[]
  /** `ALL`, or the ids of the properties a staff user is assigned to. */
  propertyScope: 'ALL' | string[]
}

export interface AuthTokensDto extends SessionDto {
  accessToken: string
  /** Seconds until the access token expires. */
  expiresIn: number
  /** Present for `mobile` clients only. */
  refreshToken?: string
}
