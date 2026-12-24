import { BEHAVIOUR_LABELS, type BehaviourLabel, type TenantAnalyticsDto } from '@rental/shared'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { BehaviourLabels, ScoreMeter } from '../components/charts'
import { Async, DataTable, EmptyState, Filters, Money, PageHeader, Pagination, Panel, SearchInput, Select, Toolbar, useDebounced } from '../components/ui'
import { useList } from '../lib/hooks'

const LABELS = Object.keys(BEHAVIOUR_LABELS) as BehaviourLabel[]

export function AnalyticsPage() {
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [label, setLabel] = useState('')
  const [sort, setSort] = useState('score')
  const [page, setPage] = useState(1)
  const term = useDebounced(search)
  const tenants = useList<TenantAnalyticsDto>('/analytics/tenants', { search: term, label, sort, page, pageSize: 25 })

  return (
    <>
      <PageHeader
        title="Payment behaviour"
        subtitle="Worked out from each tenant's recorded due dates and payment dates. Score = 60% paid on time + 25% how late + 15% not in arrears now, over their last 12 rents that are paid or overdue."
      />
      <Toolbar>
        <SearchInput value={search} onChange={(v) => (setSearch(v), setPage(1))} placeholder="Search by name or phone" />
        <Filters active={label ? 1 : 0}>
          <Select value={label} onChange={(e) => (setLabel(e.target.value), setPage(1))} className="sm:w-60" aria-label="Assessment">
            <option value="">Any assessment</option>
            {LABELS.map((l) => (
              <option key={l} value={l}>
                {BEHAVIOUR_LABELS[l]}
              </option>
            ))}
          </Select>
          <Select value={sort} onChange={(e) => setSort(e.target.value)} className="sm:w-52" aria-label="Sort">
            <option value="score">Lowest score first</option>
            <option value="-score">Highest score first</option>
            <option value="outstanding">Most outstanding first</option>
            <option value="name">Name</option>
          </Select>
        </Filters>
      </Toolbar>
      <Panel flush>
        <Async query={tenants}>
          {(result) => (
            <>
              <DataTable
                rows={result.data}
                rowKey={(t) => t.tenantId}
                onRowClick={(t) => navigate(`/tenants/${t.tenantId}`)}
                empty={<EmptyState title="No tenants match" body="Tenants appear here once they have a lease." />}
                columns={[
                  {
                    key: 'name',
                    header: 'Tenant',
                    phone: 'title',
                    cell: (t) => (
                      <>
                        <span className="font-medium">{t.fullName}</span>
                        <span className="num block text-[13px] text-ink-2">{t.phone}</span>
                      </>
                    ),
                  },
                  { key: 'score', header: 'Reliability', cell: (t) => <ScoreMeter score={t.reliabilityScore} /> },
                  { key: 'ontime', header: 'On time', align: 'right', phone: 'meta', phoneLabel: 'Paid on time', cell: (t) => <span className="num">{t.assessedCount ? `${t.onTimeCount} of ${t.assessedCount}` : '—'}</span> },
                  { key: 'delay', header: 'Avg delay', align: 'right', wide: true, cell: (t) => <span className="num">{t.assessedCount ? `${t.averageDelayDays} d` : '—'}</span> },
                  { key: 'streak', header: 'Late in a row', align: 'right', wide: true, cell: (t) => <span className="num">{t.consecutiveLate}</span> },
                  { key: 'out', header: 'Outstanding', align: 'right', phone: 'figure', phoneLabel: 'outstanding', cell: (t) => <Money value={t.outstanding} strong={t.outstanding !== '0.00'} /> },
                  { key: 'labels', header: 'Assessment', wide: true, phone: 'meta', cell: (t) => <BehaviourLabels labels={t.labels} /> },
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
