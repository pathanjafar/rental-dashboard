import { z } from 'zod'
import { isValidLocalDate } from '../local-date'

/** A calendar date as `YYYY-MM-DD`. Rejects impossible dates such as 2025-02-29. */
export const localDateSchema = z
  .string()
  .refine(isValidLocalDate, { message: 'Must be a real calendar date in YYYY-MM-DD format' })

export const uuidSchema = z.uuid()

export const idParamSchema = z.object({ id: uuidSchema })

export const MAX_PAGE_SIZE = 100

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
  search: z.string().trim().max(100).optional(),
})
export type PaginationQuery = z.infer<typeof paginationQuerySchema>

export interface PageMeta {
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export interface Paginated<T> {
  data: T[]
  meta: PageMeta
}

export interface ApiErrorBody {
  error: {
    code: string
    message: string
    details?: unknown
    requestId?: string
  }
}
