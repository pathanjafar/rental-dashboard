import { addDays, type DashboardChartsDto, type DashboardSummaryDto, type ObligationDto } from '@rental/shared'
import { useState } from 'react'
import { Link } from 'react-router'
import { ExpectedVsCollected, ExpensesByMonth, IncomeByProperty, Meter, OccupancyList, OutstandingTrend, StatusBreakdown, TenantPerformance } from '../components/charts'
import { DEFAULT_FILTER, FilterBar, filterQuery, type ReportFilterState } from '../components/FilterBar'
import { PaymentDialog } from '../components/PaymentDialog'
import { Register } from '../components/Register'
import { Async, Banner, Button, Money, PageHeader, Panel, cx } from '../components/ui'
import { useAuth } from '../lib/auth'
import { date, money, todayLocal } from '../lib/format'
import { useGet, useList } from '../lib/hooks'

export function DashboardPage() {
  const { can, session } = useAuth()
  const [filter, setFilter] = useState<ReportFilterState>(DEFAULT_FILTER)
  const showMoney = can('reports.view')
  const query = filterQuery(filter)

  return (
    <>
      <PageHeader
        title="Overview"
        subtitle={showMoney ? undefined : `Signed in as ${session?.user.name}. Here is what needs collecting.`}
        filters={showMoney && <FilterBar value={filter} onChange={setFilter} />}
      />
      {showMoney && query === null && (
        <div className="mb-4">
          <Banner tone="info">Choose both a start and an end date.</Banner>
        </div>
      )}
      {showMoney && query !== null && <Statement query={query} />}
      {can('obligations.view') && <Register propertyId={filter.propertyId} />}
      {can('obligations.view') && <ComingUp propertyId={filter.propertyId} />}
      {showMoney && query !== null && <Charts query={query} />}
    </>
  )
}

/** The period in one line: what came in, how much of what fell due that covers, and where the rest went. */
function Statement({ query }: { query: Record<string, string> }) {
  const summary = useGet<DashboardSummaryDto>('/dashboard/summary', query)
  return (
    <Async query={summary} rows={3}>
      {(s) => (
        <section className="mb-6" aria-label="Summary">
          <div className="grid grid-cols-1 gap-x-10 gap-y-5 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] xl:items-end">
            <div>
              <p className="flex flex-wrap items-baseline gap-x-2.5 text-ink-2">
                <span className="figure text-[44px] leading-none font-bold text-ink">{money(s.money.collectedRent)}</span>
                <span>
                  collected, {date(s.filter.from)} to {date(s.filter.to)}
                </span>
              </p>
              <div className="mt-2.5">
                <Meter value={s.money.collectionRate ?? 0} label="Share of rent due in this period that has been paid" />
              </div>
              <p className="mt-1.5 text-[15px] text-ink-2">
                {s.money.collectionRate === null ? 'No rent fell due in this period' : `${s.money.collectionRate}% of the ${money(s.money.expectedRent)} that fell due is paid`}
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
              <Figure label="Outstanding" value={s.money.outstandingRent} note="Rent due and unpaid" />
              <Figure label="Overdue" value={s.money.overdueRent} note="Past the grace period" alert={s.money.overdueRent !== '0.00'} />
              <Figure label="Expenses" value={s.money.expenses} note="Paid in this period" />
              <Figure label="Net cash flow" value={s.money.netCashFlow} note="Collected less expenses" />
            </dl>
          </div>
          <p className="mt-4 text-[15px] text-ink-2">
            {count(s.portfolio.properties, 'property', 'properties')}, {s.portfolio.occupiedUnits} of {count(s.portfolio.units, 'unit', 'units')} let, {count(s.portfolio.activeTenants, 'active tenant', 'active tenants')}. {money(s.money.depositsHeld)} held in deposits, which is not income.
          </p>
        </section>
      )}
    </Async>
  )
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

function Figure({ label, value, note, alert }: { label: string; value: string; note: string; alert?: boolean }) {
  return (
    <div>
      <dt className="text-[15px] text-ink-2">{label}</dt>
      <dd className={cx('figure text-[27px] leading-tight font-semibold', alert && 'text-critical-ink')}>{money(value)}</dd>
      <p className="text-[13.5px] leading-snug text-ink-3">{note}</p>
    </div>
  )
}

/** Rent falling due from today to the end of the week, so it can be asked for in time. */
function ComingUp({ propertyId }: { propertyId: string }) {
  const { can } = useAuth()
  const [paying, setPaying] = useState<ObligationDto | null>(null)
  const today = todayLocal()
  const weekEnd = addDays(today, 6)
  const scope: Record<string, string> = propertyId ? { propertyId } : {}
  const coming = useList<ObligationDto>('/obligations', { view: 'OPEN', from: today, to: weekEnd, pageSize: 6, ...scope })

  return (
    <Panel
      title="Due in the next 7 days"
      flush
      className="mb-4"
      actions={
        <Link to={`/rent?${new URLSearchParams({ view: 'OPEN', from: today, to: weekEnd, ...scope }).toString()}`} className="text-sm font-medium text-brand hover:underline">
          {coming.data && coming.data.meta.total > coming.data.data.length ? `See all ${coming.data.meta.total}` : 'See all'}
        </Link>
      }
    >
      <Async query={coming} rows={2}>
        {(page) =>
          page.data.length === 0 ? (
            <p className="px-4 pb-4 text-[15px] text-ink-2">No rent falls due this week.</p>
          ) : (
            <ul className="grid grid-cols-1 gap-x-8 px-4 pb-2 md:grid-cols-2 xl:grid-cols-3">
              {page.data.map((o) => (
                <li key={o.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <Link to={`/tenants/${o.tenant.id}`} className="block truncate font-medium hover:text-brand hover:underline">
                      {o.tenant.fullName}
                    </Link>
                    <p className="truncate text-sm text-ink-2">
                      <Money value={o.outstandingAmount} /> {o.dueDate === today ? 'due today' : `due ${date(o.dueDate)}`}
                    </p>
                  </div>
                  {can('payments.record') && (
                    <Button size="sm" onClick={() => setPaying(o)}>
                      Record payment
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </Async>
      {paying && <PaymentDialog leaseId={paying.leaseId} obligationIds={[paying.id]} onClose={() => setPaying(null)} />}
    </Panel>
  )
}

function Charts({ query }: { query: Record<string, string> }) {
  const { can } = useAuth()
  const charts = useGet<DashboardChartsDto>('/dashboard/charts', query)
  return (
    <Async query={charts} rows={8}>
      {(c) => (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <ExpectedVsCollected monthly={c.monthly} />
          <OutstandingTrend monthly={c.monthly} />
          <IncomeByProperty rows={c.propertyIncome} />
          <OccupancyList rows={c.occupancy} />
          <ExpensesByMonth months={c.monthlyExpenseByCategory} totals={c.monthly} />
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
