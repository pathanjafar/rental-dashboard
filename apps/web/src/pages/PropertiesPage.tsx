import { PROPERTY_TYPES, createPropertySchema, type PropertyDto, type PropertyType } from '@rental/shared'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { Async, Banner, Button, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, Panel, SearchInput, Select, Textarea, Toolbar, useDebounced } from '../components/ui'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { PROPERTY_TYPE_LABELS } from '../lib/format'
import { useAct, useForm, useList } from '../lib/hooks'

export function PropertiesPage() {
  const { can } = useAuth()
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const [type, setType] = useState('')
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const term = useDebounced(search)
  const properties = useList<PropertyDto>('/properties', { search: term, type, page })

  return (
    <>
      <PageHeader
        title="Properties"
        actions={
          can('properties.manage') && (
            <Button variant="primary" icon={<Plus size={16} aria-hidden />} onClick={() => setAdding(true)}>
              Add property
            </Button>
          )
        }
      />
      <Toolbar>
        <SearchInput value={search} onChange={(v) => (setSearch(v), setPage(1))} placeholder="Search by name, address or city" />
        <Select value={type} onChange={(e) => (setType(e.target.value), setPage(1))} className="sm:w-44" aria-label="Property type">
          <option value="">All types</option>
          {PROPERTY_TYPES.map((t) => (
            <option key={t} value={t}>
              {PROPERTY_TYPE_LABELS[t]}
            </option>
          ))}
        </Select>
      </Toolbar>
      <Panel flush>
        <Async query={properties}>
          {(result) => (
            <>
              <DataTable
                rows={result.data}
                rowKey={(p) => p.id}
                onRowClick={(p) => navigate(`/properties/${p.id}`)}
                empty={
                  <EmptyState
                    title={term || type ? 'No property matches' : 'No properties yet'}
                    body={term || type ? 'Try a different search or type.' : 'Add your first property, then its units.'}
                  />
                }
                columns={[
                  {
                    key: 'name',
                    header: 'Property',
                    cell: (p) => (
                      <>
                        <span className="font-medium">{p.name}</span>
                        <span className="block text-[13px] text-ink-2">{[p.addressLine1, p.city].filter(Boolean).join(', ')}</span>
                      </>
                    ),
                  },
                  { key: 'type', header: 'Type', wide: true, cell: (p) => (p.type === 'CUSTOM' ? (p.customType ?? 'Other') : PROPERTY_TYPE_LABELS[p.type]) },
                  { key: 'units', header: 'Units', align: 'right', cell: (p) => <span className="num">{p.unitCounts.total}</span> },
                  { key: 'occupied', header: 'Occupied', align: 'right', cell: (p) => <span className="num">{p.unitCounts.occupied}</span> },
                  { key: 'vacant', header: 'Vacant', align: 'right', cell: (p) => <span className="num">{p.unitCounts.vacant}</span> },
                ]}
              />
              <Pagination meta={result.meta} onPage={setPage} />
            </>
          )}
        </Async>
      </Panel>
      {adding && <PropertyDialog onClose={() => setAdding(false)} onSaved={(p) => navigate(`/properties/${p.id}`)} />}
    </>
  )
}

export function PropertyDialog({ property, onClose, onSaved }: { property?: PropertyDto; onClose: () => void; onSaved?: (property: PropertyDto) => void }) {
  const act = useAct()
  const form = useForm({
    name: property?.name ?? '',
    type: (property?.type ?? 'RESIDENTIAL') as PropertyType,
    customType: property?.customType ?? '',
    addressLine1: property?.addressLine1 ?? '',
    addressLine2: property?.addressLine2 ?? '',
    city: property?.city ?? '',
    state: property?.state ?? '',
    postalCode: property?.postalCode ?? '',
    description: property?.description ?? '',
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(createPropertySchema)
    if (!input) return
    void form.run(async () => {
      const saved = await act(
        () => api<PropertyDto>(property ? `/properties/${property.id}` : '/properties', { method: property ? 'PATCH' : 'POST', body: input }),
        property ? 'Property updated' : 'Property added',
      )
      onSaved?.(saved)
      onClose()
    })
  }

  return (
    <Modal
      title={property ? 'Edit property' : 'Add property'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="property-form" busy={form.busy}>
            {property ? 'Save changes' : 'Add property'}
          </Button>
        </>
      }
    >
      <form id="property-form" onSubmit={submit} className="space-y-3" noValidate>
        <Field label="Name" error={form.errors.name}>
          {(id) => <Input id={id} {...form.bind('name')} placeholder="Green Residency" />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Type" error={form.errors.type}>
            {(id) => (
              <Select id={id} {...form.bind('type')}>
                {PROPERTY_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {PROPERTY_TYPE_LABELS[t]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {form.values.type === 'CUSTOM' && (
            <Field label="Describe the type" error={form.errors.customType}>
              {(id) => <Input id={id} {...form.bind('customType')} placeholder="Storage yard" />}
            </Field>
          )}
        </div>
        <Field label="Address" error={form.errors.addressLine1}>
          {(id) => <Input id={id} {...form.bind('addressLine1')} />}
        </Field>
        <Field label="Address line 2" optional error={form.errors.addressLine2}>
          {(id) => <Input id={id} {...form.bind('addressLine2')} />}
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="City" optional>
            {(id) => <Input id={id} {...form.bind('city')} />}
          </Field>
          <Field label="State" optional>
            {(id) => <Input id={id} {...form.bind('state')} />}
          </Field>
          <Field label="PIN code" optional>
            {(id) => <Input id={id} {...form.bind('postalCode')} inputMode="numeric" />}
          </Field>
        </div>
        <Field label="Description" optional>
          {(id) => <Textarea id={id} {...form.bind('description')} />}
        </Field>
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
      </form>
    </Modal>
  )
}
