import type { ExportType, RentRollRowDto } from '@rental/shared'
import { Download } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { DEFAULT_FILTER, FilterBar, filterQuery, type ReportFilterState } from '../components/FilterBar'
import { Async, Banner, Button, DataTable, EmptyState, Money, PageHeader, Panel, useToast } from '../components/ui'
import { download, errorMessage } from '../lib/api'
import { useAuth } from '../lib/auth'
import { date } from '../lib/format'
import { useGet } from '../lib/hooks'

const EXPORTS: { type: ExportType; title: string; body: string; needsProperty?: boolean; needsAnalytics?: boolean; usesDates: boolean }[] = [
  { type: 'payments', title: 'Payments received', body: 'Every payment in the period, by the date it was received.', usesDates: true },
  { type: 'obligations', title: 'Rent due', body: 'Every rent that fell due in the period, with what was paid and its status.', usesDates: true },
  { type: 'expenses', title: 'Expenses paid', body: 'Every expense in the period, by the date it was paid.', usesDates: true },
  { type: 'property', title: 'Property report', body: 'Expected, collected, outstanding and expenses for one property, unit by unit.', needsProperty: true, usesDates: true },
  { type: 'rent-roll', title: 'Rent roll', body: 'Every active lease as of today: tenant, rent, next due date and balance.', usesDates: false },
  { type: 'tenant-analytics', title: 'Tenant payment behaviour', body: 'Reliability score and the figures behind it for each tenant.', needsAnalytics: true, usesDates: false },
]

export function ReportsPage() {
  const { can } = useAuth()
  const toast = useToast()
  const [filter, setFilter] = useState<ReportFilterState>(DEFAULT_FILTER)
  const [busy, setBusy] = useState<string | null>(null)
  const query = filterQuery(filter)
  const rentRoll = useGet<RentRollRowDto[]>('/reports/rent-roll', filter.propertyId ? { propertyId: filter.propertyId } : {})

  const run = async (type: ExportType, format: 'pdf' | 'xlsx') => {
    if (!query) return
    setBusy(`${type}-${format}`)
    try {
      await download('/reports/export', { ...query, type, format })
    } catch (err) {
      toast(errorMessage(err), 'critical')
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <PageHeader title="Reports" subtitle="Download as Excel to work with the figures, or as PDF to print or share." filters={<FilterBar value={filter} onChange={setFilter} />} />
      {query === null && <Banner tone="info">Choose both a start and an end date.</Banner>}

      <Panel flush className="mb-4">
        <ul>
          {EXPORTS.filter((e) => !e.needsAnalytics || can('analytics.view')).map((e) => {
            const blocked = query === null || (e.needsProperty && !filter.propertyId)
            return (
              <li key={e.type} className="flex flex-wrap items-center justify-between gap-3 border-b border-rule px-4 py-3 last:border-b-0">
                <div className="min-w-0">
                  <p className="font-medium">{e.title}</p>
                  <p className="text-sm text-ink-2">
                    {e.body}
                    {e.needsProperty && !filter.propertyId ? ' Choose a property above first.' : ''}
                    {!e.usesDates ? ' The period above does not apply.' : ''}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" disabled={blocked} busy={busy === `${e.type}-xlsx`} icon={<Download size={14} aria-hidden />} onClick={() => void run(e.type, 'xlsx')}>
                    Excel
                  </Button>
                  <Button size="sm" disabled={blocked} busy={busy === `${e.type}-pdf`} icon={<Download size={14} aria-hidden />} onClick={() => void run(e.type, 'pdf')}>
                    PDF
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      </Panel>

      <Panel title="Rent roll, as of today" flush>
        <Async query={rentRoll}>
          {(rows) => (
            <DataTable
              rows={rows}
              rowKey={(r) => r.leaseId}
              empty={<EmptyState title="No active leases" />}
              columns={[
                {
                  key: 'unit',
                  header: 'Unit',
                  phone: 'title',
                  cell: (r) => (
                    <>
                      <Link to={`/leases/${r.leaseId}`} className="font-medium hover:text-brand hover:underline">
                        {r.unitName}
                      </Link>
                      <span className="block text-[13px] text-ink-2">{r.propertyName}</span>
                    </>
                  ),
                  footer: `${rows.length} lease${rows.length === 1 ? '' : 's'}`,
                },
                {
                  key: 'tenant',
                  header: 'Tenant',
                  cell: (r) => (
                    <>
                      {r.tenantName}
                      <span className="num block text-[13px] text-ink-2">{r.tenantPhone}</span>
                    </>
                  ),
                },
                { key: 'freq', header: 'Billed', wide: true, cell: (r) => r.frequency },
                { key: 'rent', header: 'Rent', align: 'right', phone: 'meta', phoneLabel: 'Rent', cell: (r) => <Money value={r.currentRent} /> },
                { key: 'next', header: 'Next due', wide: true, cell: (r) => (r.nextDueDate ? date(r.nextDueDate) : <span className="text-ink-3">—</span>) },
                { key: 'out', header: 'Outstanding', align: 'right', phone: 'figure', phoneLabel: 'outstanding', cell: (r) => <Money value={r.outstanding} strong={r.outstanding !== '0.00'} /> },
                { key: 'dep', header: 'Deposit held', align: 'right', wide: true, cell: (r) => <Money value={r.depositHeld} /> },
              ]}
            />
          )}
        </Async>
      </Panel>
    </>
  )
}
