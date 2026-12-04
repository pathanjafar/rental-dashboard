import type { ObligationDto, Paginated } from '@rental/shared'
import { useInfiniteQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { useState } from 'react'
import { ActivityIndicator, FlatList, RefreshControl, View } from 'react-native'
import { Banner, C, Empty, Money, Row, Segmented, StatusPill } from '@/components/ui'
import { api, errorMessage } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { date } from '@/lib/format'

type Filter = 'OPEN' | 'OVERDUE' | 'PAID'

export default function RentDue() {
  const { can } = useAuth()
  const [view, setView] = useState<Filter>('OPEN')
  const query = useInfiniteQuery({
    queryKey: ['obligations', view],
    queryFn: ({ pageParam }) => api<Paginated<ObligationDto>>('/obligations', { query: { view, page: pageParam, pageSize: 30, sort: view === 'PAID' ? '-dueDate' : 'dueDate' } }),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.meta.page < last.meta.totalPages ? last.meta.page + 1 : undefined),
  })
  const rows = query.data?.pages.flatMap((p) => p.data) ?? []

  return (
    <View style={{ flex: 1, backgroundColor: C.plane }}>
      <View style={{ padding: 12 }}>
        <Segmented
          value={view}
          onChange={setView}
          options={[
            { id: 'OPEN', label: 'Still owed' },
            { id: 'OVERDUE', label: 'Overdue' },
            { id: 'PAID', label: 'Paid' },
          ]}
        />
      </View>
      {query.isError ? (
        <View style={{ padding: 12 }}>
          <Banner text={errorMessage(query.error)} />
        </View>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(o) => o.id}
          style={{ backgroundColor: C.surface }}
          refreshControl={<RefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} tintColor={C.brand} />}
          onEndReached={() => query.hasNextPage && void query.fetchNextPage()}
          ListEmptyComponent={query.isPending ? <ActivityIndicator style={{ padding: 24 }} color={C.brand} /> : <Empty title="Nothing here" />}
          ListFooterComponent={query.isFetchingNextPage ? <ActivityIndicator style={{ padding: 16 }} color={C.brand} /> : undefined}
          renderItem={({ item: o }) => (
            <Row
              title={o.tenant.fullName}
              subtitle={`${o.unit.name}, ${o.property.name} · due ${date(o.dueDate)}`}
              right={
                <>
                  <Money value={view === 'PAID' ? o.expectedAmount : o.outstandingAmount} bold />
                  <StatusPill status={o.status} overdue={o.isOverdue} />
                </>
              }
              onPress={
                o.outstandingAmount !== '0.00' && can('payments.record')
                  ? () => router.push({ pathname: '/pay', params: { leaseId: o.leaseId, obligationId: o.id } })
                  : () => router.push({ pathname: '/tenant/[id]', params: { id: o.tenant.id } })
              }
            />
          )}
        />
      )}
    </View>
  )
}
