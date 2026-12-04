import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useState } from 'react'
import { ApiError } from '@/lib/api'
import { AuthProvider } from '@/lib/auth'
import { C } from '@/components/ui'

export default function RootLayout() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 20_000,
            retry: (failures, error) => !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failures < 2,
          },
        },
      }),
  )
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <StatusBar style="light" />
        <Stack
          screenOptions={{
            headerStyle: { backgroundColor: C.brand },
            headerTintColor: '#fff',
            headerTitleStyle: { fontWeight: '700' },
            contentStyle: { backgroundColor: C.plane },
          }}
        >
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="login" options={{ headerShown: false }} />
          <Stack.Screen name="pay" options={{ title: 'Record payment', presentation: 'modal' }} />
          <Stack.Screen name="expense-new" options={{ title: 'Add expense', presentation: 'modal' }} />
          <Stack.Screen name="tenant/[id]" options={{ title: 'Tenant' }} />
          <Stack.Screen name="payments" options={{ title: 'Payments' }} />
          <Stack.Screen name="properties" options={{ title: 'Properties' }} />
          <Stack.Screen name="analytics" options={{ title: 'Payment behaviour' }} />
        </Stack>
      </AuthProvider>
    </QueryClientProvider>
  )
}
