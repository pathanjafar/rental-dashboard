import {
  PAYMENT_METHODS,
  allocateOldestFirst,
  fromMinor,
  isMoney,
  isValidLocalDate,
  toMinor,
  type CreatePaymentResultDto,
  type LeaseDto,
  type ObligationDto,
  type Paginated,
  type PaymentDto,
  type PaymentMethod,
} from '@rental/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native'
import { Async, Banner, Button, C, Card, Empty, Field, Money, Row, Screen, Segmented, StatusPill, s } from '@/components/ui'
import { ApiError, api, errorMessage, newIdempotencyKey } from '@/lib/api'
import { METHOD_LABELS, date, money, todayLocal, currencySymbol } from '@/lib/format'

/**
 * The most frequent task, kept short: pick the tenant, the amount owed is
 * already filled in, choose the method, save.
 */
export default function Pay() {
  const params = useLocalSearchParams<{ leaseId?: string; obligationId?: string }>()
  const [leaseId, setLeaseId] = useState<string | undefined>(params.leaseId)
  return leaseId ? <PayForm leaseId={leaseId} focusObligationId={params.obligationId} onChangeLease={params.leaseId ? undefined : () => setLeaseId(undefined)} /> : <PickLease onPick={setLeaseId} />
}

function PickLease({ onPick }: { onPick: (id: string) => void }) {
  const [search, setSearch] = useState('')
  const leases = useQuery({ queryKey: ['active-leases', search], queryFn: () => api<Paginated<LeaseDto>>('/leases', { query: { status: 'ACTIVE', search, pageSize: 50 } }) })
  return (
    <Screen>
      <TextInput value={search} onChangeText={setSearch} placeholder="Tenant name or unit" placeholderTextColor={C.ink3} style={s.input} autoFocus accessibilityLabel="Search leases" />
      <Card flush>
        <Async query={leases}>
          {(page) =>
            page.data.length === 0 ? (
              <Empty title="No active lease matches" />
            ) : (
              page.data.map((l) => <Row key={l.id} title={l.tenant.fullName} subtitle={`${l.unit.name}, ${l.property.name}`} right={<Money value={l.currentRent} />} onPress={() => onPick(l.id)} />)
            )
          }
        </Async>
      </Card>
    </Screen>
  )
}

function PayForm({ leaseId, focusObligationId, onChangeLease }: { leaseId: string; focusObligationId: string | undefined; onChangeLease: (() => void) | undefined }) {
  const queryClient = useQueryClient()
  const today = todayLocal()
  const lease = useQuery({ queryKey: ['lease', leaseId], queryFn: () => api<LeaseDto>(`/leases/${leaseId}`) })
  const open = useQuery({ queryKey: ['open', leaseId], queryFn: () => api<Paginated<ObligationDto>>('/obligations', { query: { leaseId, view: 'OPEN', pageSize: 100 } }) })

  const [amount, setAmount] = useState('')
  const [paymentDate, setPaymentDate] = useState(today)
  const [method, setMethod] = useState<PaymentMethod>('UPI')
  const [reference, setReference] = useState('')
  const [ticked, setTicked] = useState<Set<string> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [duplicate, setDuplicate] = useState<PaymentDto | null>(null)
  const [saved, setSaved] = useState<PaymentDto | null>(null)
  const key = useRef(newIdempotencyKey())

  const dues = useMemo(() => open.data?.data ?? [], [open.data])
  useEffect(() => {
    if (ticked !== null || !open.data) return
    const initial = focusObligationId ? dues.filter((o) => o.id === focusObligationId) : dues.filter((o) => o.dueDate <= today)
    const chosen = initial.length ? initial : dues.slice(0, 1)
    setTicked(new Set(chosen.map((o) => o.id)))
    setAmount(fromMinor(chosen.reduce((sum, o) => sum + toMinor(o.outstandingAmount), 0)).replace(/\.00$/, ''))
  }, [open.data, dues, ticked, focusObligationId, today])

  const amountMinor = isMoney(amount) && toMinor(amount) > 0 ? toMinor(amount) : 0
  const plan = useMemo(
    () => allocateOldestFirst(amountMinor, dues.filter((o) => ticked?.has(o.id)).map((o) => ({ id: o.id, dueDate: o.dueDate, outstandingMinor: toMinor(o.outstandingAmount) }))),
    [dues, ticked, amountMinor],
  )
  const applied = new Map(plan.allocations.map((a) => [a.obligationId, a.amountMinor]))

  const save = async (confirmDuplicate: boolean) => {
    if (amountMinor <= 0) return setError('Enter the amount received')
    if (!isValidLocalDate(paymentDate) || paymentDate > today) return setError('Enter a real date, not in the future, as YYYY-MM-DD')
    setBusy(true)
    setError(null)
    try {
      const result = await api<CreatePaymentResultDto>('/payments', {
        method: 'POST',
        headers: { 'Idempotency-Key': key.current },
        body: {
          leaseId,
          amount: fromMinor(amountMinor),
          paymentDate,
          method,
          reference: reference.trim() || null,
          allocations: plan.allocations.map((a) => ({ obligationId: a.obligationId, amount: fromMinor(a.amountMinor) })),
          confirmDuplicate,
        },
      })
      await queryClient.invalidateQueries()
      setSaved(result.payment)
      setDuplicate(null)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'POSSIBLE_DUPLICATE') setDuplicate((err.details as { existing: PaymentDto }).existing)
      else setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (saved) {
    return (
      <Screen>
        <Card>
          <Text style={{ color: C.ink2 }}>Payment recorded</Text>
          <Text style={{ fontSize: 38, fontWeight: '700', color: C.ink, marginTop: 4 }}>{money(saved.amount)}</Text>
          <Text style={{ color: C.ink2, marginTop: 8 }}>
            {saved.receiptNo} · {saved.tenant.fullName} · {METHOD_LABELS[saved.method]} · {date(saved.paymentDate)}
          </Text>
        </Card>
        {saved.unallocatedAmount !== '0.00' && <Banner tone="info" text={`${money(saved.unallocatedAmount)} is held as advance for this tenant.`} />}
        <Button title="Done" variant="primary" onPress={() => router.back()} />
      </Screen>
    )
  }

  return (
    <Screen>
      <Card>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontWeight: '700', fontSize: 16, color: C.ink }}>{lease.data?.tenant.fullName ?? '…'}</Text>
            <Text style={{ color: C.ink2 }}>{lease.data ? `${lease.data.unit.name}, ${lease.data.property.name}` : ''}</Text>
          </View>
          {onChangeLease && (
            <Text style={{ color: C.brand, fontWeight: '600' }} onPress={onChangeLease}>
              Change
            </Text>
          )}
        </View>
      </Card>

      <Field label={`Amount received (${currencySymbol()})`} value={amount} onChangeText={(t) => setAmount(t.replace(/[^0-9.]/g, ''))} keyboardType="decimal-pad" style={[s.input, { fontSize: 22, fontWeight: '700' }]} />
      <View style={{ gap: 4 }}>
        <Text style={s.label}>Method</Text>
        <Segmented value={method} onChange={setMethod} options={PAYMENT_METHODS.map((m) => ({ id: m, label: METHOD_LABELS[m] }))} />
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1 }}>
          <Field label="Received on (YYYY-MM-DD)" value={paymentDate} onChangeText={setPaymentDate} keyboardType="numbers-and-punctuation" maxLength={10} />
        </View>
        <View style={{ flex: 1 }}>
          <Field label="Reference (optional)" value={reference} onChangeText={setReference} autoCapitalize="characters" />
        </View>
      </View>

      <Card title="Apply to" flush>
        {open.isPending ? (
          <ActivityIndicator style={{ padding: 20 }} color={C.brand} />
        ) : dues.length === 0 ? (
          <Empty title="Nothing is owed" body="The whole amount will be held as advance." />
        ) : (
          dues.map((o) => {
            const on = ticked?.has(o.id) ?? false
            return (
              <Pressable
                key={o.id}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                onPress={() =>
                  setTicked((cur) => {
                    const next = new Set(cur ?? [])
                    if (next.has(o.id)) next.delete(o.id)
                    else next.add(o.id)
                    return next
                  })
                }
                style={[s.row, on && { backgroundColor: C.brandWash }]}
              >
                <View style={{ width: 22, height: 22, borderRadius: 4, borderWidth: 2, borderColor: on ? C.brand : C.ruleStrong, backgroundColor: on ? C.brand : C.surface, alignItems: 'center', justifyContent: 'center' }}>
                  {on && <Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 }}>✓</Text>}
                </View>
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={{ color: C.ink }}>Due {date(o.dueDate)}</Text>
                  <StatusPill status={o.status} overdue={o.isOverdue} />
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Money value={o.outstandingAmount} bold />
                  <Text style={{ fontSize: 12, color: C.ink3 }}>{applied.has(o.id) ? `applies ${money(fromMinor(applied.get(o.id)!))}` : 'not applied'}</Text>
                </View>
              </Pressable>
            )
          })
        )}
      </Card>
      {plan.unallocatedMinor > 0 && amountMinor > 0 && <Text style={{ color: C.ink2 }}>{money(fromMinor(plan.unallocatedMinor))} will be held as advance.</Text>}

      {duplicate && (
        <View style={{ gap: 8 }}>
          <Banner tone="warn" text={`Looks like ${duplicate.receiptNo}: ${money(duplicate.amount)} by ${METHOD_LABELS[duplicate.method]} on ${date(duplicate.paymentDate)} is already recorded.`} />
          <Button title="Record it anyway" busy={busy} onPress={() => void save(true)} />
        </View>
      )}
      {error && <Banner text={error} />}
      <Button title="Save payment" variant="primary" busy={busy} onPress={() => void save(false)} style={{ minHeight: 54 }} />
    </Screen>
  )
}
