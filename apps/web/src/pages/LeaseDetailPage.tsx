import {
  PAYMENT_METHODS,
  RENT_FREQUENCIES,
  changeScheduleSchema,
  createDepositTxnSchema,
  createRevisionSchema,
  endLeaseSchema,
  type DepositDto,
  type EndLeaseResultDto,
  type LeaseDetailDto,
  type ObligationDto,
  type RentFrequency,
  type RevisionPreviewDto,
  type ScheduleChangePreviewDto,
} from '@rental/shared'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { Attachments } from '../components/Attachments'
import { PaymentDialog } from '../components/PaymentDialog'
import { Async, Banner, Button, ConfirmDialog, DataTable, Details, EmptyState, Field, Input, Modal, Money, PageHeader, Panel, Pill, Select, StatusPill, Textarea } from '../components/ui'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { FREQUENCY_LABELS, METHOD_LABELS, date, describeSchedule, todayLocal, currencySymbol, money } from '../lib/format'
import { useAct, useForm, useGet, useList } from '../lib/hooks'
import { LEASE_LABEL, LEASE_TONE } from './LeasesPage'

type Dialog = 'end' | 'edit' | 'revision' | 'schedule' | 'deposit' | 'delete' | null

export function LeaseDetailPage() {
  const { id = '' } = useParams()
  const { can } = useAuth()
  const navigate = useNavigate()
  const act = useAct()
  const lease = useGet<LeaseDetailDto>(`/leases/${id}`)
  const dues = useList<ObligationDto>('/obligations', { leaseId: id, pageSize: 100 }, can('obligations.view'))
  const [dialog, setDialog] = useState<Dialog>(null)
  const [paying, setPaying] = useState<string | 'any' | null>(null)
  const [override, setOverride] = useState<{ obligation: ObligationDto; action: 'waive' | 'cancel' | 'restore' } | null>(null)
  const [notice, setNotice] = useState<string[]>([])

  return (
    <Async query={lease}>
      {(l) => {
        const active = l.status === 'ACTIVE'
        const manage = can('leases.manage')
        return (
          <>
            <PageHeader
              back={{ to: '/leases', label: 'Leases' }}
              title={`${l.tenant.fullName}, ${l.unit.name}`}
              subtitle={
                <span className="flex flex-wrap items-center gap-2">
                  <Pill tone={LEASE_TONE[l.status]}>{LEASE_LABEL[l.status]}</Pill>
                  <span>
                    {l.property.name}, {date(l.startDate)} to {l.moveOutDate ? date(l.moveOutDate) : l.endDate ? date(l.endDate) : 'open-ended'}
                  </span>
                </span>
              }
              actions={
                <>
                  {active && can('payments.record') && (
                    <Button variant="primary" onClick={() => setPaying('any')}>
                      Record payment
                    </Button>
                  )}
                  {manage && l.status === 'DRAFT' && (
                    <>
                      <Button variant="primary" onClick={() => void act(() => api(`/leases/${id}/activate`, { method: 'POST' }), 'Lease activated and rent raised')}>
                        Activate
                      </Button>
                      <Button variant="danger" onClick={() => setDialog('delete')}>
                        Delete draft
                      </Button>
                    </>
                  )}
                  {manage && l.status !== 'DRAFT' && <Button onClick={() => setDialog('edit')}>Edit</Button>}
                  {manage && active && (
                    <Button variant="danger" onClick={() => setDialog('end')}>
                      End lease
                    </Button>
                  )}
                </>
              }
            />

            <div className="space-y-4">
              {notice.length > 0 && (
                <Banner tone="warn">
                  <p className="font-medium">Please check</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {notice.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                </Banner>
              )}

              <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-rule bg-rule sm:grid-cols-4">
                <Cell label="Outstanding" value={l.balances.outstanding} />
                <Cell label="Overdue" value={l.balances.overdue} />
                <Cell label="Advance held" value={l.balances.unallocatedCredit} />
                <Cell label="Deposit held" value={l.balances.depositHeld} />
              </dl>

              <Panel title="Terms">
                <Details
                  items={[
                    ['Tenant', <Link to={`/tenants/${l.tenant.id}`} className="text-brand hover:underline">{l.tenant.fullName}</Link>],
                    ['Unit', <Link to={`/properties/${l.property.id}`} className="text-brand hover:underline">{l.unit.name}, {l.property.name}</Link>],
                    ['Rent', <><Money value={l.currentRent} strong /> {describeSchedule(l.schedule).toLowerCase()}</>],
                    ['First due', l.schedule ? date(l.schedule.firstDueDate) : null],
                    ['Grace period', `${l.graceDays} day${l.graceDays === 1 ? '' : 's'}`],
                    ['Deposit agreed', <Money value={l.depositAmount} />],
                    ...(l.terminationReason ? [['Reason for ending', l.terminationReason] as [string, ReactNode]] : []),
                    ['Notes', l.notes],
                  ]}
                />
              </Panel>

              {can('obligations.view') && l.status !== 'DRAFT' && (
                <Panel title="Rent due" flush>
                  <Async query={dues}>
                    {(page) => (
                      <DataTable
                        rows={page.data}
                        rowKey={(o) => o.id}
                        empty={<EmptyState title="No rent raised yet" />}
                        columns={[
                          {
                            key: 'period',
                            header: 'Period',
                            phone: 'title',
                            cell: (o) => (
                              <>
                                {date(o.periodStart)} to {date(o.periodEnd)}
                                {o.isProrated && <span className="block text-[12.5px] text-ink-3">Part period, charged by the day</span>}
                                {o.overrideReason && <span className="block text-[12.5px] text-ink-3">{o.overrideReason}</span>}
                              </>
                            ),
                          },
                          { key: 'due', header: 'Due', phone: 'meta', phoneLabel: 'Due', cell: (o) => <span className="num whitespace-nowrap">{date(o.dueDate)}</span> },
                          { key: 'expected', header: 'Rent', align: 'right', wide: true, cell: (o) => <Money value={o.expectedAmount} /> },
                          { key: 'paid', header: 'Paid', align: 'right', wide: true, cell: (o) => <Money value={o.paidAmount} /> },
                          { key: 'out', header: 'Outstanding', align: 'right', phone: 'figure', phoneLabel: 'outstanding', cell: (o) => <Money value={o.outstandingAmount} strong={o.outstandingAmount !== '0.00'} /> },
                          { key: 'status', header: 'Status', cell: (o) => <StatusPill status={o.status} overdue={o.isOverdue} /> },
                          {
                            key: 'actions',
                            header: '',
                            phone: 'action',
                            align: 'right',
                            cell: (o) => (
                              <span className="flex justify-end gap-1">
                                {o.outstandingAmount !== '0.00' && can('payments.record') && active && (
                                  <Button size="sm" onClick={() => setPaying(o.id)}>
                                    Pay
                                  </Button>
                                )}
                                {can('obligations.override') && o.override === null && o.outstandingAmount !== '0.00' && (
                                  <>
                                    <Button size="sm" variant="ghost" onClick={() => setOverride({ obligation: o, action: 'waive' })}>
                                      Waive
                                    </Button>
                                    {o.paidAmount === '0.00' && (
                                      <Button size="sm" variant="ghost" onClick={() => setOverride({ obligation: o, action: 'cancel' })}>
                                        Cancel
                                      </Button>
                                    )}
                                  </>
                                )}
                                {can('obligations.override') && o.override !== null && (
                                  <Button size="sm" variant="ghost" onClick={() => setOverride({ obligation: o, action: 'restore' })}>
                                    Restore
                                  </Button>
                                )}
                              </span>
                            ),
                          },
                        ]}
                      />
                    )}
                  </Async>
                </Panel>
              )}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Panel
                  title="Rent history"
                  flush
                  actions={
                    can('rent.manage') &&
                    (active || l.status === 'DRAFT') && (
                      <Button size="sm" onClick={() => setDialog('revision')}>
                        Change rent
                      </Button>
                    )
                  }
                >
                  <table className="ledger text-sm">
                    <thead>
                      <tr>
                        <th>From</th>
                        <th className="right">Rent</th>
                        <th>Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {l.revisions.map((r) => (
                        <tr key={r.id}>
                          <td className="whitespace-nowrap">{date(r.effectiveDate)}</td>
                          <td className="right">
                            <Money value={r.amount} strong />
                          </td>
                          <td className="text-ink-2">
                            {r.previousAmount === null ? 'Opening rent' : (r.reason ?? '—')}
                            {r.createdBy && <span className="block text-[12.5px] text-ink-3">by {r.createdBy.name}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Panel>

                <Panel
                  title="Billing schedule"
                  flush
                  actions={
                    can('rent.manage') &&
                    active && (
                      <Button size="sm" onClick={() => setDialog('schedule')}>
                        Change schedule
                      </Button>
                    )
                  }
                >
                  <table className="ledger text-sm">
                    <thead>
                      <tr>
                        <th>Billed</th>
                        <th>From</th>
                        <th>Until</th>
                      </tr>
                    </thead>
                    <tbody>
                      {l.schedules.map((s) => (
                        <tr key={s.id}>
                          <td>{describeSchedule(s)}</td>
                          <td className="whitespace-nowrap">{date(s.effectiveFrom)}</td>
                          <td className="whitespace-nowrap">{s.effectiveTo ? date(s.effectiveTo) : 'In force'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Panel>
              </div>

              {can('deposits.view') && l.status !== 'DRAFT' && <Deposit leaseId={id} onAdd={() => setDialog('deposit')} />}
              <Attachments entityType="lease" entityId={id} canWrite={manage} defaultKind="AGREEMENT" />
            </div>

            {paying && <PaymentDialog leaseId={id} {...(paying !== 'any' ? { obligationIds: [paying] } : {})} onClose={() => setPaying(null)} />}
            {dialog === 'end' && <EndDialog lease={l} onClose={() => setDialog(null)} onDone={(r) => setNotice(r.warnings)} />}
            {dialog === 'edit' && <EditDialog lease={l} onClose={() => setDialog(null)} onDone={(w) => setNotice(w)} />}
            {dialog === 'revision' && <RevisionDialog lease={l} onClose={() => setDialog(null)} />}
            {dialog === 'schedule' && <ScheduleDialog lease={l} onClose={() => setDialog(null)} />}
            {dialog === 'deposit' && <DepositDialog leaseId={id} onClose={() => setDialog(null)} />}
            {dialog === 'delete' && (
              <ConfirmDialog
                title="Delete this draft?"
                body="A draft has no rent or payments, so nothing is lost."
                confirmLabel="Delete draft"
                danger
                onClose={() => setDialog(null)}
                onConfirm={async () => {
                  await act(() => api<void>(`/leases/${id}`, { method: 'DELETE' }), 'Draft deleted')
                  navigate('/leases')
                }}
              />
            )}
            {override && (
              <ConfirmDialog
                title={override.action === 'waive' ? 'Waive the rest of this rent?' : override.action === 'cancel' ? 'Cancel this rent?' : 'Restore this rent?'}
                body={
                  override.action === 'waive'
                    ? `The tenant will no longer owe the ${money(override.obligation.outstandingAmount)} outstanding for the period from ${date(override.obligation.periodStart)}. Anything already paid stays.`
                    : override.action === 'cancel'
                      ? `Use this when the rent for the period from ${date(override.obligation.periodStart)} should never have been raised. The entry is kept and marked cancelled.`
                      : 'The rent becomes owed again, as it was before.'
                }
                confirmLabel={override.action === 'waive' ? 'Waive' : override.action === 'cancel' ? 'Cancel rent' : 'Restore'}
                danger={override.action !== 'restore'}
                askReason
                onClose={() => setOverride(null)}
                onConfirm={(reason) => act(() => api(`/obligations/${override.obligation.id}/${override.action}`, { method: 'POST', body: { reason } }), 'Done')}
              />
            )}
          </>
        )
      }}
    </Async>
  )
}

function Cell({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-surface p-4">
      <dt className="text-[13px] text-ink-3">{label}</dt>
      <dd className="num mt-1 text-xl font-semibold">
        <Money value={value} />
      </dd>
    </div>
  )
}

// ───────────────────────── Deposit ─────────────────────────

const DEPOSIT_LABEL = { RECEIVED: 'Received', DEDUCTION: 'Deduction', REFUND: 'Refund' } as const

function Deposit({ leaseId, onAdd }: { leaseId: string; onAdd: () => void }) {
  const { can } = useAuth()
  const act = useAct()
  const deposit = useGet<DepositDto>(`/leases/${leaseId}/deposit`)
  const [voiding, setVoiding] = useState<string | null>(null)
  return (
    <Panel
      title="Security deposit"
      flush
      actions={
        can('deposits.manage') && (
          <Button size="sm" onClick={onAdd}>
            Record deposit entry
          </Button>
        )
      }
    >
      <Async query={deposit} rows={2}>
        {(d) => (
          <>
            <p className="border-b border-rule px-4 py-3 text-sm text-ink-2">
              Agreed <Money value={d.agreedAmount} />, received <Money value={d.received} />, deducted <Money value={d.deductions} />, refunded <Money value={d.refunds} /> ·{' '}
              <span className="text-ink">
                held now <Money value={d.balance} strong />
              </span>
              . A deposit is never counted as rent.
            </p>
            {d.transactions.length === 0 ? (
              <EmptyState title="No deposit money recorded yet" />
            ) : (
              <table className="ledger text-sm">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Entry</th>
                    <th className="right">Amount</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.transactions.map((txn) => (
                    <tr key={txn.id} className={txn.status === 'VOIDED' ? 'text-ink-3 line-through' : undefined}>
                      <td className="whitespace-nowrap">{date(txn.txnDate)}</td>
                      <td>
                        {DEPOSIT_LABEL[txn.type]}
                        {txn.method && <span className="text-ink-3">, {METHOD_LABELS[txn.method]}</span>}
                        {(txn.reason || txn.voidReason) && <span className="block text-[12.5px] text-ink-3 no-underline">{txn.status === 'VOIDED' ? `Voided: ${txn.voidReason}` : txn.reason}</span>}
                      </td>
                      <td className="right">
                        <Money value={txn.amount} />
                      </td>
                      <td className="right">
                        {txn.status === 'POSTED' && can('deposits.manage') && (
                          <Button size="sm" variant="ghost" onClick={() => setVoiding(txn.id)}>
                            Void
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </Async>
      {voiding && (
        <ConfirmDialog
          title="Void this deposit entry?"
          body="It will stop counting towards the deposit balance. The entry is kept and marked void."
          confirmLabel="Void entry"
          danger
          askReason
          onClose={() => setVoiding(null)}
          onConfirm={(reason) => act(() => api(`/deposit-transactions/${voiding}/void`, { method: 'POST', body: { reason } }), 'Entry voided')}
        />
      )}
    </Panel>
  )
}

function DepositDialog({ leaseId, onClose }: { leaseId: string; onClose: () => void }) {
  const act = useAct()
  const form = useForm({ type: 'RECEIVED' as 'RECEIVED' | 'DEDUCTION' | 'REFUND', amount: '', txnDate: todayLocal(), method: 'UPI', reference: '', reason: '' })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(createDepositTxnSchema)
    if (!input) return
    void form.run(async () => {
      await act(() => api(`/leases/${leaseId}/deposit/transactions`, { method: 'POST', body: input }), 'Deposit entry recorded')
      onClose()
    })
  }
  return (
    <Modal
      title="Record deposit entry"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="deposit-form" busy={form.busy}>
            Save entry
          </Button>
        </>
      }
    >
      <form id="deposit-form" onSubmit={submit} className="space-y-3" noValidate>
        <Field label="What happened" error={form.errors.type}>
          {(id) => (
            <Select id={id} {...form.bind('type')}>
              <option value="RECEIVED">Deposit received from the tenant</option>
              <option value="DEDUCTION">Deduction kept from the deposit</option>
              <option value="REFUND">Deposit refunded to the tenant</option>
            </Select>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`Amount (${currencySymbol()})`} error={form.errors.amount}>
            {(id) => <Input id={id} inputMode="decimal" {...form.bind('amount')} className="num" />}
          </Field>
          <Field label="Date" error={form.errors.txnDate}>
            {(id) => <Input id={id} type="date" max={todayLocal()} {...form.bind('txnDate')} />}
          </Field>
        </div>
        {form.values.type !== 'DEDUCTION' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Method">
              {(id) => (
                <Select id={id} {...form.bind('method')}>
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {METHOD_LABELS[m]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Reference" optional>
              {(id) => <Input id={id} {...form.bind('reference')} />}
            </Field>
          </div>
        )}
        <Field label={form.values.type === 'DEDUCTION' ? 'Reason for the deduction' : 'Note'} optional={form.values.type !== 'DEDUCTION'} error={form.errors.reason}>
          {(id) => <Input id={id} {...form.bind('reason')} />}
        </Field>
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
      </form>
    </Modal>
  )
}

// ───────────────────────── End / edit ─────────────────────────

function EndDialog({ lease, onClose, onDone }: { lease: LeaseDetailDto; onClose: () => void; onDone: (result: EndLeaseResultDto) => void }) {
  const act = useAct()
  const form = useForm({ moveOutDate: todayLocal(), reason: '', prorateFinalPeriod: true })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(endLeaseSchema)
    if (!input) return
    void form.run(async () => {
      const result = await act(() => api<EndLeaseResultDto>(`/leases/${lease.id}/end`, { method: 'POST', body: input }), 'Lease ended')
      onDone(result)
      onClose()
    })
  }
  return (
    <Modal
      title="End lease"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Keep lease</Button>
          <Button variant="danger" type="submit" form="end-form" busy={form.busy}>
            End lease
          </Button>
        </>
      }
    >
      <form id="end-form" onSubmit={submit} className="space-y-3" noValidate>
        <p className="text-sm text-ink-2">
          The unit becomes vacant from the day after move-out. Rent raised for later periods is cancelled. Everything already recorded for {lease.tenant.fullName} is kept.
        </p>
        <Field label="Last day in the unit" error={form.errors.moveOutDate}>
          {(id) => <Input id={id} type="date" min={lease.startDate} {...form.bind('moveOutDate')} />}
        </Field>
        <Field label="Reason" optional>
          {(id) => <Input id={id} {...form.bind('reason')} />}
        </Field>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={form.values.prorateFinalPeriod} onChange={(e) => form.set('prorateFinalPeriod', e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand" />
          <span>
            Charge the final period only for the days occupied
            <span className="block text-[13px] text-ink-3">Untick to charge the full period.</span>
          </span>
        </label>
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
      </form>
    </Modal>
  )
}

function EditDialog({ lease, onClose, onDone }: { lease: LeaseDetailDto; onClose: () => void; onDone: (warnings: string[]) => void }) {
  const act = useAct()
  const closed = lease.status === 'ENDED' || lease.status === 'TERMINATED'
  const form = useForm({ notes: lease.notes ?? '', graceDays: String(lease.graceDays), endDate: lease.endDate ?? '' })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    void form.run(async () => {
      const body = closed ? { notes: form.values.notes } : { notes: form.values.notes, graceDays: Number(form.values.graceDays), endDate: form.values.endDate || null }
      const updated = await act(() => api<LeaseDetailDto>(`/leases/${lease.id}`, { method: 'PATCH', body }), 'Lease updated')
      onDone(updated.warnings ?? [])
      onClose()
    })
  }
  return (
    <Modal
      title="Edit lease"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="edit-lease-form" busy={form.busy}>
            Save changes
          </Button>
        </>
      }
    >
      <form id="edit-lease-form" onSubmit={submit} className="space-y-3" noValidate>
        {!closed && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Agreed end date" optional error={form.errors.endDate} hint="Extend it, or clear it to make the lease open-ended.">
              {(id) => <Input id={id} type="date" min={lease.startDate} {...form.bind('endDate')} />}
            </Field>
            <Field label="Grace period (days)" error={form.errors.graceDays} hint="Applies to rent raised from now on.">
              {(id) => <Input id={id} type="number" min={0} max={60} {...form.bind('graceDays')} />}
            </Field>
          </div>
        )}
        <Field label="Notes" optional>
          {(id) => <Textarea id={id} {...form.bind('notes')} />}
        </Field>
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
      </form>
    </Modal>
  )
}

// ───────────────────────── Rent revision ─────────────────────────

function RevisionDialog({ lease, onClose }: { lease: LeaseDetailDto; onClose: () => void }) {
  const act = useAct()
  const form = useForm({ effectiveDate: '', amount: '', reason: '', applyToExisting: true })
  const [preview, setPreview] = useState<RevisionPreviewDto | null>(null)

  const send = (dryRun: boolean) => {
    const input = form.validate(createRevisionSchema, { ...form.values, dryRun })
    if (!input) return
    void form.run(async () => {
      if (dryRun) {
        setPreview(await api<RevisionPreviewDto>(`/leases/${lease.id}/revisions`, { method: 'POST', body: input }))
      } else {
        await act(() => api<RevisionPreviewDto>(`/leases/${lease.id}/revisions`, { method: 'POST', body: input }), 'Rent changed')
        onClose()
      }
    })
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    send(preview === null)
  }
  const edit = <K extends 'effectiveDate' | 'amount'>(key: K) => ({
    ...form.bind(key),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => (form.set(key, e.target.value), setPreview(null)),
  })

  return (
    <Modal
      title="Change rent"
      onClose={onClose}
      wide
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="revision-form" busy={form.busy}>
            {preview ? 'Confirm new rent' : 'Review change'}
          </Button>
        </>
      }
    >
      <form id="revision-form" onSubmit={submit} className="space-y-3" noValidate>
        <p className="text-sm text-ink-2">
          Current rent is <Money value={lease.currentRent} strong />. The new rent applies from the date you choose. Rent already paid, part-paid or past due is never changed.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`New rent (${currencySymbol()})`} error={form.errors.amount}>
            {(id) => <Input id={id} inputMode="decimal" {...edit('amount')} className="num" />}
          </Field>
          <Field label="Takes effect on" error={form.errors.effectiveDate}>
            {(id) => <Input id={id} type="date" min={lease.startDate} {...edit('effectiveDate')} />}
          </Field>
        </div>
        <Field label="Reason" optional>
          {(id) => <Input id={id} {...form.bind('reason')} placeholder="Annual increase" />}
        </Field>

        {preview && (
          <div className="space-y-3 rounded border border-rule p-3">
            <p className="text-sm">
              <Money value={preview.previousAmount} /> becomes <Money value={preview.newAmount} strong /> from {date(preview.effectiveDate)}.
            </p>
            {preview.repriceable.length > 0 && (
              <>
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" checked={form.values.applyToExisting} onChange={(e) => form.set('applyToExisting', e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand" />
                  <span>Also update these {preview.repriceable.length} rents that are already raised but not yet due and not paid:</span>
                </label>
                <ul className="space-y-1 pl-6 text-sm text-ink-2">
                  {preview.repriceable.map((r) => (
                    <li key={r.obligation.id}>
                      Due {date(r.obligation.dueDate)}: <Money value={r.obligation.expectedAmount} /> to <Money value={r.newExpectedAmount} strong />
                    </li>
                  ))}
                </ul>
              </>
            )}
            {preview.locked.length > 0 && (
              <p className="text-sm text-ink-2">
                {preview.locked.length} rent{preview.locked.length === 1 ? '' : 's'} in this range {preview.locked.length === 1 ? 'is' : 'are'} already paid, part-paid or past due and will stay as {preview.locked.length === 1 ? 'it is' : 'they are'}: due{' '}
                {preview.locked.map((o) => date(o.dueDate)).join(', ')}.
              </p>
            )}
            {preview.repriceable.length === 0 && preview.locked.length === 0 && <p className="text-sm text-ink-2">No rent has been raised for that date yet. New periods will use the new rent.</p>}
          </div>
        )}
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
      </form>
    </Modal>
  )
}

// ───────────────────────── Schedule change ─────────────────────────

function ScheduleDialog({ lease, onClose }: { lease: LeaseDetailDto; onClose: () => void }) {
  const act = useAct()
  const form = useForm({ effectiveFrom: '', frequency: 'MONTHLY' as RentFrequency, intervalUnit: 'DAY', intervalCount: '30', firstDueDate: '' })
  const [preview, setPreview] = useState<ScheduleChangePreviewDto | null>(null)
  const v = form.values

  const send = (dryRun: boolean) => {
    const input = form.validate(changeScheduleSchema, {
      effectiveFrom: v.effectiveFrom,
      frequency: v.frequency,
      ...(v.frequency === 'CUSTOM' ? { intervalUnit: v.intervalUnit, intervalCount: Number(v.intervalCount) } : {}),
      firstDueDate: v.firstDueDate || v.effectiveFrom,
      dryRun,
    })
    if (!input) return
    void form.run(async () => {
      if (dryRun) {
        setPreview(await api<ScheduleChangePreviewDto>(`/leases/${lease.id}/schedules`, { method: 'POST', body: input }))
      } else {
        await act(() => api(`/leases/${lease.id}/schedules`, { method: 'POST', body: input }), 'Billing schedule changed')
        onClose()
      }
    })
  }

  return (
    <Modal
      title="Change billing schedule"
      onClose={onClose}
      wide
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={form.busy} onClick={() => send(preview === null)}>
            {preview ? 'Confirm new schedule' : 'Review change'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-ink-2">
          Rent is currently billed {describeSchedule(lease.schedule).toLowerCase()}. The new schedule must begin on the first day of a billing period. Rent already raised keeps its dates; only unpaid future rent is replaced.
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="New schedule starts on" error={form.errors.effectiveFrom}>
            {(id) => <Input id={id} type="date" {...form.bind('effectiveFrom')} onChange={(e) => (form.set('effectiveFrom', e.target.value), setPreview(null))} />}
          </Field>
          <Field label="Rent falls due" error={form.errors.frequency}>
            {(id) => (
              <Select id={id} {...form.bind('frequency')} onChange={(e) => (form.set('frequency', e.target.value as RentFrequency), setPreview(null))}>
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
                {(id) => <Input id={id} type="number" min={1} {...form.bind('intervalCount')} />}
              </Field>
              <Field label="Unit of time">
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
          <Field label="First due date under the new schedule" optional error={form.errors.firstDueDate} hint="Defaults to the start date.">
            {(id) => <Input id={id} type="date" {...form.bind('firstDueDate')} />}
          </Field>
        </div>

        {preview && (
          <div className="grid gap-3 rounded border border-rule p-3 sm:grid-cols-2">
            <div>
              <p className="mb-1 text-sm font-medium">Replaced ({preview.toCancel.length})</p>
              {preview.toCancel.length === 0 ? (
                <p className="text-sm text-ink-2">Nothing already raised is affected.</p>
              ) : (
                <ul className="space-y-1 text-sm text-ink-2">
                  {preview.toCancel.map((o) => (
                    <li key={o.id}>
                      {date(o.periodStart)} to {date(o.periodEnd)}, <Money value={o.expectedAmount} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <p className="mb-1 text-sm font-medium">Raised instead (first {Math.min(6, preview.planned.length)})</p>
              <ul className="space-y-1 text-sm text-ink-2">
                {preview.planned.slice(0, 6).map((p) => (
                  <li key={p.periodStart}>
                    {date(p.periodStart)} to {date(p.periodEnd)}, due {date(p.dueDate)}, <Money value={p.expectedAmount} />
                  </li>
                ))}
              </ul>
            </div>
            <p className="text-[13px] text-ink-3 sm:col-span-2">The rent per period stays the same. If the amount should change with the new schedule, change the rent as well.</p>
          </div>
        )}
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
      </div>
    </Modal>
  )
}
