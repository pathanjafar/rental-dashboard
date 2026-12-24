import type { Paginated } from '@rental/shared'
import { keepPreviousData, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { useCallback, useState, type ChangeEvent } from 'react'
import type { z } from 'zod'
import { useToast } from '../components/ui'
import { api, errorMessage, fieldErrors } from './api'

type Query = Record<string, string | number | boolean | null | undefined>

/** A paginated list. The previous page stays on screen while the next one loads. */
export function useList<T>(path: string, query: Query = {}, enabled = true): UseQueryResult<Paginated<T>> {
  return useQuery({
    queryKey: [path, query],
    queryFn: () => api<Paginated<T>>(path, { query }),
    placeholderData: keepPreviousData,
    enabled,
  })
}

/** The API gives at most 100 rows a page; past this many pages a screen should ask for a narrower question. */
const MOST_PAGES = 10

/** Every row of a list, for screens that must add up or lay out all of it. `complete` is false if there was too much to fetch. */
export function useWholeList<T>(path: string, query: Query = {}): UseQueryResult<{ rows: T[]; complete: boolean }> {
  return useQuery({
    queryKey: [path, 'whole', query],
    queryFn: async () => {
      const page = (n: number) => api<Paginated<T>>(path, { query: { ...query, page: n, pageSize: 100 } })
      const first = await page(1)
      const rest = await Promise.all(Array.from({ length: Math.min(first.meta.totalPages, MOST_PAGES) - 1 }, (_, i) => page(i + 2)))
      return { rows: [first, ...rest].flatMap((p) => p.data), complete: first.meta.totalPages <= MOST_PAGES }
    },
    placeholderData: keepPreviousData,
  })
}

export function useGet<T>(path: string | null, query: Query = {}): UseQueryResult<T> {
  return useQuery({
    queryKey: [path, query],
    queryFn: () => api<T>(path!, { query }),
    enabled: path !== null,
  })
}

/**
 * Runs a change, then refetches everything on screen. One payment alters dues,
 * balances, the ledger and the dashboard at once, so nothing is refreshed
 * selectively: every figure is re-read from the server.
 */
export function useAct() {
  const queryClient = useQueryClient()
  const toast = useToast()
  return useCallback(
    async <T>(change: () => Promise<T>, done?: string): Promise<T> => {
      const result = await change()
      await queryClient.invalidateQueries()
      if (done) toast(done)
      return result
    },
    [queryClient, toast],
  )
}

/** Form state with inline errors from both the shared schema and the server. */
export function useForm<T extends Record<string, unknown>>(initial: T) {
  const [values, setValues] = useState<T>(initial)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const set = useCallback(<K extends keyof T>(key: K, value: T[K]) => {
    setValues((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!(key in current)) return current
      const { [key as string]: _removed, ...rest } = current
      return rest
    })
  }, [])

  /** Props for a text input, select or textarea bound to a string field. */
  const bind = <K extends keyof T>(key: K) => ({
    value: (values[key] ?? '') as string,
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => set(key, e.target.value as T[K]),
    invalid: key in errors,
  })

  /** Checks the values against a schema, showing the first message per field. */
  const validate = <S extends z.ZodType>(schema: S, input: unknown = values): z.output<S> | null => {
    const result = schema.safeParse(input)
    if (result.success) return result.data
    const next: Record<string, string> = {}
    for (const issue of result.error.issues) {
      const path = issue.path.join('.')
      if (!(path in next)) next[path] = issue.message
    }
    setErrors(next)
    setFormError(Object.keys(next).some((k) => k === '' || !(k in values)) ? Object.values(next)[0] ?? null : null)
    return null
  }

  const run = async (submit: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setFormError(null)
    try {
      await submit()
    } catch (err) {
      const fromServer = fieldErrors(err)
      if (Object.keys(fromServer).length > 0) setErrors(fromServer)
      setFormError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return { values, set, bind, errors, formError, setFormError, busy, validate, run, setValues }
}
