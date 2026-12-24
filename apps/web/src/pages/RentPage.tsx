import { OBLIGATION_STATUSES, OBLIGATION_STATUS_LABELS, type ObligationDto, type PropertyDto } from '@rental/shared'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { PaymentDialog } from '../components/PaymentDialog'
import { Async, Button, DataTable, DateRange, EmptyState, Filters, Money, PageHeader, Pagination, Panel, SearchInput, Select, StatusPill, Toolbar, useDebounced } from '../components/ui'
import { useAuth } from '../lib/auth'
import { date } from '../lib/format'
import { useList } from '../lib/hooks'

const VIEWS = [
  { id: 'OPEN', label: 'Still owed' },
  { id: 'OVERDUE', label: 'Overdue' },
  { id: 'PAID', label: 'Paid' },
  { id: '', label: 'Everything' },
] as const

export function RentPage() {
  const { can } = useAuth()
  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [paying, setPaying] = useState<ObligationDto | null>(null)
  const term = useDebounced(search)

  const view = params.get('view') ?? 'OPEN'
  const status = params.get('status') ?? ''
  const propertyId = params.get('propertyId') ?? ''
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    // An exact status and a grouping answer the same question; choosing one clears the other.
    if (key === 'status' && value) next.set('view', '')
    if (key === 'view' && value) next.delete('status')
    setParams(next, { replace: true })
    setPage(1)
  }

  const properties = useList<PropertyDto>('/properties', { pageSize: 100 })
  const dues = useList<ObligationDto>('/obligations', { view: status ? '' : view, status, propertyId, from, to, search: term, page, pageSize: 25 })

  return (
    <>
      <PageHeader title="Rent due" subtitle="Every rent that has been raised, with what has been paid against it." />
      <Toolbar>
        <div className="flex w-full overflow-hidden rounded border border-rule-strong sm:w-auto" role="group" aria-label="Show">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={!status && view === v.id}
              onClick={() => update('view', v.id)}
              className={`h-10 flex-1 border-r border-rule-strong px-2 text-sm font-medium whitespace-nowrap last:border-r-0 sm:flex-none sm:px-3 ${!status && view === v.id ? 'bg-brand text-white' : 'bg-surface text-ink-2 hover:bg-sunken'}`}
            >
              {v.label}
            </button>
          ))}
        </div>
        <SearchInput value={search} onChange={(v) => (setSearch(v), setPage(1))} placeholder="Search by tenant or unit" />
        <Filters active={[status, propertyId, from, to].filter(Boolean).length}>
          <Select value={status} onChange={(e) => update('status', e.target.value)} className="sm:w-44" aria-label="Exact status">
            <option value="">Any status</option>
            {OBLIGATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {OBLIGATION_STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
          <Select value={propertyId} onChange={(e) => update('propertyId', e.target.value)} className="sm:w-48" aria-label="Property">
            <option value="">All properties</option>
            {properties.data?.data.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <DateRange label="Due from" from={from} to={to} onFrom={(v) => update('from', v)} onTo={(v) => update('to', v)} />
        </Filters>
      </Toolbar>

      <Panel flush>
        <Async query={dues}>
          {(result) => (
            <>
              <DataTable
                rows={result.data}
                rowKey={(o) => o.id}
                empty={<EmptyState title="No rent matches these filters" body={view === 'OVERDUE' && !status ? 'Nothing is overdue.' : 'Try a wider date range or a different status.'} />}
                columns={[
                  {
                    key: 'tenant',
                    header: 'Tenant',
                    phone: 'title',
                    cell: (o) => (
                      <>
                        <Link to={`/tenants/${o.tenant.id}`} className="font-medium hover:text-brand hover:underline">
                          {o.tenant.fullName}
                        </Link>
                        <Link to={`/leases/${o.leaseId}`} className="block text-[13px] text-ink-2 hover:underline">
                          {o.unit.name}, {o.property.name}
                        </Link>
                      </>
                    ),
                  },
                  {
                    key: 'due',
                    header: 'Due',
                    phone: 'meta',
                    phoneLabel: 'Due',
                    cell: (o) => (
                      <>
                        <span className="num whitespace-nowrap">{date(o.dueDate)}</span>
                        {o.daysOverdue > 0 && <span className="block text-[12.5px] text-critical-ink">{o.daysOverdue} day{o.daysOverdue === 1 ? '' : 's'} overdue</span>}
                        {o.lateDaysBeyondGrace !== null && o.lateDaysBeyondGrace > 0 && <span className="block text-[12.5px] text-ink-3">paid {o.lateDaysBeyondGrace} day{o.lateDaysBeyondGrace === 1 ? '' : 's'} late</span>}
                      </>
                    ),
                  },
                  { key: 'period', header: 'Period', wide: true, cell: (o) => `${date(o.periodStart)} to ${date(o.periodEnd)}` },
                  { key: 'expected', header: 'Rent', align: 'right', wide: true, cell: (o) => <Money value={o.expectedAmount} /> },
                  { key: 'paid', header: 'Paid', align: 'right', wide: true, cell: (o) => <Money value={o.paidAmount} /> },
                  { key: 'out', header: 'Outstanding', align: 'right', phone: 'figure', phoneLabel: 'outstanding', cell: (o) => <Money value={o.outstandingAmount} strong={o.outstandingAmount !== '0.00'} /> },
                  { key: 'status', header: 'Status', cell: (o) => <StatusPill status={o.status} overdue={o.isOverdue} /> },
                  {
                    key: 'pay',
                    header: '',
                    phone: 'action',
                    align: 'right',
                    cell: (o) =>
                      o.outstandingAmount !== '0.00' && can('payments.record') ? (
                        <Button size="sm" onClick={() => setPaying(o)}>
                          Record payment
                        </Button>
                      ) : null,
                  },
                ]}
              />
              <Pagination meta={result.meta} onPage={setPage} />
            </>
          )}
        </Async>
      </Panel>
      {paying && <PaymentDialog leaseId={paying.leaseId} obligationIds={[paying.id]} onClose={() => setPaying(null)} />}
    </>
  )
}
