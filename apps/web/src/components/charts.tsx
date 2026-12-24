/**
 * Dashboard charts. Rules followed throughout:
 *  - one y-axis per chart; two measures of different scale get two charts
 *  - series colours come from the validated palette in a fixed order, and a
 *    colour belongs to the thing it names, not to its rank
 *  - text is never coloured with a series colour; a swatch beside it carries identity
 *  - every chart has a hover tooltip and a table view of the same numbers
 */
import { toMinor, type DashboardChartsDto, type TenantAnalyticsDto } from '@rental/shared'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { BEHAVIOUR_LABELS, OBLIGATION_STATUS_LABELS } from '@rental/shared'
import { STATUS_TONE, money, moneyCompact, monthLabel } from '../lib/format'
import { DataTable, EmptyState, Money, Panel, Pill, cx } from './ui'

const SERIES = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'] as const
// Money keeps its colours on every chart: what came in, what was due to (a quiet
// grey, since it is the yardstick and not a rival), and what is still owed.
const RECEIVED = '#0f7a59'
const EXPECTED = '#a9bab1'
const OWED = '#eb6834'
const OTHER = '#9aa5a0'
const GRID = '#e6ebe8'
const AXIS = '#b7c3bc'
const MUTED = '#56655c'

const rupees = (amount: string | null): number | null => (amount === null ? null : toMinor(amount) / 100)
const tick = { fontSize: 12, fill: MUTED }

// ───────────────────────── Frame ─────────────────────────

interface LegendItem {
  label: string
  color: string
}

function Legend({ items }: { items: LegendItem[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-2">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: item.color }} aria-hidden />
          {item.label}
        </li>
      ))}
    </ul>
  )
}

/** A chart with its title, legend, and a switch to the same numbers as a table. */
function ChartFrame({ title, note, legend, table, empty, children }: { title: string; note?: string; legend?: LegendItem[]; table: ReactNode; empty?: boolean; children: ReactNode }) {
  const [asTable, setAsTable] = useState(false)
  return (
    <Panel
      title={title}
      actions={
        !empty && (
          <button type="button" onClick={() => setAsTable((v) => !v)} className="text-[13px] font-medium text-brand hover:underline" aria-pressed={asTable}>
            {asTable ? 'Show chart' : 'Show as table'}
          </button>
        )
      }
    >
      {empty ? (
        <EmptyState title="Nothing to chart for this selection" />
      ) : asTable ? (
        <div className="max-h-72 overflow-auto">{table}</div>
      ) : (
        <>
          {(legend || note) && (
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              {legend ? <Legend items={legend} /> : <span />}
              {note && <span className="text-[13px] text-ink-3">{note}</span>}
            </div>
          )}
          {children}
        </>
      )}
    </Panel>
  )
}

function MiniTable({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <table className="ledger text-sm">
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={h} className={i > 0 ? 'right' : undefined}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, r) => (
          <tr key={r}>
            {row.map((cell, i) => (
              <td key={i} className={cx(i > 0 && 'right num')}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

interface TooltipEntry {
  name?: string | number
  value?: number | string | null
  color?: string
}

function MoneyTooltip({ active, payload, label }: { active?: boolean; payload?: TooltipEntry[]; label?: string | number }) {
  if (!active || !payload?.length) return null
  const rows = payload.filter((p) => typeof p.value === 'number' && p.value !== 0)
  return (
    <div className="rounded border border-rule bg-surface px-3 py-2 text-[13px] shadow-md">
      <p className="mb-1 font-medium text-ink">{label}</p>
      {(rows.length ? rows : payload).map((p) => (
        <p key={String(p.name)} className="flex items-center justify-between gap-4 text-ink-2">
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-sm" style={{ background: p.color }} aria-hidden />
            {p.name}
          </span>
          <span className="num font-medium text-ink">{typeof p.value === 'number' ? money(p.value.toFixed(2)) : '—'}</span>
        </p>
      ))}
    </div>
  )
}

// ───────────────────────── Expected vs collected ─────────────────────────

export function ExpectedVsCollected({ monthly }: { monthly: DashboardChartsDto['monthly'] }) {
  const data = monthly.map((m) => ({ month: monthLabel(m.month), Expected: rupees(m.expected), Collected: rupees(m.collected) }))
  const empty = monthly.every((m) => toMinor(m.expected) === 0 && toMinor(m.collected) === 0)
  return (
    <ChartFrame
      title="Rent expected and collected, by month"
      note="Expected by due date, collected by payment date"
      legend={[
        { label: 'Expected', color: EXPECTED },
        { label: 'Collected', color: RECEIVED },
      ]}
      empty={empty}
      table={<MiniTable head={['Month', 'Expected', 'Collected']} rows={monthly.map((m) => [monthLabel(m.month), money(m.expected), money(m.collected)])} />}
    >
      <ResponsiveContainer width="100%" height={260}>
        <BarChart data={data} barGap={2} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke={GRID} />
          <XAxis dataKey="month" tick={tick} tickLine={false} axisLine={{ stroke: AXIS }} interval="preserveStartEnd" />
          <YAxis tick={tick} tickLine={false} axisLine={false} width={56} tickFormatter={(v: number) => moneyCompact(v * 100)} />
          <Tooltip content={<MoneyTooltip />} cursor={{ fill: '#0f1f190d' }} />
          <Bar dataKey="Expected" fill={EXPECTED} radius={[4, 4, 0, 0]} maxBarSize={18} isAnimationActive={false} />
          <Bar dataKey="Collected" fill={RECEIVED} radius={[4, 4, 0, 0]} maxBarSize={18} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </ChartFrame>
  )
}

// ───────────────────────── Outstanding trend ─────────────────────────

export function OutstandingTrend({ monthly }: { monthly: DashboardChartsDto['monthly'] }) {
  const data = monthly.map((m) => ({ month: monthLabel(m.month), Outstanding: rupees(m.outstanding) }))
  const known = monthly.filter((m) => m.outstanding !== null)
  const empty = known.every((m) => toMinor(m.outstanding ?? '0') === 0)
  const lastIndex = known.length - 1
  return (
    <ChartFrame
      title="Outstanding rent at each month end"
      note="Unpaid rent on everything due by then"
      empty={empty}
      table={<MiniTable head={['Month', 'Outstanding']} rows={known.map((m) => [monthLabel(m.month), money(m.outstanding)])} />}
    >
      <ResponsiveContainer width="100%" height={260}>
        <LineChart data={data} margin={{ top: 20, right: 56, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke={GRID} />
          <XAxis dataKey="month" tick={tick} tickLine={false} axisLine={{ stroke: AXIS }} interval="preserveStartEnd" />
          <YAxis tick={tick} tickLine={false} axisLine={false} width={56} tickFormatter={(v: number) => moneyCompact(v * 100)} />
          <Tooltip content={<MoneyTooltip />} cursor={{ stroke: AXIS }} />
          <Line
            dataKey="Outstanding"
            stroke={OWED}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            isAnimationActive={false}
            connectNulls={false}
            // Only the latest point is marked and labelled; the tooltip and table carry the rest.
            dot={(props: { cx?: number; cy?: number; index?: number }) =>
              props.index === lastIndex && props.cx !== undefined && props.cy !== undefined ? (
                <circle key="end" cx={props.cx} cy={props.cy} r={4.5} fill={OWED} stroke="#ffffff" strokeWidth={2} />
              ) : (
                <g key={props.index} />
              )
            }
            activeDot={{ r: 5, stroke: '#ffffff', strokeWidth: 2 }}
          >
            <LabelList
              dataKey="Outstanding"
              position="right"
              content={(props: { x?: unknown; y?: unknown; index?: unknown; value?: unknown }) =>
                props.index === lastIndex && typeof props.value === 'number' ? (
                  <text x={Number(props.x) + 8} y={Number(props.y) + 4} fontSize={12} fill="#0f1f19" fontWeight={600}>
                    {moneyCompact(props.value * 100)}
                  </text>
                ) : null
              }
            />
          </Line>
        </LineChart>
      </ResponsiveContainer>
    </ChartFrame>
  )
}

// ───────────────────────── Expenses by category ─────────────────────────

export function ExpensesByMonth({ months, totals }: { months: DashboardChartsDto['monthlyExpenseByCategory']; totals: DashboardChartsDto['monthly'] }) {
  // A category keeps its colour whatever else is on screen: slots are given in
  // alphabetical order of name, not by size. Past eight, the smallest fold into "Other".
  const sums = new Map<string, number>()
  for (const m of months) for (const [name, amount] of Object.entries(m.byCategory)) sums.set(name, (sums.get(name) ?? 0) + toMinor(amount))
  const names = [...sums.keys()].sort((a, b) => a.localeCompare(b))
  const kept = names.length <= 8 ? names : [...names].sort((a, b) => (sums.get(b) ?? 0) - (sums.get(a) ?? 0)).slice(0, 7).sort((a, b) => a.localeCompare(b))
  const hasOther = kept.length < names.length
  const color = new Map(kept.map((name, i) => [name, SERIES[i] ?? OTHER]))

  const data = months.map((m) => {
    const row: Record<string, number | string> = { month: monthLabel(m.month) }
    let other = 0
    for (const [name, amount] of Object.entries(m.byCategory)) {
      if (color.has(name)) row[name] = toMinor(amount) / 100
      else other += toMinor(amount) / 100
    }
    if (hasOther) row.Other = other
    return row
  })
  const keys = hasOther ? [...kept, 'Other'] : kept

  return (
    <ChartFrame
      title="Expenses paid, by month and category"
      legend={keys.map((name) => ({ label: name, color: color.get(name) ?? OTHER }))}
      empty={names.length === 0}
      table={
        <MiniTable
          head={['Month', ...keys, 'Total']}
          rows={months.map((m, i) => [
            monthLabel(m.month),
            ...keys.map((k) => (typeof data[i]?.[k] === 'number' ? money((data[i]![k] as number).toFixed(2)) : '—')),
            money(totals[i]?.expenses ?? '0'),
          ])}
        />
      }
    >
      <ResponsiveContainer width="100%" height={260}>
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke={GRID} />
          <XAxis dataKey="month" tick={tick} tickLine={false} axisLine={{ stroke: AXIS }} interval="preserveStartEnd" />
          <YAxis tick={tick} tickLine={false} axisLine={false} width={56} tickFormatter={(v: number) => moneyCompact(v * 100)} />
          <Tooltip content={<MoneyTooltip />} cursor={{ fill: '#0f1f190d' }} />
          {keys.map((name, i) => (
            // The white stroke is the 2px surface gap that separates stacked segments.
            <Bar key={name} dataKey={name} stackId="expenses" fill={color.get(name) ?? OTHER} stroke="#ffffff" strokeWidth={2} maxBarSize={22} radius={i === keys.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </ChartFrame>
  )
}

// ───────────────────────── Income by property ─────────────────────────

export function IncomeByProperty({ rows }: { rows: DashboardChartsDto['propertyIncome'] }) {
  const top = [...rows].sort((a, b) => toMinor(b.collected) - toMinor(a.collected)).slice(0, 10)
  const data = top.map((r) => ({ name: r.name, Collected: toMinor(r.collected) / 100 }))
  const empty = rows.every((r) => toMinor(r.collected) === 0)
  return (
    <ChartFrame
      title="Rent collected, by property"
      empty={empty}
      table={<MiniTable head={['Property', 'Expected', 'Collected', 'Expenses', 'Net']} rows={rows.map((r) => [r.name, money(r.expected), money(r.collected), money(r.expenses), money(r.net)])} />}
    >
      <ResponsiveContainer width="100%" height={Math.max(120, data.length * 38 + 24)}>
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 72, bottom: 0, left: 0 }}>
          <XAxis type="number" hide />
          <YAxis type="category" dataKey="name" tick={{ fontSize: 13, fill: '#44534c' }} tickLine={false} axisLine={{ stroke: AXIS }} width={120} />
          <Tooltip content={<MoneyTooltip />} cursor={{ fill: '#0f1f190d' }} />
          <Bar dataKey="Collected" fill={RECEIVED} radius={[0, 4, 4, 0]} maxBarSize={18} isAnimationActive={false}>
            {data.map((d) => (
              <Cell key={d.name} />
            ))}
            <LabelList dataKey="Collected" position="right" formatter={(v: unknown) => (typeof v === 'number' ? moneyCompact(v * 100) : '')} style={{ fontSize: 12, fill: '#0f1f19', fontWeight: 600 }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </ChartFrame>
  )
}

// ───────────────────────── Figures that are not charts ─────────────────────────

/** A filled track. The unfilled part is a lighter step of the same hue, so the whole bar reads as one measure. */
export function Meter({ value, max = 100, label }: { value: number; max?: number; label: string }) {
  const pct = max === 0 ? 0 : Math.max(0, Math.min(100, (value / max) * 100))
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-received-track" role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-label={label}>
      <div className="h-full rounded-full bg-received" style={{ width: `${pct}%` }} />
    </div>
  )
}

export function OccupancyList({ rows }: { rows: DashboardChartsDto['occupancy'] }) {
  return (
    <Panel title="Occupancy, by property">
      {rows.length === 0 ? (
        <EmptyState title="No properties yet" />
      ) : (
        <ul className="space-y-3.5">
          {rows.map((row) => (
            <li key={row.propertyId}>
              <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
                <Link to={`/properties/${row.propertyId}`} className="truncate font-medium hover:text-brand hover:underline">
                  {row.name}
                </Link>
                <span className="num whitespace-nowrap text-ink-2">
                  {row.occupied} of {row.total} let{row.total > 0 ? `, ${row.rate}%` : ''}
                </span>
              </div>
              <Meter value={row.occupied} max={row.total} label={`${row.name}: ${row.occupied} of ${row.total} units let`} />
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

export function StatusBreakdown({ rows }: { rows: DashboardChartsDto['statusDistribution'] }) {
  const total = rows.reduce((sum, r) => sum + toMinor(r.amount), 0)
  return (
    <Panel title="Rent due in this period, by status">
      {rows.length === 0 ? (
        <EmptyState title="No rent falls due in this period" />
      ) : (
        <table className="ledger text-sm">
          <thead>
            <tr>
              <th>Status</th>
              <th className="right">Count</th>
              <th className="right">Amount</th>
              <th className="right">Share</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.status}>
                <td>
                  <Pill tone={STATUS_TONE[row.status]}>{OBLIGATION_STATUS_LABELS[row.status]}</Pill>
                </td>
                <td className="right num">{row.count}</td>
                <td className="right num">{money(row.amount)}</td>
                <td className="right num text-ink-2">{total === 0 ? '—' : `${Math.round((toMinor(row.amount) / total) * 100)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  )
}

export function ScoreMeter({ score }: { score: number | null }) {
  if (score === null) return <span className="text-[13px] text-ink-3">Not enough history</span>
  return (
    <div className="flex items-center gap-2">
      <span className="score num w-7 text-right font-semibold">{score}</span>
      <div className="w-24">
        <Meter value={score} label={`Reliability score ${score} out of 100`} />
      </div>
    </div>
  )
}

export function BehaviourLabels({ labels }: { labels: TenantAnalyticsDto['labels'] }) {
  const tone = { CONSISTENTLY_LATE: 'critical', REPEATED_OUTSTANDING: 'critical', DECLINING: 'serious', IMPROVING: 'good', PAYS_EARLY: 'good', RELIABLE: 'good', INSUFFICIENT_HISTORY: 'neutral' } as const
  return (
    <span className="flex flex-wrap gap-1">
      {labels.map((label) => (
        <Pill key={label} tone={tone[label]}>
          {BEHAVIOUR_LABELS[label]}
        </Pill>
      ))}
    </span>
  )
}

export function TenantPerformance({ rows }: { rows: TenantAnalyticsDto[] }) {
  return (
    <Panel title="Tenant reliability, lowest first" flush actions={<Link to="/analytics" className="text-[13px] font-medium text-brand hover:underline">All tenants</Link>}>
      <DataTable
        rows={rows}
        rowKey={(row) => row.tenantId}
        empty={<EmptyState title="No tenant has enough payment history to score yet" body="A score appears once a tenant has three rents that are either paid or overdue." />}
        columns={[
          {
            key: 'tenant',
            header: 'Tenant',
            phone: 'title',
            cell: (row) => (
              <Link to={`/tenants/${row.tenantId}`} className="font-medium hover:text-brand hover:underline">
                {row.fullName}
              </Link>
            ),
          },
          { key: 'score', header: 'Reliability', cell: (row) => <ScoreMeter score={row.reliabilityScore} /> },
          { key: 'ontime', header: 'On time', align: 'right', phone: 'meta', phoneLabel: 'Paid on time', cell: (row) => <span className="num">{`${row.onTimeCount} of ${row.assessedCount}`}</span> },
          { key: 'out', header: 'Outstanding', align: 'right', phone: 'figure', phoneLabel: 'outstanding', cell: (row) => <Money value={row.outstanding} strong={row.outstanding !== '0.00'} /> },
          { key: 'labels', header: 'Assessment', cell: (row) => <BehaviourLabels labels={row.labels} /> },
        ]}
      />
    </Panel>
  )
}
