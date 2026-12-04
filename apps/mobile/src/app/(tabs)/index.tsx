import type { DashboardSummaryDto, ObligationDto, Paginated } from '@rental/shared'
import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { Text, View } from 'react-native'
import { Async, Button, C, Card, Empty, Meter, Money, Row, Screen, StatusPill } from '@/components/ui'
import { api } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { date, money } from '@/lib/format'

export default function Overview() {
  const { can, session } = useAuth()
  const showMoney = can('reports.view')
  const summary = useQuery({ queryKey: ['summary'], queryFn: () => api<DashboardSummaryDto>('/dashboard/summary', { query: { preset: 'this_month' } }), enabled: showMoney })
  const overdue = useQuery({
    queryKey: ['overdue'],
    queryFn: () => api<Paginated<ObligationDto>>('/obligations', { query: { view: 'OVERDUE', pageSize: 10 } }),
    enabled: can('obligations.view'),
  })
  const refresh = () => void Promise.all([summary.refetch(), overdue.refetch()])

  return (
    <Screen onRefresh={refresh} refreshing={summary.isRefetching || overdue.isRefetching}>
      {can('payments.record') && <Button title="+  Record payment" variant="primary" onPress={() => router.push('/pay')} style={{ minHeight: 54 }} />}

      {showMoney ? (
        <Async query={summary}>
          {(s) => (
            <>
              <Card>
                <Text style={{ color: C.ink2 }}>Rent collected this month</Text>
                <Text style={{ fontSize: 40, fontWeight: '700', color: C.ink, marginTop: 4 }}>{money(s.money.collectedRent)}</Text>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 12, marginBottom: 6 }}>
                  <Text style={{ color: C.ink2 }}>Of {money(s.money.expectedRent)} that fell due</Text>
                  <Text style={{ fontWeight: '700', color: C.ink }}>{s.money.collectionRate === null ? '—' : `${s.money.collectionRate}%`}</Text>
                </View>
                <Meter value={s.money.collectionRate ?? 0} />
              </Card>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                <Tile label="Outstanding" value={s.money.outstandingRent} />
                <Tile label="Overdue" value={s.money.overdueRent} alert={s.money.overdueRent !== '0.00'} />
                <Tile label="Expenses" value={s.money.expenses} />
                <Tile label="Net cash flow" value={s.money.netCashFlow} />
              </View>
              <Card>
                <Text style={{ color: C.ink2 }}>
                  {s.portfolio.properties} properties · {s.portfolio.units} units · {s.portfolio.occupiedUnits} let · {s.portfolio.vacantUnits} vacant · {s.portfolio.activeTenants} tenants
                </Text>
              </Card>
            </>
          )}
        </Async>
      ) : (
        <Text style={{ color: C.ink2 }}>Signed in as {session?.user.name}. Here is what needs collecting.</Text>
      )}

      {can('obligations.view') && (
        <Card title="Overdue rent" flush right={<Text style={{ color: C.brand, fontWeight: '600' }} onPress={() => router.push('/rent')}>All</Text>}>
          <Async query={overdue}>
            {(page) =>
              page.data.length === 0 ? (
                <Empty title="Nothing is overdue" />
              ) : (
                page.data.map((o) => (
                  <Row
                    key={o.id}
                    title={o.tenant.fullName}
                    subtitle={`${o.unit.name}, ${o.property.name} · due ${date(o.dueDate)} · ${o.daysOverdue} days overdue`}
                    right={
                      <>
                        <Money value={o.outstandingAmount} bold />
                        <StatusPill status={o.status} overdue={o.isOverdue} />
                      </>
                    }
                    onPress={can('payments.record') ? () => router.push({ pathname: '/pay', params: { leaseId: o.leaseId, obligationId: o.id } }) : undefined}
                  />
                ))
              )
            }
          </Async>
        </Card>
      )}
    </Screen>
  )
}

function Tile({ label, value, alert }: { label: string; value: string; alert?: boolean }) {
  return (
    <View style={{ flexBasis: '47%', flexGrow: 1, backgroundColor: C.surface, borderWidth: 1, borderColor: C.rule, borderRadius: 8, padding: 12 }}>
      <Text style={{ color: alert ? C.criticalInk : C.ink3, fontSize: 13 }}>{label}</Text>
      <Money value={value} size={19} bold />
    </View>
  )
}
