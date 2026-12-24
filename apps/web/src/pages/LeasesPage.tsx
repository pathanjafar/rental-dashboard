import { LEASE_STATUSES, type LeaseDto, type LeaseStatus } from '@rental/shared'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { Async, DataTable, EmptyState, LinkButton, Money, PageHeader, Pagination, Panel, Pill, SearchInput, Select, Toolbar, useDebounced } from '../components/ui'
import { useAuth } from '../lib/auth'
import { date, describeSchedule } from '../lib/format'
import { useList } from '../lib/hooks'

export const LEASE_TONE = { ACTIVE: 'good', DRAFT: 'info', ENDED: 'neutral', TERMINATED: 'neutral' } as const
export const LEASE_LABEL: Record<LeaseStatus, string> = { ACTIVE: 'Active', DRAFT: 'Draft', ENDED: 'Ended', TERMINATED: 'Ended early' }

export function LeasesPage() {
  const { can } = useAuth()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('ACTIVE')
  const [page, setPage] = useState(1)
  const term = useDebounced(search)
  const leases = useList<LeaseDto>('/leases', { search: term, status, page })

  return (
    <>
      <PageHeader
        title="Leases"
        actions={
          can('leases.manage') && (
            <LinkButton variant="primary" to="/leases/new" icon={<Plus size={16} aria-hidden />}>
              New lease
            </LinkButton>
          )
        }
      />
      <Toolbar>
        <SearchInput value={search} onChange={(v) => (setSearch(v), setPage(1))} placeholder="Search by tenant or unit" />
        <Select value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))} className="sm:w-40" aria-label="Status">
          <option value="">All</option>
          {LEASE_STATUSES.map((s) => (
            <option key={s} value={s}>
              {LEASE_LABEL[s]}
            </option>
          ))}
        </Select>
      </Toolbar>
      <Panel flush>
        <Async query={leases}>
          {(result) => (
            <>
              <DataTable
                rows={result.data}
                rowKey={(l) => l.id}
                onRowClick={(l) => navigate(`/leases/${l.id}`)}
                empty={<EmptyState title="No leases match" body="A lease places a tenant in a unit and sets the rent and when it falls due." />}
                columns={[
                  {
                    key: 'tenant',
                    header: 'Tenant',
                    cell: (l) => (
                      <>
                        <span className="font-medium">{l.tenant.fullName}</span>
                        <span className="block text-[13px] text-ink-2">
                          {l.unit.name}, {l.property.name}
                        </span>
                      </>
                    ),
                  },
                  { key: 'period', header: 'Period', wide: true, cell: (l) => `${date(l.startDate)} to ${l.moveOutDate ? date(l.moveOutDate) : l.endDate ? date(l.endDate) : 'open-ended'}` },
                  { key: 'schedule', header: 'Billed', wide: true, cell: (l) => describeSchedule(l.schedule) },
                  { key: 'rent', header: 'Rent', align: 'right', cell: (l) => <Money value={l.currentRent} /> },
                  { key: 'status', header: 'Status', cell: (l) => <Pill tone={LEASE_TONE[l.status]}>{LEASE_LABEL[l.status]}</Pill> },
                ]}
              />
              <Pagination meta={result.meta} onPage={setPage} />
            </>
          )}
        </Async>
      </Panel>
    </>
  )
}
