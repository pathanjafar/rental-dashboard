import type { Paginated, PaymentDto } from '@rental/shared'
import { useQuery } from '@tanstack/react-query'
import { Text } from 'react-native'
import { Async, C, Card, Empty, Money, Pill, Row, Screen } from '@/components/ui'
import { api } from '@/lib/api'
import { METHOD_LABELS, date } from '@/lib/format'

export default function Payments() {
  const payments = useQuery({ queryKey: ['payments'], queryFn: () => api<Paginated<PaymentDto>>('/payments', { query: { pageSize: 50 } }) })
  return (
    <Screen onRefresh={() => void payments.refetch()} refreshing={payments.isRefetching}>
      <Text style={{ color: C.ink2 }}>Latest 50. Corrections and reversals are done in the web app.</Text>
      <Card flush>
        <Async query={payments}>
          {(page) =>
            page.data.length === 0 ? (
              <Empty title="No payments yet" />
            ) : (
              page.data.map((p) => (
                <Row
                  key={p.id}
                  title={p.tenant.fullName}
                  subtitle={`${date(p.paymentDate)} · ${METHOD_LABELS[p.method]} · ${p.receiptNo}${p.reference ? ` · ${p.reference}` : ''}`}
                  right={
                    <>
                      <Money value={p.amount} bold />
                      {p.status === 'REVERSED' && <Pill label="Reversed" />}
                    </>
                  }
                />
              ))
            )
          }
        </Async>
      </Card>
    </Screen>
  )
}
