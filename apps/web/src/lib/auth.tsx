import type { AuthTokensDto, Permission, SessionDto } from '@rental/shared'
import { useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, refreshSession, setAccessToken, setSessionLostHandler } from './api'

type Status = 'loading' | 'signed-in' | 'signed-out'

interface AuthValue {
  status: Status
  session: SessionDto | null
  /** Whether to show a control. The API enforces the same rule regardless. */
  can: (permission: Permission) => boolean
  login: (email: string, password: string) => Promise<void>
  logout: () => Promise<void>
  reload: () => Promise<void>
}

const AuthContext = createContext<AuthValue | null>(null)

const sessionOf = ({ user, permissions, propertyScope }: AuthTokensDto | SessionDto): SessionDto => ({ user, permissions, propertyScope })

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading')
  const [session, setSession] = useState<SessionDto | null>(null)
  const queryClient = useQueryClient()

  const signOutLocally = useCallback(() => {
    setAccessToken(null)
    setSession(null)
    setStatus('signed-out')
    queryClient.clear() // nothing from the previous user may linger in memory
  }, [queryClient])

  // On load, try to resume from the refresh cookie.
  useEffect(() => {
    let cancelled = false
    void refreshSession().then((restored) => {
      if (cancelled) return
      if (restored) {
        setSession(sessionOf(restored))
        setStatus('signed-in')
      } else {
        setStatus('signed-out')
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    setSessionLostHandler(signOutLocally)
    return () => setSessionLostHandler(null)
  }, [signOutLocally])

  const login = useCallback(async (email: string, password: string) => {
    const result = await api<AuthTokensDto>('/auth/login', { method: 'POST', body: { email, password, client: 'web' } })
    setAccessToken(result.accessToken)
    setSession(sessionOf(result))
    setStatus('signed-in')
  }, [])

  const logout = useCallback(async () => {
    try {
      await api<void>('/auth/logout', { method: 'POST' })
    } finally {
      signOutLocally()
    }
  }, [signOutLocally])

  const reload = useCallback(async () => {
    setSession(sessionOf(await api<SessionDto>('/auth/me')))
  }, [])

  const value = useMemo<AuthValue>(() => {
    const granted = new Set(session?.permissions ?? [])
    return { status, session, can: (permission) => granted.has(permission), login, logout, reload }
  }, [status, session, login, logout, reload])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used inside AuthProvider')
  return value
}
