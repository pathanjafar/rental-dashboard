import {
  INTERVAL_UNITS,
  RENT_FREQUENCIES,
  createLeaseSchema,
  previewScheduleSchema,
  type LeaseDetailDto,
  type PlannedObligationDto,
  type RentFrequency,
  type Settings,
  type TenantDto,
  type UnitDto,
} from '@rental/shared'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, type FormEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { Banner, Button, Field, Input, LinkButton, Money, PageHeader, Panel, Select, Textarea, useDebounced } from '../components/ui'
import { api } from '../lib/api'
import { FREQUENCY_LABELS, date, todayLocal, currencySymbol } from '../lib/format'
import { useAct, useForm, useGet, useWholeList } from '../lib/hooks'

export function LeaseNewPage() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const act = useAct()
  const tenants = useWholeList<TenantDto>('/tenants', { isActive: 'true' })
  const units = useWholeList<UnitDto>('/units')
  const settings = useGet<Settings>('/settings')

  const form = useForm({
    tenantId: params.get('tenantId') ?? '',
    unitId: params.get('unitId') ?? '',
    startDate: todayLocal(),
    endDate: '',
    rentAmount: '',
    frequency: 'MONTHLY' as RentFrequency,
    intervalUnit: 'DAY' as (typeof INTERVAL_UNITS)[number],
    intervalCount: '30',
    firstDueDate: todayLocal(),
    separateCycle: false,
    cycleAnchorDate: '',
    graceDays: '',
    depositAmount: '',
    notes: '',
    activate: true,
  })
  const v = form.values

  // A link can prefill a record that is no longer among the selectable options.
  const tenant = tenants.data?.rows.find((t) => t.id === v.tenantId)
  const unit = units.data?.rows.find((u) => u.id === v.unitId && u.status !== 'UNAVAILABLE')
  const loading = tenants.isPending || units.isPending
  const loadFailed = tenants.isError || units.isError

  // Picking a unit fills in its usual rent, unless one has been typed already.
  useEffect(() => {
    if (unit && v.rentAmount === '') form.set('rentAmount', unit.defaultRent.replace(/\.00$/, ''))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unit?.id])
  useEffect(() => {
    if (settings.data && v.graceDays === '') form.set('graceDays', String(settings.data.defaultGraceDays))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.data])

  const terms = useMemo(
    () => ({
      startDate: v.startDate,
      endDate: v.endDate || null,
      rentAmount: v.rentAmount,
      frequency: v.frequency,
      ...(v.frequency === 'CUSTOM' ? { intervalUnit: v.intervalUnit, intervalCount: Number(v.intervalCount) } : {}),
      firstDueDate: v.firstDueDate,
      ...(v.separateCycle && v.cycleAnchorDate ? { cycleAnchorDate: v.cycleAnchorDate } : {}),
    }),
    [v.startDate, v.endDate, v.rentAmount, v.frequency, v.intervalUnit, v.intervalCount, v.firstDueDate, v.separateCycle, v.cycleAnchorDate],
  )

  // The preview comes from the same engine that will raise the rent, so what is shown is what will be billed.
  const settled = useDebounced(terms, 350)
  const previewInput = previewScheduleSchema.safeParse({ ...settled, periods: 6 })
  const preview = useQuery({
    queryKey: ['lease-preview', settled],
    queryFn: () => api<PlannedObligationDto[]>('/leases/preview-schedule', { method: 'POST', body: previewInput.data }),
    enabled: previewInput.success,
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(createLeaseSchema, {
      tenantId: tenant?.id,
      unitId: unit?.id,
      ...terms,
      ...(v.graceDays !== '' ? { graceDays: Number(v.graceDays) } : {}),
      depositAmount: v.depositAmount || '0',
      notes: v.notes,
      activate: v.activate,
    })
    if (!input) {
      const missing = !tenant ? 'tenantId' : !unit ? 'unitId' : null
      if (missing) event.currentTarget.querySelector<HTMLSelectElement>(`select[name="${missing}"]`)?.focus()
      return
    }
    void form.run(async () => {
      const lease = await act(() => api<LeaseDetailDto>('/leases', { method: 'POST', body: input }), v.activate ? 'Lease created and rent raised' : 'Draft lease saved')
      navigate(`/leases/${lease.id}`)
    })
  }

  return (
    <>
      <PageHeader back={{ to: '/leases', label: 'Leases' }} title="New lease" subtitle="Places a tenant in a unit and sets the rent and when it falls due." />
      <form onSubmit={submit} noValidate className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-4">
          <Panel title="Who and where">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Tenant" error={form.errors.tenantId}>
                {(id) => (
                  <Select id={id} name="tenantId" required {...form.bind('tenantId')} value={tenant?.id ?? ''}>
                    <option value="">Choose a tenant</option>
                    {tenants.data?.rows.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.fullName} ({t.phone})
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Unit" error={form.errors.unitId}>
                {(id) => (
                  <Select id={id} name="unitId" required {...form.bind('unitId')} value={unit?.id ?? ''}>
                    <option value="">Choose a unit</option>
                    {units.data?.rows.map((u) => (
                      <option key={u.id} value={u.id} disabled={u.status === 'UNAVAILABLE'}>
                        {u.propertyName}: {u.name}
                        {u.status === 'OCCUPIED' ? ' (occupied)' : u.status === 'UNAVAILABLE' ? ' (unavailable)' : ''}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            {loadFailed ? (
              <Banner tone="critical">Could not load tenants or units. Refresh the page and try again.</Banner>
            ) : loading ? (
              <Banner tone="info">Loading tenants and units…</Banner>
            ) : (
              <>
                {tenants.data?.rows.length === 0 && <Banner>Add or reactivate a tenant in Tenants before creating a lease.</Banner>}
                {units.data?.rows.every((u) => u.status === 'UNAVAILABLE') && <Banner>No units are available to select. Check the units and their availability in Properties.</Banner>}
                {(!tenants.data?.complete || !units.data?.complete) && <Banner>Some tenants or units are missing because the list is too long.</Banner>}
              </>
            )}
            {unit?.status === 'OCCUPIED' && (
              <div className="mt-3">
                <Banner tone="info">This unit is let at the moment. A new lease can only start after the current tenant's last day.</Banner>
              </div>
            )}
          </Panel>

          <Panel title="Term and rent">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Start date" error={form.errors.startDate}>
                {(id) => <Input id={id} type="date" {...form.bind('startDate')} />}
              </Field>
              <Field label="End date" optional error={form.errors.endDate} hint="Leave empty for an open-ended lease.">
                {(id) => <Input id={id} type="date" min={v.startDate} {...form.bind('endDate')} />}
              </Field>
              <Field label={`Rent per period (${currencySymbol()})`} error={form.errors.rentAmount}>
                {(id) => <Input id={id} inputMode="decimal" {...form.bind('rentAmount')} className="num" />}
              </Field>
              <Field label="Rent falls due" error={form.errors.frequency}>
                {(id) => (
                  <Select id={id} {...form.bind('frequency')}>
                    {RENT_FREQUENCIES.map((f) => (
                      <option key={f} value={f}>
                        {FREQUENCY_LABELS[f]}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {v.frequency === 'CUSTOM' && (
                <>
                  <Field label="Every" error={form.errors.intervalCount}>
                    {(id) => <Input id={id} type="number" min={1} max={366} {...form.bind('intervalCount')} />}
                  </Field>
                  <Field label="Unit of time" error={form.errors.intervalUnit}>
                    {(id) => (
                      <Select id={id} {...form.bind('intervalUnit')}>
                        <option value="DAY">Days</option>
                        <option value="WEEK">Weeks</option>
                        <option value="MONTH">Months</option>
                      </Select>
                    )}
                  </Field>
                </>
              )}
              <Field label="First due date" error={form.errors.firstDueDate} hint="Later due dates follow from this one.">
                {(id) => <Input id={id} type="date" {...form.bind('firstDueDate')} />}
              </Field>
              <Field label="Grace period (days)" error={form.errors.graceDays} hint="Rent paid within this many days of the due date counts as on time.">
                {(id) => <Input id={id} type="number" min={0} max={60} {...form.bind('graceDays')} />}
              </Field>
            </div>

            <label className="mt-4 flex items-start gap-2 text-sm">
              <input type="checkbox" checked={v.separateCycle} onChange={(e) => form.set('separateCycle', e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand" />
              <span>
                Billing periods start on a different day from the move-in date
                <span className="block text-[13px] text-ink-3">For example the tenant moves in on the 17th but rent runs from the 1st. The first, shorter period is charged by the day.</span>
              </span>
            </label>
            {v.separateCycle && (
              <div className="mt-3 sm:w-1/2">
                <Field label="A billing period starts on" error={form.errors.cycleAnchorDate}>
                  {(id) => <Input id={id} type="date" {...form.bind('cycleAnchorDate')} />}
                </Field>
              </div>
            )}
          </Panel>

          <Panel title="Deposit and notes">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={`Security deposit agreed (${currencySymbol()})`} optional error={form.errors.depositAmount} hint="Record the money itself on the lease once it is received.">
                {(id) => <Input id={id} inputMode="decimal" {...form.bind('depositAmount')} className="num" />}
              </Field>
            </div>
            <div className="mt-3">
              <Field label="Notes" optional>
                {(id) => <Textarea id={id} {...form.bind('notes')} />}
              </Field>
            </div>
            <label className="mt-4 flex items-start gap-2 text-sm">
              <input type="checkbox" checked={!v.activate} onChange={(e) => form.set('activate', !e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand" />
              <span>
                Save as a draft
                <span className="block text-[13px] text-ink-3">The unit stays free and no rent is raised until the lease is activated.</span>
              </span>
            </label>
          </Panel>

          {form.formError && <Banner tone="critical">{form.formError}</Banner>}
          <div className="flex gap-2">
            <Button type="submit" variant="primary" busy={form.busy} disabled={loading || loadFailed}>
              {v.activate ? 'Create lease' : 'Save draft'}
            </Button>
            <LinkButton to="/leases">Cancel</LinkButton>
          </div>
        </div>

        <Panel title="What will be billed" flush className="self-start lg:sticky lg:top-6">
          {!previewInput.success ? (
            <p className="p-4 text-sm text-ink-2">Enter the start date, rent and first due date to see the first rents.</p>
          ) : preview.isPending ? (
            <p className="p-4 text-sm text-ink-3">Working it out…</p>
          ) : preview.isError ? (
            <p className="p-4 text-sm text-critical-ink">The schedule could not be previewed.</p>
          ) : (
            <table className="ledger text-sm">
              <thead>
                <tr>
                  <th>Period</th>
                  <th>Due</th>
                  <th className="right">Rent</th>
                </tr>
              </thead>
              <tbody>
                {preview.data.map((p) => (
                  <tr key={p.periodStart}>
                    <td>
                      {date(p.periodStart)} to {date(p.periodEnd)}
                      {p.isProrated && (
                        <span className="block text-[12.5px] text-ink-3">
                          {p.billedDays} of {p.fullPeriodDays} days
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap">{date(p.dueDate)}</td>
                    <td className="right">
                      <Money value={p.expectedAmount} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="border-t border-rule px-4 py-2.5 text-[13px] text-ink-3">Rent is raised about two months ahead and continues automatically.</p>
        </Panel>
      </form>
    </>
  )
}
