import type { DashboardChartsDto, DashboardSummaryDto, ObligationDto } from '@rental/shared'
import { useState } from 'react'
import { Link } from 'react-router'
import { ExpectedVsCollected, ExpensesByMonth, IncomeByProperty, Meter, OccupancyList, OutstandingTrend, StatusBreakdown, TenantPerformance } from '../components/charts'
import { DEFAULT_FILTER, FilterBar, filterQuery, type ReportFilterState } from '../components/FilterBar'
import { PaymentDialog } from '../components/PaymentDialog'
import { Async, Banner, Button, EmptyState, Money, PageHeader, Panel, StatusPill } from '../components/ui'
import { useAuth } from '../lib/auth'
import { date, money } from '../lib/format'
import { useGet, useList } from '../lib/hooks'

export function DashboardPage() {
  const { can, session } = useAuth()
  const [filter, setFilter] = useState<ReportFilterState>(DEFAULT_FILTER)
  const showMoney = can('reports.view')
  const query = filterQuery(filter)

  return (
    <>
      <PageHeader title="Overview" subtitle={showMoney ? undefined : `Signed in as ${session?.user.name}. Here is what needs collecting.`} />
      {showMoney && <FilterBar value={filter} onChange={setFilter} />}
      {showMoney && query === null && <Banner tone="info">Choose both a start and an end date.</Banner>}
      {showMoney && query !== null && <Figures query={query} />}
      {can('obligations.view') && <NeedsAttention propertyId={filter.propertyId} />}
      {showMoney && query !== null && <Charts query={query} />}
    </>
  )
}

function Figures({ query }: { query: Record<string, string> }) {
  const summary = useGet<DashboardSummaryDto>('/dashboard/summary', query)
  return (
    <Async query={summary} rows={6}>
      {(s) => (
        <div className="mb-4 space-y-4">
          <section className="grid overflow-hidden rounded-md border border-rule bg-surface lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            {/* The one headline: how much of the rent that fell due has come in. */}
            <div className="border-b border-rule p-5 lg:border-r lg:border-b-0">
              <p className="text-sm text-ink-2">Rent collected</p>
              <p className="mt-1 text-[52px] leading-none font-semibold tracking-tight">{money(s.money.collectedRent)}</p>
              <p className="mt-3 text-sm text-ink-2">
                {date(s.filter.from)} to {date(s.filter.to)}
              </p>
              <div className="mt-4">
                <div className="mb-1.5 flex items-baseline justify-between text-sm">
                  <span className="text-ink-2">
                    Of <span className="num font-medium text-ink">{money(s.money.expectedRent)}</span> that fell due
                  </span>
                  <span className="num font-semibold">{s.money.collectionRate === null ? '—' : `${s.money.collectionRate}% paid`}</span>
                </div>
                <Meter value={s.money.collectionRate ?? 0} label="Share of rent due in this period that has been paid" />
              </div>
            </div>
            {/* gap-px over a rule-coloured ground draws hairlines between cells at every breakpoint. */}
            <dl className="grid grid-cols-2 gap-px bg-rule sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4">
              <Figure label="Outstanding" value={s.money.outstandingRent} note="Unpaid rent that is due" />
              <Figure label="Overdue" value={s.money.overdueRent} note="Past the grace period" alert={s.money.overdueRent !== '0.00'} />
              <Figure label="Expenses paid" value={s.money.expenses} note="In this period" />
              <Figure label="Net cash flow" value={s.money.netCashFlow} note="Collected less expenses" />
            </dl>
          </section>

          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-rule bg-rule sm:grid-cols-3 lg:grid-cols-6">
            <Count label="Properties" value={s.portfolio.properties} />
            <Count label="Units" value={s.portfolio.units} />
            <Count label="Occupied" value={s.portfolio.occupiedUnits} note={`${s.portfolio.occupancyRate}% of units`} />
            <Count label="Vacant" value={s.portfolio.vacantUnits} />
            <Count label="Active tenants" value={s.portfolio.activeTenants} />
            <div className="bg-surface p-4">
              <dt className="text-[13px] text-ink-3">Deposits held</dt>
              <dd className="num mt-1 text-xl font-semibold">{money(s.money.depositsHeld)}</dd>
              <p className="mt-0.5 text-[12.5px] text-ink-3">Not income</p>
            </div>
          </dl>
        </div>
      )}
    </Async>
  )
}

function Figure({ label, value, note, alert }: { label: string; value: string; note: string; alert?: boolean }) {
  return (
    <div className="bg-surface p-4">
      <dt className="flex items-center gap-1.5 text-[13px] text-ink-3">
        {alert && <span className="h-1.5 w-1.5 rounded-full bg-critical" aria-hidden />}
        {label}
      </dt>
      <dd className="num mt-1 text-[22px] leading-tight font-semibold">{money(value)}</dd>
      <p className="mt-0.5 text-[12.5px] text-ink-3">{note}</p>
    </div>
  )
}

function Count({ label, value, note }: { label: string; value: number; note?: string }) {
  return (
    <div className="bg-surface p-4">
      <dt className="text-[13px] text-ink-3">{label}</dt>
      <dd className="mt-1 text-xl font-semibold">{value}</dd>
      {note && <p className="mt-0.5 text-[12.5px] text-ink-3">{note}</p>}
    </div>
  )
}

/** Overdue rent, oldest first, each with a way to record the payment straight away. */
function NeedsAttention({ propertyId }: { propertyId: string }) {
  const { can } = useAuth()
  const [paying, setPaying] = useState<ObligationDto | null>(null)
  const overdue = useList<ObligationDto>('/obligations', { view: 'OVERDUE', pageSize: 8, ...(propertyId ? { propertyId } : {}) })
  const dueToday = useList<ObligationDto>('/obligations', { status: 'DUE_TODAY', pageSize: 8, ...(propertyId ? { propertyId } : {}) })

  const row = (o: ObligationDto) => (
    <li key={o.id} className="flex items-center justify-between gap-3 border-b border-rule px-4 py-2.5 last:border-b-0">
      <div className="min-w-0">
        <Link to={`/tenants/${o.tenant.id}`} className="block truncate font-medium hover:text-brand hover:underline">
          {o.tenant.fullName}
        </Link>
        <p className="truncate text-[13px] text-ink-2">
          {o.unit.name}, {o.property.name} · due {date(o.dueDate)}
          {o.daysOverdue > 0 ? ` · ${o.daysOverdue} day${o.daysOverdue === 1 ? '' : 's'} overdue` : ''}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <div className="text-right">
          <Money value={o.outstandingAmount} strong />
          <div className="mt-0.5 hidden sm:block">
            <StatusPill status={o.status} overdue={o.isOverdue} />
          </div>
        </div>
        {can('payments.record') && (
          <Button size="sm" onClick={() => setPaying(o)}>
            Record payment
          </Button>
        )}
      </div>
    </li>
  )

  return (
    <div className="mb-4 grid gap-4 lg:grid-cols-2">
      <Panel
        title="Overdue rent"
        flush
        actions={
          <Link to="/rent?view=OVERDUE" className="text-[13px] font-medium text-brand hover:underline">
            {overdue.data ? `All ${overdue.data.meta.total}` : 'All'}
          </Link>
        }
      >
        <Async query={overdue} rows={3}>
          {(page) => (page.data.length === 0 ? <EmptyState title="Nothing is overdue" body="Every rent that has fallen due is paid or still within its grace period." /> : <ul>{page.data.map(row)}</ul>)}
        </Async>
      </Panel>
      <Panel title="Due today" flush>
        <Async query={dueToday} rows={3}>
          {(page) => (page.data.length === 0 ? <EmptyState title="No rent falls due today" /> : <ul>{page.data.map(row)}</ul>)}
        </Async>
      </Panel>
      {paying && <PaymentDialog leaseId={paying.leaseId} obligationId={paying.id} onClose={() => setPaying(null)} />}
    </div>
  )
}

function Charts({ query }: { query: Record<string, string> }) {
  const { can } = useAuth()
  const charts = useGet<DashboardChartsDto>('/dashboard/charts', query)
  return (
    <Async query={charts} rows={8}>
      {(c) => (
        <div className="grid gap-4 lg:grid-cols-2">
          <ExpectedVsCollected monthly={c.monthly} />
          <OutstandingTrend monthly={c.monthly} />
          <IncomeByProperty rows={c.propertyIncome} />
          <ExpensesByMonth months={c.monthlyExpenseByCategory} totals={c.monthly} />
          <OccupancyList rows={c.occupancy} />
          <StatusBreakdown rows={c.statusDistribution} />
          {can('analytics.view') && (
            <div className="lg:col-span-2">
              <TenantPerformance rows={c.tenantPerformance} />
            </div>
          )}
        </div>
      )}
    </Async>
  )
}
