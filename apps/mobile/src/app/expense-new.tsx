import { PAYMENT_METHODS, createExpenseSchema, type ExpenseCategoryDto, type Paginated, type PaymentMethod, type PropertyDto } from '@rental/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { router } from 'expo-router'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Banner, Button, C, Field, Screen, Segmented, s } from '@/components/ui'
import { api, errorMessage } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { METHOD_LABELS, todayLocal, currencySymbol } from '@/lib/format'

/** Records a property-level or general expense. Unit-level detail can be added in the web app. */
export default function NewExpense() {
  const { session } = useAuth()
  const queryClient = useQueryClient()
  const categories = useQuery({ queryKey: ['categories'], queryFn: () => api<ExpenseCategoryDto[]>('/expense-categories') })
  const properties = useQuery({ queryKey: ['properties'], queryFn: () => api<Paginated<PropertyDto>>('/properties', { query: { pageSize: 100 } }) })
  const allowGeneral = session?.propertyScope === 'ALL'

  const [title, setTitle] = useState('')
  const [amount, setAmount] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [propertyId, setPropertyId] = useState('')
  const [expenseDate, setExpenseDate] = useState(todayLocal())
  const [method, setMethod] = useState<PaymentMethod>('CASH')
  const [vendor, setVendor] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    const parsed = createExpenseSchema.safeParse({
      title,
      amount,
      categoryId,
      scope: propertyId ? 'PROPERTY' : 'GENERAL',
      propertyId: propertyId || null,
      expenseDate,
      method,
      vendor,
    })
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Check the details')
    setBusy(true)
    setError(null)
    try {
      await api('/expenses', { method: 'POST', body: parsed.data })
      await queryClient.invalidateQueries()
      router.back()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Screen>
      <Field label="What was it for" value={title} onChangeText={setTitle} placeholder="Geyser repair" />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1 }}>
          <Field label={`Amount (${currencySymbol()})`} value={amount} onChangeText={(t) => setAmount(t.replace(/[^0-9.]/g, ''))} keyboardType="decimal-pad" />
        </View>
        <View style={{ flex: 1 }}>
          <Field label="Paid on (YYYY-MM-DD)" value={expenseDate} onChangeText={setExpenseDate} maxLength={10} keyboardType="numbers-and-punctuation" />
        </View>
      </View>
      <View style={{ gap: 4 }}>
        <Text style={s.label}>Paid by</Text>
        <Segmented value={method} onChange={setMethod} options={PAYMENT_METHODS.map((m) => ({ id: m, label: METHOD_LABELS[m] }))} />
      </View>
      <Choice label="Category" value={categoryId} onChange={setCategoryId} options={(categories.data ?? []).filter((c) => c.isActive).map((c) => ({ id: c.id, label: c.name }))} />
      <Choice
        label="For"
        value={propertyId}
        onChange={setPropertyId}
        options={[...(allowGeneral ? [{ id: '', label: 'The business in general' }] : []), ...(properties.data?.data ?? []).map((p) => ({ id: p.id, label: p.name }))]}
      />
      <Field label="Vendor (optional)" value={vendor} onChangeText={setVendor} />
      {error && <Banner text={error} />}
      <Button title="Add expense" variant="primary" busy={busy} onPress={() => void save()} style={{ minHeight: 54 }} />
    </Screen>
  )
}

/** A wrap of tappable chips: quicker than a picker for a handful of options. */
function Choice({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { id: string; label: string }[] }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.label}>{label}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {options.map((o) => {
          const on = o.id === value
          return (
            <Pressable
              key={o.id || 'none'}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              onPress={() => onChange(o.id)}
              style={{ paddingHorizontal: 12, minHeight: 40, justifyContent: 'center', borderRadius: 20, borderWidth: 1, borderColor: on ? C.brand : C.ruleStrong, backgroundColor: on ? C.brand : C.surface }}
            >
              <Text style={{ color: on ? '#fff' : C.ink, fontWeight: '600' }}>{o.label}</Text>
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}
