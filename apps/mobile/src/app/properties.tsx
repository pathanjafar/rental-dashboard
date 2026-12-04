import type { Paginated, PropertyDto, UnitDto } from '@rental/shared'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Text, View } from 'react-native'
import { Async, C, Card, Empty, Meter, Money, Pill, Row, Screen } from '@/components/ui'
import { api } from '@/lib/api'

const UNIT = { OCCUPIED: { tone: 'good', label: 'Occupied' }, VACANT: { tone: 'neutral', label: 'Vacant' }, UNAVAILABLE: { tone: 'warn', label: 'Unavailable' } } as const

export default function Properties() {
  const properties = useQuery({ queryKey: ['properties'], queryFn: () => api<Paginated<PropertyDto>>('/properties', { query: { pageSize: 100 } }) })
  const [open, setOpen] = useState<string | null>(null)
  return (
    <Screen onRefresh={() => void properties.refetch()} refreshing={properties.isRefetching}>
      <Async query={properties}>
        {(page) =>
          page.data.length === 0 ? (
            <Empty title="No properties" body="Add properties and units in the web app." />
          ) : (
            page.data.map((p) => (
              <Card key={p.id} flush>
                <Row
                  title={p.name}
                  subtitle={[p.addressLine1, p.city].filter(Boolean).join(', ')}
                  right={<Text style={{ color: C.ink2 }}>{p.unitCounts.occupied} of {p.unitCounts.total} let</Text>}
                  onPress={() => setOpen(open === p.id ? null : p.id)}
                />
                <View style={{ padding: 12 }}>
                  <Meter value={p.unitCounts.occupied} max={p.unitCounts.total} />
                </View>
                {open === p.id && <Units propertyId={p.id} />}
              </Card>
            ))
          )
        }
      </Async>
    </Screen>
  )
}

function Units({ propertyId }: { propertyId: string }) {
  const units = useQuery({ queryKey: ['units', propertyId], queryFn: () => api<Paginated<UnitDto>>(`/properties/${propertyId}/units`, { query: { pageSize: 100 } }) })
  return (
    <Async query={units}>
      {(page) => (
        <>
          {page.data.map((u) => (
            <Row
              key={u.id}
              title={`${u.name} (${u.unitNumber})`}
              subtitle={u.currentLease ? u.currentLease.tenantName : 'No tenant'}
              right={
                <>
                  <Money value={u.currentLease?.currentRent ?? u.defaultRent} />
                  <Pill tone={UNIT[u.status].tone} label={UNIT[u.status].label} />
                </>
              }
            />
          ))}
        </>
      )}
    </Async>
  )
}
