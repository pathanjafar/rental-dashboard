import type { Settings } from '@rental/shared'
import { useQuery } from '@tanstack/react-query'
import { Redirect, Tabs } from 'expo-router'
import { ActivityIndicator, Text, View, type ColorValue } from 'react-native'
import { C } from '@/components/ui'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { currencySymbol, setDisplayCurrency } from '@/lib/format'

/** Simple glyph icons, so the tab bar needs no icon font or extra native module. */
const icon = (glyph: string) => ({ color }: { color: ColorValue }) => <Text style={{ color, fontSize: 18, fontWeight: '700' }}>{glyph}</Text>

export default function TabsLayout() {
  const { status, can } = useAuth()
  // Every amount on every screen follows the business currency, so it loads first.
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('/settings'), enabled: status === 'signed-in' })
  if (settings.data) setDisplayCurrency(settings.data.currency)
  if (status === 'loading' || (status === 'signed-in' && settings.isPending)) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: C.plane }}>
        <ActivityIndicator color={C.brand} />
      </View>
    )
  }
  if (status === 'signed-out') return <Redirect href="/login" />

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: C.brand },
        headerTintColor: '#fff',
        headerTitleStyle: { fontWeight: '700' },
        tabBarActiveTintColor: C.brand,
        tabBarInactiveTintColor: C.ink3,
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Overview', tabBarIcon: icon('◎') }} />
      <Tabs.Screen name="rent" options={{ title: 'Rent due', href: can('obligations.view') ? '/rent' : null, tabBarIcon: icon(currencySymbol().slice(0, 2)) }} />
      <Tabs.Screen name="tenants" options={{ title: 'Tenants', href: can('tenants.view') ? '/tenants' : null, tabBarIcon: icon('☺') }} />
      <Tabs.Screen name="more" options={{ title: 'More', tabBarIcon: icon('≡') }} />
    </Tabs>
  )
}
