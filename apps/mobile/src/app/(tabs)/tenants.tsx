import type { Paginated, TenantDto } from '@rental/shared'
import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { useEffect, useState } from 'react'
import { ActivityIndicator, FlatList, RefreshControl, TextInput, View } from 'react-native'
import { Banner, C, Empty, Pill, Row, s } from '@/components/ui'
import { api, errorMessage } from '@/lib/api'

export default function Tenants() {
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])
  const query = useQuery({ queryKey: ['tenants', term], queryFn: () => api<Paginated<TenantDto>>('/tenants', { query: { search: term, isActive: 'true', pageSize: 100 } }) })

  return (
    <View style={{ flex: 1, backgroundColor: C.plane }}>
      <View style={{ padding: 12 }}>
        <TextInput value={search} onChangeText={setSearch} placeholder="Search by name or phone" placeholderTextColor={C.ink3} style={s.input} accessibilityLabel="Search tenants" autoCorrect={false} />
      </View>
      {query.isError ? (
        <View style={{ padding: 12 }}>
          <Banner text={errorMessage(query.error)} />
        </View>
      ) : (
        <FlatList
          data={query.data?.data ?? []}
          keyExtractor={(t) => t.id}
          style={{ backgroundColor: C.surface }}
          refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} tintColor={C.brand} />}
          ListEmptyComponent={query.isPending ? <ActivityIndicator style={{ padding: 24 }} color={C.brand} /> : <Empty title={term ? 'No tenant matches' : 'No tenants yet'} />}
          renderItem={({ item: t }) => {
            const current = t.leases.filter((l) => l.status === 'ACTIVE')
            return (
              <Row
                title={t.fullName}
                subtitle={`${t.phone}${current.length ? ` · ${current.map((l) => `${l.unitName}, ${l.propertyName}`).join('; ')}` : ''}`}
                right={current.length ? undefined : <Pill label="No lease" />}
                onPress={() => router.push({ pathname: '/tenant/[id]', params: { id: t.id } })}
              />
            )
          }}
        />
      )}
    </View>
  )
}
