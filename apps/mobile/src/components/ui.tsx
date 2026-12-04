import { OBLIGATION_STATUS_LABELS, type ObligationStatus } from '@rental/shared'
import type { UseQueryResult } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewStyle } from 'react-native'
import { errorMessage } from '@/lib/api'
import { STATUS_TONE, money, type Tone } from '@/lib/format'

/** Same palette as the web app, so both read as one product. */
export const C = {
  plane: '#f1f4f2',
  surface: '#ffffff',
  sunken: '#f7f9f8',
  rule: '#dde4df',
  ruleStrong: '#b7c3bc',
  ink: '#0f1f19',
  ink2: '#44534c',
  ink3: '#6d7a73',
  brand: '#0d4f3c',
  brandStrong: '#093b2d',
  brandWash: '#e4efea',
  critical: '#d03b3b',
  criticalInk: '#8c1d1d',
  criticalWash: '#fbe4e4',
  meterTrack: '#cde2fb',
  meterFill: '#2a78d6',
}

const TONES: Record<Tone, { bg: string; fg: string; dot: string }> = {
  good: { bg: '#e6f4e6', fg: '#0a560a', dot: '#0ca30c' },
  warn: { bg: '#fdf1d2', fg: '#6a4800', dot: '#fab219' },
  serious: { bg: '#fce7dd', fg: '#873212', dot: '#ec835a' },
  critical: { bg: C.criticalWash, fg: C.criticalInk, dot: C.critical },
  neutral: { bg: C.plane, fg: C.ink2, dot: C.ink3 },
  info: { bg: '#e2edfb', fg: '#184f95', dot: '#2a78d6' },
}

export function Screen({ children, onRefresh, refreshing }: { children: ReactNode; onRefresh?: () => void; refreshing?: boolean }) {
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: C.plane }}
      contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 14 }}
      keyboardShouldPersistTaps="handled"
      refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={C.brand} /> : undefined}
    >
      {children}
    </ScrollView>
  )
}

export function Card({ title, children, right, flush }: { title?: string; children: ReactNode; right?: ReactNode; flush?: boolean }) {
  return (
    <View style={s.card}>
      {(title || right) && (
        <View style={s.cardHead}>
          <Text style={s.cardTitle}>{title}</Text>
          {right}
        </View>
      )}
      <View style={flush ? undefined : { padding: 14 }}>{children}</View>
    </View>
  )
}

export function Button({ title, onPress, variant = 'secondary', busy, disabled, style }: { title: string; onPress: () => void; variant?: 'primary' | 'secondary' | 'danger'; busy?: boolean; disabled?: boolean; style?: ViewStyle }) {
  const primary = variant === 'primary'
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy }}
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => [
        s.button,
        primary ? { backgroundColor: pressed ? C.brandStrong : C.brand, borderColor: C.brand } : { backgroundColor: pressed ? C.sunken : C.surface, borderColor: variant === 'danger' ? C.critical : C.ruleStrong },
        (disabled || busy) && { opacity: 0.55 },
        style,
      ]}
    >
      {busy ? <ActivityIndicator color={primary ? '#fff' : C.brand} /> : <Text style={[s.buttonText, { color: primary ? '#fff' : variant === 'danger' ? C.criticalInk : C.ink }]}>{title}</Text>}
    </Pressable>
  )
}

export function Field({ label, error, ...input }: TextInputProps & { label: string; error?: string | undefined }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={s.label}>{label}</Text>
      <TextInput placeholderTextColor={C.ink3} style={[s.input, error ? { borderColor: C.critical } : null]} accessibilityLabel={label} {...input} />
      {error ? <Text style={{ color: C.criticalInk, fontSize: 13 }}>{error}</Text> : null}
    </View>
  )
}

export function Segmented<T extends string>({ options, value, onChange }: { options: { id: T; label: string }[]; value: T; onChange: (id: T) => void }) {
  return (
    <View style={s.segmented} accessibilityRole="radiogroup">
      {options.map((o, i) => (
        <Pressable
          key={o.id}
          accessibilityRole="radio"
          accessibilityState={{ selected: o.id === value }}
          onPress={() => onChange(o.id)}
          style={[s.segment, i > 0 && { borderLeftWidth: 1, borderLeftColor: C.ruleStrong }, o.id === value && { backgroundColor: C.brand }]}
        >
          <Text style={{ fontWeight: '600', fontSize: 13, color: o.id === value ? '#fff' : C.ink2 }}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  )
}

export function Pill({ tone = 'neutral', label }: { tone?: Tone; label: string }) {
  const t = TONES[tone]
  return (
    <View style={[s.pill, { backgroundColor: t.bg }]}>
      <View style={[s.dot, { backgroundColor: t.dot }]} />
      <Text style={{ color: t.fg, fontSize: 12, fontWeight: '600' }}>{label}</Text>
    </View>
  )
}

export function StatusPill({ status, overdue }: { status: ObligationStatus; overdue?: boolean }) {
  const partOverdue = status === 'PARTIALLY_PAID' && overdue
  return <Pill tone={partOverdue ? 'critical' : STATUS_TONE[status]} label={partOverdue ? 'Part paid, overdue' : OBLIGATION_STATUS_LABELS[status]} />
}

export const Money = ({ value, size = 15, bold }: { value: string | null | undefined; size?: number; bold?: boolean }) => (
  <Text style={{ fontSize: size, fontWeight: bold ? '700' : '400', color: C.ink, fontVariant: ['tabular-nums'] }}>{money(value)}</Text>
)

export function Row({ title, subtitle, right, onPress }: { title: string; subtitle?: string; right?: ReactNode; onPress?: () => void }) {
  const body = (
    <View style={s.row}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={s.rowTitle} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={s.rowSub} numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right ? <View style={{ alignItems: 'flex-end', gap: 4 }}>{right}</View> : null}
    </View>
  )
  return onPress ? (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => pressed && { backgroundColor: C.sunken }}>
      {body}
    </Pressable>
  ) : (
    body
  )
}

export function Empty({ title, body }: { title: string; body?: string }) {
  return (
    <View style={{ padding: 24, alignItems: 'center' }}>
      <Text style={{ fontWeight: '600', color: C.ink }}>{title}</Text>
      {body ? <Text style={{ color: C.ink2, marginTop: 4, textAlign: 'center' }}>{body}</Text> : null}
    </View>
  )
}

export function Banner({ tone = 'critical', text }: { tone?: Tone; text: string }) {
  const t = TONES[tone]
  return (
    <View style={{ backgroundColor: t.bg, borderRadius: 6, padding: 12 }} accessibilityRole="alert">
      <Text style={{ color: t.fg }}>{text}</Text>
    </View>
  )
}

/** Loading, error and data states for one server read. */
export function Async<T>({ query, children }: { query: UseQueryResult<T>; children: (data: T) => ReactNode }) {
  if (query.isPending) return <ActivityIndicator style={{ padding: 24 }} color={C.brand} />
  if (query.isError)
    return (
      <View style={{ padding: 16, gap: 10 }}>
        <Banner text={errorMessage(query.error)} />
        <Button title="Try again" onPress={() => void query.refetch()} />
      </View>
    )
  return <>{children(query.data)}</>
}

export function Meter({ value, max = 100 }: { value: number; max?: number }) {
  const pct = max === 0 ? 0 : Math.max(0, Math.min(100, (value / max) * 100))
  return (
    <View style={{ height: 8, borderRadius: 4, backgroundColor: C.meterTrack, overflow: 'hidden' }} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max, now: value }}>
      <View style={{ height: 8, width: `${pct}%`, backgroundColor: C.meterFill, borderRadius: 4 }} />
    </View>
  )
}

export const s = StyleSheet.create({
  card: { backgroundColor: C.surface, borderRadius: 8, borderWidth: 1, borderColor: C.rule, overflow: 'hidden' },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 11, borderBottomWidth: 1, borderBottomColor: C.rule },
  cardTitle: { fontSize: 15, fontWeight: '700', color: C.ink },
  button: { minHeight: 46, borderRadius: 6, borderWidth: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  buttonText: { fontSize: 15, fontWeight: '600' },
  label: { fontSize: 13, fontWeight: '600', color: C.ink2 },
  input: { minHeight: 46, borderWidth: 1, borderColor: C.ruleStrong, borderRadius: 6, paddingHorizontal: 12, fontSize: 16, color: C.ink, backgroundColor: C.surface },
  segmented: { flexDirection: 'row', borderWidth: 1, borderColor: C.ruleStrong, borderRadius: 6, overflow: 'hidden' },
  segment: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', backgroundColor: C.surface },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, alignSelf: 'flex-start' },
  dot: { width: 6, height: 6, borderRadius: 3 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.rule },
  rowTitle: { fontSize: 15, fontWeight: '600', color: C.ink },
  rowSub: { fontSize: 13, color: C.ink2, marginTop: 2 },
})
