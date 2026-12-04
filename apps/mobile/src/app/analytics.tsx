import { BEHAVIOUR_LABELS, type Paginated, type TenantAnalyticsDto } from '@rental/shared'
import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { Text, View } from 'react-native'
import { Async, C, Card, Empty, Meter, Row, Screen } from '@/components/ui'
import { api } from '@/lib/api'
import { money } from '@/lib/format'

export default function Analytics() {
  const list = useQuery({ queryKey: ['analytics'], queryFn: () => api<Paginated<TenantAnalyticsDto>>('/analytics/tenants', { query: { pageSize: 100, sort: 'score' } }) })
  return (
    <Screen onRefresh={() => void list.refetch()} refreshing={list.isRefetching}>
      <Text style={{ color: C.ink2 }}>Score = 60% paid on time + 25% how late + 15% not in arrears, over each tenant's last 12 paid or overdue rents. Lowest first.</Text>
      <Card flush>
        <Async query={list}>
          {(page) =>
            page.data.length === 0 ? (
              <Empty title="No tenants yet" />
            ) : (
              page.data.map((t) => (
                <Row
                  key={t.tenantId}
                  title={t.fullName}
                  subtitle={`${t.labels.map((l) => BEHAVIOUR_LABELS[l]).join(', ')}${t.outstanding !== '0.00' ? ` · owes ${money(t.outstanding)}` : ''}`}
                  right={
                    t.reliabilityScore === null ? (
                      <Text style={{ color: C.ink3, fontSize: 12 }}>No score yet</Text>
                    ) : (
                      <View style={{ width: 80, gap: 4, alignItems: 'flex-end' }}>
                        <Text style={{ fontWeight: '700', fontSize: 17, color: C.ink }}>{t.reliabilityScore}</Text>
                        <View style={{ width: 80 }}>
                          <Meter value={t.reliabilityScore} />
                        </View>
                      </View>
                    )
                  }
                  onPress={() => router.push({ pathname: '/tenant/[id]', params: { id: t.tenantId } })}
                />
              ))
            )
          }
        </Async>
      </Card>
    </Screen>
  )
}
