import { createUnitSchema, type OccupancyRecordDto, type PropertyDto, type PropertyReportDto, type UnitDto } from '@rental/shared'
import { Download, Pencil, Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { DEFAULT_FILTER, filterQuery } from '../components/FilterBar'
import {
  Async,
  Banner,
  Button,
  ConfirmDialog,
  DataTable,
  Details,
  EmptyState,
  Field,
  Input,
  LinkButton,
  Modal,
  Money,
  PageHeader,
  Panel,
  Pill,
  Select,
  Textarea,
  useToast,
} from '../components/ui'
import { api, download, errorMessage } from '../lib/api'
import { useAuth } from '../lib/auth'
import { PROPERTY_TYPE_LABELS, date, currencySymbol } from '../lib/format'
import { useAct, useForm, useGet, useList } from '../lib/hooks'
import { PropertyDialog } from './PropertiesPage'

const UNIT_TONE = { OCCUPIED: 'good', VACANT: 'neutral', UNAVAILABLE: 'warn' } as const
const UNIT_LABEL = { OCCUPIED: 'Occupied', VACANT: 'Vacant', UNAVAILABLE: 'Unavailable' } as const

export function PropertyDetailPage() {
  const { id = '' } = useParams()
  const { can } = useAuth()
  const navigate = useNavigate()
  const act = useAct()
  const property = useGet<PropertyDto>(`/properties/${id}`)
  const units = useList<UnitDto>(`/properties/${id}/units`, { pageSize: 100 })
  const [editing, setEditing] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [unit, setUnit] = useState<UnitDto | 'new' | null>(null)
  const manage = can('properties.manage')

  return (
    <Async query={property}>
      {(p) => (
        <>
          <PageHeader
            back={{ to: '/properties', label: 'Properties' }}
            title={p.name}
            subtitle={[p.addressLine1, p.addressLine2, p.city, p.state, p.postalCode].filter(Boolean).join(', ')}
            actions={
              manage && (
                <>
                  <Button icon={<Pencil size={15} aria-hidden />} onClick={() => setEditing(true)}>
                    Edit
                  </Button>
                  <Button variant="danger" onClick={() => setArchiving(true)}>
                    Archive
                  </Button>
                </>
              )
            }
          />

          <div className="space-y-4">
            <Panel>
              <Details
                items={[
                  ['Type', p.type === 'CUSTOM' ? (p.customType ?? 'Other') : PROPERTY_TYPE_LABELS[p.type]],
                  ['Units', `${p.unitCounts.total} (${p.unitCounts.occupied} occupied, ${p.unitCounts.vacant} vacant${p.unitCounts.unavailable ? `, ${p.unitCounts.unavailable} unavailable` : ''})`],
                  ['Description', p.description],
                ]}
              />
            </Panel>

            <Panel
              title="Units"
              flush
              actions={
                manage && (
                  <Button size="sm" icon={<Plus size={15} aria-hidden />} onClick={() => setUnit('new')}>
                    Add unit
                  </Button>
                )
              }
            >
              <Async query={units}>
                {(result) => (
                  <DataTable
                    rows={result.data}
                    rowKey={(u) => u.id}
                    onRowClick={setUnit}
                    empty={<EmptyState title="No units yet" body="A property can hold any mix of flats, rooms and shops. Add each one that can be let." />}
                    columns={[
                      {
                        key: 'unit',
                        header: 'Unit',
                        phone: 'title',
                        cell: (u) => (
                          <>
                            <span className="font-medium">{u.name}</span>
                            <span className="block text-[13px] text-ink-2">No. {u.unitNumber}</span>
                          </>
                        ),
                      },
                      { key: 'status', header: 'Status', cell: (u) => <Pill tone={UNIT_TONE[u.status]}>{UNIT_LABEL[u.status]}</Pill> },
                      {
                        key: 'tenant',
                        header: 'Tenant',
                        cell: (u) =>
                          u.currentLease ? (
                            <Link to={`/leases/${u.currentLease.leaseId}`} onClick={(e) => e.stopPropagation()} className="hover:text-brand hover:underline">
                              {u.currentLease.tenantName}
                            </Link>
                          ) : (
                            <span className="text-ink-3">—</span>
                          ),
                      },
                      { key: 'rent', header: 'Rent', align: 'right', phone: 'figure', phoneLabel: 'rent', cell: (u) => <Money value={u.currentLease?.currentRent ?? u.defaultRent} muted={!u.currentLease} /> },
                    ]}
                  />
                )}
              </Async>
            </Panel>

            {can('reports.view') && <PropertyReport propertyId={id} />}
          </div>

          {editing && <PropertyDialog property={p} onClose={() => setEditing(false)} />}
          {archiving && (
            <ConfirmDialog
              title={`Archive ${p.name}?`}
              body="It will no longer appear in lists. Its units, leases, payments and expenses are all kept."
              confirmLabel="Archive property"
              danger
              onClose={() => setArchiving(false)}
              onConfirm={async () => {
                await act(() => api<void>(`/properties/${id}`, { method: 'DELETE' }), 'Property archived')
                navigate('/properties')
              }}
            />
          )}
          {unit && <UnitDialog propertyId={id} unit={unit === 'new' ? undefined : unit} onClose={() => setUnit(null)} />}
        </>
      )}
    </Async>
  )
}

function UnitDialog({ propertyId, unit, onClose }: { propertyId: string; unit: UnitDto | undefined; onClose: () => void }) {
  const { can } = useAuth()
  const act = useAct()
  const toast = useToast()
  const manage = can('properties.manage')
  const history = useGet<OccupancyRecordDto[]>(unit ? `/units/${unit.id}/occupancy-history` : null)
  const form = useForm({
    name: unit?.name ?? '',
    unitNumber: unit?.unitNumber ?? '',
    defaultRent: unit?.defaultRent.replace(/\.00$/, '') ?? '',
    description: unit?.description ?? '',
    status: (unit?.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'VACANT') as 'VACANT' | 'UNAVAILABLE',
  })
  const occupied = unit?.status === 'OCCUPIED'

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(createUnitSchema)
    if (!input) return
    // Occupancy belongs to the lease; it is not sent while the unit is let.
    const { status, ...rest } = input
    void form.run(async () => {
      await act(
        () => api<UnitDto>(unit ? `/units/${unit.id}` : `/properties/${propertyId}/units`, { method: unit ? 'PATCH' : 'POST', body: occupied ? rest : { ...rest, status } }),
        unit ? 'Unit updated' : 'Unit added',
      )
      onClose()
    })
  }

  const archive = async () => {
    if (!unit) return
    try {
      await act(() => api<void>(`/units/${unit.id}`, { method: 'DELETE' }), 'Unit archived')
      onClose()
    } catch (err) {
      toast(errorMessage(err), 'critical')
    }
  }

  return (
    <Modal
      title={unit ? unit.name : 'Add unit'}
      onClose={onClose}
      wide={!!unit}
      footer={
        manage && (
          <>
            {unit && !occupied && (
              <Button variant="danger" onClick={() => void archive()} className="mr-auto">
                Archive unit
              </Button>
            )}
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" type="submit" form="unit-form" busy={form.busy}>
              {unit ? 'Save changes' : 'Add unit'}
            </Button>
          </>
        )
      }
    >
      <div className={unit ? 'grid grid-cols-1 gap-6 md:grid-cols-2' : ''}>
        <form id="unit-form" onSubmit={submit} className="space-y-3" noValidate>
          <fieldset disabled={!manage} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Unit name" error={form.errors.name}>
                {(id) => <Input id={id} {...form.bind('name')} placeholder="Flat 101" />}
              </Field>
              <Field label="Unit number" error={form.errors.unitNumber} hint="Unique within this property.">
                {(id) => <Input id={id} {...form.bind('unitNumber')} placeholder="101" />}
              </Field>
            </div>
            <Field label={`Default rent (${currencySymbol()})`} error={form.errors.defaultRent} hint="Pre-filled when a lease is created; each lease sets its own.">
              {(id) => <Input id={id} inputMode="decimal" {...form.bind('defaultRent')} className="num" />}
            </Field>
            {!occupied && (
              <Field label="Availability" error={form.errors.status}>
                {(id) => (
                  <Select id={id} {...form.bind('status')}>
                    <option value="VACANT">Vacant, ready to let</option>
                    <option value="UNAVAILABLE">Unavailable (repairs, own use)</option>
                  </Select>
                )}
              </Field>
            )}
            <Field label="Description" optional>
              {(id) => <Textarea id={id} {...form.bind('description')} />}
            </Field>
          </fieldset>
          {form.formError && <Banner tone="critical">{form.formError}</Banner>}
        </form>

        {unit && (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold">Who has lived here</h3>
              {can('leases.manage') && unit.status === 'VACANT' && (
                <LinkButton size="sm" to={`/leases/new?unitId=${unit.id}`}>
                  Let this unit
                </LinkButton>
              )}
            </div>
            <Async query={history} rows={3}>
              {(records) =>
                records.length === 0 ? (
                  <p className="text-sm text-ink-2">Nobody yet.</p>
                ) : (
                  <ol className="space-y-2.5 border-l-2 border-rule pl-3">
                    {records.map((r) => (
                      <li key={r.leaseId}>
                        <Link to={`/leases/${r.leaseId}`} className="font-medium hover:text-brand hover:underline">
                          {r.tenantName}
                        </Link>
                        <p className="text-[13px] text-ink-2">
                          {date(r.startDate)} to {r.moveOutDate ? date(r.moveOutDate) : r.endDate ? date(r.endDate) : 'present'}
                          {r.rentAtStart ? <>, started at <Money value={r.rentAtStart} /></> : null}
                        </p>
                      </li>
                    ))}
                  </ol>
                )
              }
            </Async>
          </div>
        )}
      </div>
    </Modal>
  )
}

function PropertyReport({ propertyId }: { propertyId: string }) {
  const [preset, setPreset] = useState<'this_month' | 'last_month' | 'this_year'>('this_month')
  const query = filterQuery({ ...DEFAULT_FILTER, preset })!
  const report = useGet<PropertyReportDto>(`/reports/property/${propertyId}`, query)
  const toast = useToast()
  const exportAs = (format: 'pdf' | 'xlsx') => download('/reports/export', { ...query, type: 'property', format, propertyId }).catch((err) => toast(errorMessage(err), 'critical'))

  return (
    <Panel
      title="Money in and out"
      flush
      actions={
        <>
          <Select value={preset} onChange={(e) => setPreset(e.target.value as typeof preset)} className="h-8 w-36 text-[13px]" aria-label="Period">
            <option value="this_month">This month</option>
            <option value="last_month">Last month</option>
            <option value="this_year">This year</option>
          </Select>
          <Button size="sm" icon={<Download size={14} aria-hidden />} onClick={() => void exportAs('xlsx')}>
            Excel
          </Button>
          <Button size="sm" icon={<Download size={14} aria-hidden />} onClick={() => void exportAs('pdf')}>
            PDF
          </Button>
        </>
      }
    >
      <Async query={report}>
        {(r) => (
          <DataTable
            rows={r.units}
            rowKey={(u) => u.unitId}
            empty={<EmptyState title="No units to report on" />}
            columns={[
              { key: 'unit', header: 'Unit', cell: (u) => `${u.name} (${u.unitNumber})`, footer: 'Total' },
              { key: 'tenant', header: 'Tenant', wide: true, cell: (u) => u.tenantName ?? <span className="text-ink-3">Vacant</span> },
              { key: 'expected', header: 'Expected', align: 'right', cell: (u) => <Money value={u.expected} />, footer: <Money value={r.totals.expectedRent} /> },
              { key: 'collected', header: 'Collected', align: 'right', cell: (u) => <Money value={u.collected} />, footer: <Money value={r.totals.collectedRent} /> },
              { key: 'outstanding', header: 'Outstanding', align: 'right', cell: (u) => <Money value={u.outstanding} />, footer: <Money value={r.totals.outstandingRent} /> },
              { key: 'expenses', header: 'Expenses', align: 'right', wide: true, cell: (u) => <Money value={u.expenses} />, footer: <Money value={r.totals.expenses} /> },
            ]}
          />
        )}
      </Async>
      {report.data && (
        <p className="border-t border-rule px-4 py-2.5 text-sm text-ink-2">
          Net cash flow for the period: <Money value={report.data.totals.netCashFlow} strong />. The expenses total includes property-level costs that belong to no single unit.
        </p>
      )}
    </Panel>
  )
}
