import type { AuditLogDto } from '@rental/shared'
import { useState } from 'react'
import { Async, DataTable, EmptyState, Input, Modal, PageHeader, Pagination, Panel, Select, Toolbar } from '../components/ui'
import { dateTime } from '../lib/format'
import { useList } from '../lib/hooks'

const AREAS = [
  ['', 'Everything'],
  ['payment', 'Payments'],
  ['rent_obligation', 'Rent waived or cancelled'],
  ['lease', 'Leases and rent changes'],
  ['tenant', 'Tenants'],
  ['expense', 'Expenses'],
  ['security_deposit', 'Deposits'],
  ['ledger_adjustment', 'Ledger adjustments'],
  ['property', 'Properties'],
  ['unit', 'Units'],
  ['user', 'Staff and sign-ins'],
  ['settings', 'Settings'],
] as const

/** "payment.reversed" → "Payment reversed" */
const describe = (action: string): string => {
  const text = action.replace(/[._]/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function AuditPage() {
  const [entityType, setEntityType] = useState('')
  const [from, setFrom] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<AuditLogDto | null>(null)
  const log = useList<AuditLogDto>('/audit-logs', { entityType, page, pageSize: 50, ...(from ? { from: new Date(`${from}T00:00:00`).toISOString() } : {}) })

  return (
    <>
      <PageHeader title="Audit log" subtitle="Who did what, and when. Entries cannot be changed or removed." />
      <Toolbar>
        <Select value={entityType} onChange={(e) => (setEntityType(e.target.value), setPage(1))} className="sm:w-64" aria-label="Area">
          {AREAS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
        <label className="flex items-center gap-2 text-[13px] text-ink-2">
          Since
          <Input type="date" value={from} onChange={(e) => (setFrom(e.target.value), setPage(1))} className="sm:w-40" />
        </label>
      </Toolbar>
      <Panel flush>
        <Async query={log}>
          {(result) => (
            <>
              <DataTable
                rows={result.data}
                rowKey={(e) => e.id}
                onRowClick={setOpen}
                empty={<EmptyState title="No entries match" />}
                columns={[
                  { key: 'when', header: 'When', cell: (e) => <span className="num whitespace-nowrap">{dateTime(e.createdAt)}</span> },
                  { key: 'who', header: 'Who', cell: (e) => e.actor?.name ?? <span className="text-ink-3">Nobody signed in</span> },
                  { key: 'what', header: 'What', cell: (e) => describe(e.action) },
                  { key: 'ip', header: 'From', wide: true, cell: (e) => <span className="num text-ink-3">{e.ip ?? '—'}</span> },
                ]}
              />
              <Pagination meta={result.meta} onPage={setPage} />
            </>
          )}
        </Async>
      </Panel>
      {open && (
        <Modal title={describe(open.action)} onClose={() => setOpen(null)} wide>
          <p className="mb-3 text-sm text-ink-2">
            {dateTime(open.createdAt)}, {open.actor ? `${open.actor.name} (${open.actor.email})` : 'Nobody signed in'}
          </p>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Snapshot title="Before" value={open.before} />
            <Snapshot title="After" value={open.after} />
          </div>
          <p className="mt-3 text-[12.5px] text-ink-3">Request {open.requestId ?? '—'}</p>
        </Modal>
      )}
    </>
  )
}

function Snapshot({ title, value }: { title: string; value: unknown }) {
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold">{title}</h3>
      {value === null || value === undefined ? (
        <p className="text-sm text-ink-3">Nothing recorded</p>
      ) : (
        <pre className="max-h-80 overflow-auto rounded border border-rule bg-sunken p-3 text-[12.5px] leading-relaxed whitespace-pre-wrap break-words">{JSON.stringify(value, null, 2)}</pre>
      )}
    </div>
  )
}
