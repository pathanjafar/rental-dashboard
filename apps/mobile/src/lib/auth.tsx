import type { AuthTokensDto, Permission, SessionDto } from '@rental/shared'
import { useQueryClient } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, clearSession, refreshSession, setSessionLostHandler, storeSession } from './api'

type Status = 'loading' | 'signed-in' | 'signed-out'

interface AuthValue {
  status: Status
  session: SessionDto | null
  can: (permission: Permission) => boolean
  login: (email: string, password: string) => Promise<void>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthValue | null>(null)
const pick = ({ user, permissions, propertyScope }: SessionDto): SessionDto => ({ user, permissions, propertyScope })

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading')
  const [session, setSession] = useState<SessionDto | null>(null)
  const queryClient = useQueryClient()

  const signOutLocally = useCallback(async () => {
    await clearSession()
    setSession(null)
    setStatus('signed-out')
    queryClient.clear()
  }, [queryClient])

  useEffect(() => {
    void refreshSession().then((restored) => {
      if (restored) {
        setSession(pick(restored))
        setStatus('signed-in')
      } else setStatus('signed-out')
    })
  }, [])

  useEffect(() => {
    setSessionLostHandler(() => void signOutLocally())
    return () => setSessionLostHandler(null)
  }, [signOutLocally])

  const login = useCallback(async (email: string, password: string) => {
    const result = await api<AuthTokensDto>('/auth/login', { method: 'POST', body: { email, password, client: 'mobile' } })
    await storeSession(result)
    setSession(pick(result))
    setStatus('signed-in')
  }, [])

  const logout = useCallback(async () => {
    try {
      const { getItemAsync } = await import('expo-secure-store')
      const refreshToken = await getItemAsync('rental.refreshToken')
      await api('/auth/logout', { method: 'POST', body: refreshToken ? { refreshToken } : {} })
    } catch {
      /* signing out locally is what matters */
    }
    await signOutLocally()
  }, [signOutLocally])

  const value = useMemo<AuthValue>(() => {
    const granted = new Set(session?.permissions ?? [])
    return { status, session, can: (p) => granted.has(p), login, logout }
  }, [status, session, login, logout])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used inside AuthProvider')
  return value
}
