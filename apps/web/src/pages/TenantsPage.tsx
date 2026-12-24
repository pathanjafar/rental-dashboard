import { createTenantSchema, type TenantDto } from '@rental/shared'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { Async, Banner, Button, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, Panel, Pill, SearchInput, Select, Textarea, Toolbar, useDebounced } from '../components/ui'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { useAct, useForm, useList } from '../lib/hooks'

export function TenantsPage() {
  const { can } = useAuth()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [active, setActive] = useState('true')
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const term = useDebounced(search)
  const tenants = useList<TenantDto>('/tenants', { search: term, isActive: active, page })

  return (
    <>
      <PageHeader
        title="Tenants"
        actions={
          can('tenants.create') && (
            <Button variant="primary" icon={<Plus size={16} aria-hidden />} onClick={() => setAdding(true)}>
              Add tenant
            </Button>
          )
        }
      />
      <Toolbar>
        <SearchInput value={search} onChange={(v) => (setSearch(v), setPage(1))} placeholder="Search by name, phone or email" />
        <Select value={active} onChange={(e) => (setActive(e.target.value), setPage(1))} className="sm:w-40" aria-label="Status">
          <option value="true">Active</option>
          <option value="false">Inactive</option>
          <option value="">All</option>
        </Select>
      </Toolbar>
      <Panel flush>
        <Async query={tenants}>
          {(result) => (
            <>
              <DataTable
                rows={result.data}
                rowKey={(t) => t.id}
                onRowClick={(t) => navigate(`/tenants/${t.id}`)}
                empty={<EmptyState title={term ? 'No tenant matches that search' : 'No tenants here yet'} body={term ? undefined : 'Add a tenant, then create a lease to place them in a unit.'} />}
                columns={[
                  {
                    key: 'name',
                    header: 'Tenant',
                    cell: (t) => (
                      <>
                        <span className="font-medium">{t.fullName}</span>
                        <span className="num block text-[13px] text-ink-2">{t.phone}</span>
                      </>
                    ),
                  },
                  {
                    key: 'unit',
                    header: 'Renting',
                    cell: (t) => {
                      const current = t.leases.filter((l) => l.status === 'ACTIVE')
                      return current.length ? (
                        current.map((l) => (
                          <span key={l.leaseId} className="block">
                            {l.unitName}, <span className="text-ink-2">{l.propertyName}</span>
                          </span>
                        ))
                      ) : (
                        <span className="text-ink-3">No current lease</span>
                      )
                    },
                  },
                  { key: 'email', header: 'Email', wide: true, cell: (t) => t.email ?? <span className="text-ink-3">—</span> },
                  { key: 'status', header: 'Status', wide: true, cell: (t) => <Pill tone={t.isActive ? 'good' : 'neutral'}>{t.isActive ? 'Active' : 'Inactive'}</Pill> },
                ]}
              />
              <Pagination meta={result.meta} onPage={setPage} />
            </>
          )}
        </Async>
      </Panel>
      {adding && <TenantDialog onClose={() => setAdding(false)} onSaved={(t) => navigate(`/tenants/${t.id}`)} />}
    </>
  )
}

export function TenantDialog({ tenant, onClose, onSaved }: { tenant?: TenantDto; onClose: () => void; onSaved?: (tenant: TenantDto) => void }) {
  const act = useAct()
  const form = useForm({
    fullName: tenant?.fullName ?? '',
    phone: tenant?.phone ?? '',
    email: tenant?.email ?? '',
    address: tenant?.address ?? '',
    idType: tenant?.idType ?? '',
    idNumber: tenant?.idNumber ?? '',
    notes: tenant?.notes ?? '',
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(createTenantSchema)
    if (!input) return
    void form.run(async () => {
      const saved = await act(
        () => api<TenantDto>(tenant ? `/tenants/${tenant.id}` : '/tenants', { method: tenant ? 'PATCH' : 'POST', body: input }),
        tenant ? 'Tenant updated' : 'Tenant added',
      )
      onSaved?.(saved)
      onClose()
    })
  }

  return (
    <Modal
      title={tenant ? 'Edit tenant' : 'Add tenant'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="tenant-form" busy={form.busy}>
            {tenant ? 'Save changes' : 'Add tenant'}
          </Button>
        </>
      }
    >
      <form id="tenant-form" onSubmit={submit} className="space-y-3" noValidate>
        <Field label="Full name" error={form.errors.fullName}>
          {(id) => <Input id={id} {...form.bind('fullName')} autoComplete="off" />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Phone" error={form.errors.phone}>
            {(id) => <Input id={id} type="tel" inputMode="tel" {...form.bind('phone')} autoComplete="off" />}
          </Field>
          <Field label="Email" optional error={form.errors.email}>
            {(id) => <Input id={id} type="email" {...form.bind('email')} autoComplete="off" />}
          </Field>
        </div>
        <Field label="Address" optional error={form.errors.address}>
          {(id) => <Input id={id} {...form.bind('address')} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="ID type" optional>
            {(id) => <Input id={id} {...form.bind('idType')} placeholder="Aadhaar, PAN, passport" />}
          </Field>
          <Field label="ID number" optional>
            {(id) => <Input id={id} {...form.bind('idNumber')} autoComplete="off" />}
          </Field>
        </div>
        <Field label="Notes" optional>
          {(id) => <Textarea id={id} {...form.bind('notes')} />}
        </Field>
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
      </form>
    </Modal>
  )
}
