import type { LedgerDto, LedgerEntryType, TenantAnalyticsDto, TenantDto } from '@rental/shared'
import { BEHAVIOUR_LABELS } from '@rental/shared'
import { useQuery } from '@tanstack/react-query'
import * as Sharing from 'expo-sharing'
import { Stack, router, useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { Linking, Text, View } from 'react-native'
import { Async, Banner, Button, C, Card, Money, Pill, Row, Screen, StatusPill } from '@/components/ui'
import { api, downloadToCache, errorMessage } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { date } from '@/lib/format'

const ENTRY: Record<LedgerEntryType, string> = {
  OPENING_BALANCE: 'Opening balance',
  RENT: 'Rent',
  PAYMENT: 'Payment',
  PAYMENT_REVERSAL: 'Reversal',
  WAIVER: 'Waiver',
  CHARGE: 'Charge',
  CREDIT: 'Credit',
}

export default function TenantScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { can } = useAuth()
  const tenant = useQuery({ queryKey: ['tenant', id], queryFn: () => api<TenantDto>(`/tenants/${id}`) })
  const ledger = useQuery({ queryKey: ['ledger', id], queryFn: () => api<LedgerDto>(`/tenants/${id}/ledger`), enabled: can('ledger.view') })
  const behaviour = useQuery({ queryKey: ['behaviour', id], queryFn: () => api<TenantAnalyticsDto>(`/analytics/tenants/${id}`), enabled: can('analytics.view') })
  const [sharing, setSharing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const shareLedger = async () => {
    setSharing(true)
    setError(null)
    try {
      const uri = await downloadToCache(`/tenants/${id}/ledger/export`, `ledger-${id.slice(0, 8)}.pdf`, { format: 'pdf' })
      if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(uri, { mimeType: 'application/pdf', dialogTitle: 'Tenant ledger' })
      else setError('Sharing is not available on this device')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSharing(false)
    }
  }

  return (
    <Screen onRefresh={() => void Promise.all([tenant.refetch(), ledger.refetch(), behaviour.refetch()])} refreshing={tenant.isRefetching}>
      <Async query={tenant}>
        {(t) => {
          const active = t.leases.filter((l) => l.status === 'ACTIVE')
          return (
            <>
              <Stack.Screen options={{ title: t.fullName }} />
              <Card>
                <Text style={{ fontSize: 20, fontWeight: '700', color: C.ink }}>{t.fullName}</Text>
                <Text style={{ color: C.brand, marginTop: 4, fontWeight: '600' }} onPress={() => void Linking.openURL(`tel:${t.phone.replace(/\s/g, '')}`)}>
                  {t.phone}
                </Text>
                {t.email ? <Text style={{ color: C.ink2, marginTop: 2 }}>{t.email}</Text> : null}
                {active.map((l) => (
                  <Text key={l.leaseId} style={{ color: C.ink2, marginTop: 6 }}>
                    {l.unitName}, {l.propertyName} since {date(l.startDate)}
                  </Text>
                ))}
              </Card>
              {can('payments.record') &&
                active.map((l) => (
                  <Button key={l.leaseId} title={active.length > 1 ? `Record payment: ${l.unitName}` : 'Record payment'} variant="primary" onPress={() => router.push({ pathname: '/pay', params: { leaseId: l.leaseId } })} />
                ))}
            </>
          )
        }}
      </Async>

      {can('analytics.view') && (
        <Async query={behaviour}>
          {(b) => (
            <Card title="Payment behaviour">
              <Text style={{ fontSize: 28, fontWeight: '700', color: C.ink }}>{b.reliabilityScore === null ? 'Not enough history' : `${b.reliabilityScore} / 100`}</Text>
              <Text style={{ color: C.ink2, marginTop: 4 }}>
                {b.onTimeCount} of {b.assessedCount} on time · average {b.averageDelayDays} days after due · {b.consecutiveLate} late in a row
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                {b.labels.map((l) => (
                  <Pill key={l} label={BEHAVIOUR_LABELS[l]} tone={l === 'CONSISTENTLY_LATE' || l === 'REPEATED_OUTSTANDING' ? 'critical' : l === 'DECLINING' ? 'serious' : l === 'INSUFFICIENT_HISTORY' ? 'neutral' : 'good'} />
                ))}
              </View>
            </Card>
          )}
        </Async>
      )}

      {can('ledger.view') && (
        <Async query={ledger}>
          {(l) => (
            <>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Balance label={l.closingBalance.startsWith('-') ? 'In credit' : 'Balance owed'} value={l.closingBalance.replace('-', '')} />
                <Balance label="Overdue" value={l.totals.overdue} />
              </View>
              <Card title="Ledger" flush right={<Button title="Share PDF" busy={sharing} onPress={() => void shareLedger()} style={{ minHeight: 34 }} />}>
                {error ? (
                  <View style={{ padding: 12 }}>
                    <Banner text={error} />
                  </View>
                ) : null}
                {[...l.entries].reverse().slice(0, 40).map((e, i) => (
                  <Row
                    key={`${e.ref.id}-${e.type}-${i}`}
                    title={`${ENTRY[e.type]} · ${date(e.date)}`}
                    subtitle={e.description}
                    right={
                      <>
                        <Text style={{ fontVariant: ['tabular-nums'], color: e.debit ? C.ink : '#0a560a', fontWeight: '600' }}>{e.debit ? `+ ${e.debit}` : `− ${e.credit}`}</Text>
                        {e.status ? <StatusPill status={e.status} /> : <Text style={{ fontSize: 12, color: C.ink3 }}>bal {e.balance}</Text>}
                      </>
                    }
                  />
                ))}
                {l.entries.length > 40 && <Text style={{ padding: 12, color: C.ink3 }}>Showing the latest 40 entries. Share the PDF for the full ledger.</Text>}
              </Card>
              {l.deposits.some((d) => d.balance !== '0.00') && (
                <Card title="Security deposit held">
                  <Money value={l.deposits.reduce((sum, d) => (Number(sum) + Number(d.balance)).toFixed(2), '0.00')} size={18} bold />
                  <Text style={{ color: C.ink3, marginTop: 4 }}>Not rent, and not part of the balance above.</Text>
                </Card>
              )}
            </>
          )}
        </Async>
      )}
    </Screen>
  )
}

function Balance({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flex: 1, backgroundColor: C.surface, borderWidth: 1, borderColor: C.rule, borderRadius: 8, padding: 12 }}>
      <Text style={{ color: C.ink3, fontSize: 13 }}>{label}</Text>
      <Money value={value} size={20} bold />
    </View>
  )
}
