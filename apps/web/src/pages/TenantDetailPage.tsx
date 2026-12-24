import { ADJUSTMENT_TYPES, createAdjustmentSchema, fromMinor, toMinor, type AdjustmentType, type LedgerDto, type LedgerEntryType, type ObligationDto, type TenantAnalyticsDto, type TenantDto } from '@rental/shared'
import { Download, Pencil, Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import { Attachments } from '../components/Attachments'
import { BehaviourLabels, ScoreMeter } from '../components/charts'
import { PaymentDialog } from '../components/PaymentDialog'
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
  StatusPill,
  Tabs,
  useToast,
} from '../components/ui'
import { api, download, errorMessage } from '../lib/api'
import { useAuth } from '../lib/auth'
import { date, todayLocal, currencySymbol } from '../lib/format'
import { useAct, useForm, useGet, useList } from '../lib/hooks'
import { TenantDialog } from './TenantsPage'

type Tab = 'overview' | 'ledger' | 'behaviour' | 'files'

const LEASE_TONE = { ACTIVE: 'good', DRAFT: 'info', ENDED: 'neutral', TERMINATED: 'neutral' } as const
const LEASE_LABEL = { ACTIVE: 'Active', DRAFT: 'Draft', ENDED: 'Ended', TERMINATED: 'Ended early' } as const

export function TenantDetailPage() {
  const { id = '' } = useParams()
  const { can } = useAuth()
  const act = useAct()
  const tenant = useGet<TenantDto>(`/tenants/${id}`)
  const [tab, setTab] = useState<Tab>('overview')
  const [editing, setEditing] = useState(false)
  const [paying, setPaying] = useState<string | null>(null)

  return (
    <Async query={tenant}>
      {(t) => {
        const activeLease = t.leases.find((l) => l.status === 'ACTIVE')
        return (
          <>
            <PageHeader
              back={{ to: '/tenants', label: 'Tenants' }}
              title={t.fullName}
              subtitle={
                <span className="flex flex-wrap items-center gap-2">
                  <span className="num">{t.phone}</span>
                  {!t.isActive && <Pill>Inactive</Pill>}
                </span>
              }
              actions={
                <>
                  {can('payments.record') && activeLease && (
                    <Button variant="primary" onClick={() => setPaying(activeLease.leaseId)}>
                      Record payment
                    </Button>
                  )}
                  {can('tenants.manage') && (
                    <Button icon={<Pencil size={15} aria-hidden />} onClick={() => setEditing(true)}>
                      Edit
                    </Button>
                  )}
                </>
              }
            />
            <Tabs
              value={tab}
              onChange={setTab}
              tabs={[
                { id: 'overview', label: 'Overview' },
                ...(can('ledger.view') ? [{ id: 'ledger' as const, label: 'Ledger' }] : []),
                ...(can('analytics.view') ? [{ id: 'behaviour' as const, label: 'Payment behaviour' }] : []),
                { id: 'files', label: 'Files' },
              ]}
            />

            {tab === 'overview' && (
              <div className="space-y-4">
                <Panel title="Details">
                  <Details
                    items={[
                      ['Phone', <span className="num">{t.phone}</span>],
                      ['Email', t.email],
                      ['Address', t.address],
                      ['ID', t.idType || t.idNumber ? `${t.idType ?? ''} ${t.idNumber ?? ''}`.trim() : null],
                      ['Notes', t.notes],
                    ]}
                  />
                  {can('tenants.manage') && (
                    <div className="mt-4 border-t border-rule pt-3">
                      <Button
                        size="sm"
                        onClick={() => void act(() => api(`/tenants/${id}`, { method: 'PATCH', body: { isActive: !t.isActive } }), t.isActive ? 'Marked inactive' : 'Marked active')}
                      >
                        {t.isActive ? 'Mark as inactive' : 'Mark as active'}
                      </Button>
                    </div>
                  )}
                </Panel>
                <Panel
                  title="Leases"
                  flush
                  actions={
                    can('leases.manage') &&
                    t.isActive && (
                      <LinkButton size="sm" to={`/leases/new?tenantId=${t.id}`} icon={<Plus size={15} aria-hidden />}>
                        New lease
                      </LinkButton>
                    )
                  }
                >
                  {t.leases.length === 0 ? (
                    <EmptyState title="No lease yet" body="Create a lease to place this tenant in a unit and start raising rent." />
                  ) : (
                    <table className="ledger">
                      <thead>
                        <tr>
                          <th>Unit</th>
                          <th>Period</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {t.leases.map((lease) => (
                          <tr key={lease.leaseId}>
                            <td>
                              <Link to={`/leases/${lease.leaseId}`} className="font-medium hover:text-brand hover:underline">
                                {lease.unitName}
                              </Link>
                              <span className="block text-[13px] text-ink-2">{lease.propertyName}</span>
                            </td>
                            <td>
                              {date(lease.startDate)} to {lease.endDate ? date(lease.endDate) : 'open-ended'}
                            </td>
                            <td>
                              <Pill tone={LEASE_TONE[lease.status]}>{LEASE_LABEL[lease.status]}</Pill>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </Panel>
              </div>
            )}
            {tab === 'ledger' && <Ledger tenantId={id} />}
            {tab === 'behaviour' && <Behaviour tenantId={id} />}
            {tab === 'files' && <Attachments entityType="tenant" entityId={id} canWrite={can('tenants.create')} defaultKind="ID_PROOF" />}

            {editing && <TenantDialog tenant={t} onClose={() => setEditing(false)} />}
            {paying && <PaymentDialog leaseId={paying} onClose={() => setPaying(null)} />}
          </>
        )
      }}
    </Async>
  )
}

// ───────────────────────── Ledger ─────────────────────────

const ENTRY_LABEL: Record<LedgerEntryType, string> = {
  OPENING_BALANCE: 'Opening balance',
  RENT: 'Rent',
  PAYMENT: 'Payment',
  PAYMENT_REVERSAL: 'Reversal',
  WAIVER: 'Waiver',
  CHARGE: 'Charge',
  CREDIT: 'Credit',
}

function Ledger({ tenantId }: { tenantId: string }) {
  const { can } = useAuth()
  const toast = useToast()
  const act = useAct()
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [adjusting, setAdjusting] = useState(false)
  const [voiding, setVoiding] = useState<string | null>(null)
  const range = { ...(from ? { from } : {}), ...(to ? { to } : {}) }
  const ledger = useGet<LedgerDto>(`/tenants/${tenantId}/ledger`, range)
  const exportAs = (format: 'pdf' | 'xlsx') => download(`/tenants/${tenantId}/ledger/export`, { ...range, format }).catch((err) => toast(errorMessage(err), 'critical'))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-[13px] text-ink-2">
          <span className="mb-1 block font-medium">From</span>
          <Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="sm:w-40" />
        </label>
        <label className="text-[13px] text-ink-2">
          <span className="mb-1 block font-medium">To</span>
          <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="sm:w-40" />
        </label>
        <div className="ml-auto flex flex-wrap gap-2">
          {can('obligations.override') && (
            <Button icon={<Plus size={15} aria-hidden />} onClick={() => setAdjusting(true)}>
              Add adjustment
            </Button>
          )}
          <Button icon={<Download size={15} aria-hidden />} onClick={() => void exportAs('pdf')}>
            PDF
          </Button>
          <Button icon={<Download size={15} aria-hidden />} onClick={() => void exportAs('xlsx')}>
            Excel
          </Button>
        </div>
      </div>

      <Async query={ledger}>
        {(l) => (
          <>
            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-rule bg-rule sm:grid-cols-4">
              <Balance label={l.closingBalance.startsWith('-') ? 'In credit' : 'Balance owed'} value={l.closingBalance.replace('-', '')} strong />
              <Balance label="Outstanding rent" value={l.totals.outstanding} />
              <Balance label="Of which overdue" value={l.totals.overdue} />
              <Balance label="Advance held" value={l.totals.unallocatedCredit} />
            </dl>

            <Panel flush>
              {l.entries.length === 0 && l.openingBalance === '0.00' ? (
                <EmptyState title="No entries in this period" body="Rent appears here on the day it falls due; payments on the day they were received." />
              ) : (
                <div className="overflow-x-auto">
                  <table className="ledger">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Entry</th>
                        <th className="right">Debit</th>
                        <th className="right">Credit</th>
                        <th className="right">Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(from || l.openingBalance !== '0.00') && (
                        <tr>
                          <td className="text-ink-2">{from ? date(from) : ''}</td>
                          <td className="text-ink-2">Balance brought forward</td>
                          <td />
                          <td />
                          <td className="right">
                            <Money value={l.openingBalance} />
                          </td>
                        </tr>
                      )}
                      {l.entries.map((e, i) => (
                        <tr key={`${e.ref.id}-${e.type}-${i}`}>
                          <td className="num whitespace-nowrap">{date(e.date)}</td>
                          <td>
                            <span className="font-medium">{ENTRY_LABEL[e.type]}</span>
                            <span className="block text-[13px] text-ink-2">{e.description.replace(/^(Opening balance|Charge|Credit): /, '')}</span>
                            {e.status && (
                              <span className="mt-1 inline-block">
                                <StatusPill status={e.status} />
                              </span>
                            )}
                            {e.ref.kind === 'adjustment' && can('obligations.override') && (
                              <button type="button" onClick={() => setVoiding(e.ref.id)} className="ml-2 text-[12.5px] text-ink-3 underline hover:text-critical-ink">
                                Void
                              </button>
                            )}
                          </td>
                          <td className="right">{e.debit && <Money value={e.debit} />}</td>
                          <td className="right">{e.credit && <Money value={e.credit} />}</td>
                          <td className="right">
                            <Money value={e.balance} strong />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colSpan={4}>Closing balance {l.closingBalance.startsWith('-') ? '(tenant is in credit)' : ''}</td>
                        <td className="right">
                          <Money value={l.closingBalance} />
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </Panel>

            {l.deposits.some((d) => d.transactions.length > 0 || d.agreedAmount !== '0.00') && (
              <Panel title="Security deposit">
                <p className="mb-3 text-sm text-ink-2">Held on the tenant's behalf. It is not rent and is not part of the balance above.</p>
                <Details
                  items={[
                    ['Agreed', <Money value={sum(l.deposits.map((d) => d.agreedAmount))} />],
                    ['Received', <Money value={sum(l.deposits.map((d) => d.received))} />],
                    ['Deducted', <Money value={sum(l.deposits.map((d) => d.deductions))} />],
                    ['Refunded', <Money value={sum(l.deposits.map((d) => d.refunds))} />],
                    ['Held now', <Money value={sum(l.deposits.map((d) => d.balance))} strong />],
                  ]}
                />
              </Panel>
            )}
          </>
        )}
      </Async>

      {adjusting && <AdjustmentDialog tenantId={tenantId} onClose={() => setAdjusting(false)} />}
      {voiding && (
        <ConfirmDialog
          title="Void this adjustment?"
          body="It will be removed from the ledger balance. The record itself is kept."
          confirmLabel="Void adjustment"
          danger
          askReason
          onClose={() => setVoiding(null)}
          onConfirm={(reason) => act(() => api(`/adjustments/${voiding}/void`, { method: 'POST', body: { reason } }), 'Adjustment voided')}
        />
      )}
    </div>
  )
}

const sum = (values: string[]): string => fromMinor(values.reduce((total, v) => total + toMinor(v), 0))

function Balance({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="bg-surface p-4">
      <dt className="text-[13px] text-ink-3">{label}</dt>
      <dd className={`num mt-1 font-semibold ${strong ? 'text-2xl' : 'text-lg'}`}>
        <Money value={value} />
      </dd>
    </div>
  )
}

const ADJUSTMENT_LABEL: Record<AdjustmentType, string> = {
  OPENING_BALANCE: 'Opening balance: arrears carried over from old records',
  CHARGE: 'Charge: something extra the tenant owes',
  CREDIT: 'Credit: reduce what the tenant owes',
}

function AdjustmentDialog({ tenantId, onClose }: { tenantId: string; onClose: () => void }) {
  const act = useAct()
  const form = useForm({ type: 'CHARGE' as AdjustmentType, amount: '', adjustmentDate: todayLocal(), reason: '' })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(createAdjustmentSchema)
    if (!input) return
    void form.run(async () => {
      await act(() => api(`/tenants/${tenantId}/adjustments`, { method: 'POST', body: input }), 'Adjustment added')
      onClose()
    })
  }
  return (
    <Modal
      title="Add ledger adjustment"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="adjustment-form" busy={form.busy}>
            Add adjustment
          </Button>
        </>
      }
    >
      <form id="adjustment-form" onSubmit={submit} className="space-y-3" noValidate>
        <Field label="Kind" error={form.errors.type}>
          {(id) => (
            <Select id={id} {...form.bind('type')}>
              {ADJUSTMENT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {ADJUSTMENT_LABEL[type]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`Amount (${currencySymbol()})`} error={form.errors.amount}>
            {(id) => <Input id={id} inputMode="decimal" {...form.bind('amount')} className="num" />}
          </Field>
          <Field label="Date" error={form.errors.adjustmentDate}>
            {(id) => <Input id={id} type="date" max={todayLocal()} {...form.bind('adjustmentDate')} />}
          </Field>
        </div>
        <Field label="Reason" error={form.errors.reason} hint="Shown on the ledger and kept in the audit log.">
          {(id) => <Input id={id} {...form.bind('reason')} />}
        </Field>
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
      </form>
    </Modal>
  )
}

// ───────────────────────── Payment behaviour ─────────────────────────

function Behaviour({ tenantId }: { tenantId: string }) {
  const summary = useGet<TenantAnalyticsDto>(`/analytics/tenants/${tenantId}`)
  const history = useList<ObligationDto>('/obligations', { tenantId, pageSize: 100, sort: '-dueDate' })
  return (
    <div className="space-y-4">
      <Async query={summary}>
        {(s) => (
          <Panel title="Reliability">
            <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <div>
                {s.reliabilityScore === null ? (
                  <p className="text-sm text-ink-2">A score appears once this tenant has three rents that are either fully paid or overdue. So far there {s.assessedCount === 1 ? 'is 1' : `are ${s.assessedCount}`}.</p>
                ) : (
                  <>
                    <p className="text-[52px] leading-none font-semibold tracking-tight">
                      {s.reliabilityScore}
                      <span className="text-xl font-medium text-ink-3"> / 100</span>
                    </p>
                    <div className="mt-3">
                      <BehaviourLabels labels={s.labels} />
                    </div>
                  </>
                )}
              </div>
              {s.components && (
                <div>
                  <p className="mb-2 text-sm text-ink-2">How the score is made up, from the last {s.assessedCount} rents that are paid or overdue:</p>
                  <table className="ledger text-sm">
                    <thead>
                      <tr>
                        <th>Part</th>
                        <th className="right">Result</th>
                        <th className="right">Weight</th>
                        <th className="right">Points</th>
                      </tr>
                    </thead>
                    <tbody>
                      <Part name="Paid within the grace period" detail={`${s.onTimeCount} of ${s.assessedCount}`} value={s.components.onTimeRate} weight={60} />
                      <Part name="How late, on average" detail="Capped at 30 days beyond grace" value={s.components.delay} weight={25} />
                      <Part name="Not in arrears now" detail={`Overdue: ${s.overdue}`} value={s.components.arrears} weight={15} />
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="mt-5 border-t border-rule pt-4">
              <Details
                items={[
                  ['Rents raised', s.totalObligations],
                  ['Total paid', <Money value={s.totalPaid} />],
                  ['Outstanding', <Money value={s.outstanding} />],
                  ['Paid on time', s.onTimeCount],
                  ['Paid late or overdue', s.lateCount],
                  ['Paid before the due date', s.earlyCount],
                  ['Average delay', `${s.averageDelayDays} day${s.averageDelayDays === 1 ? '' : 's'} after due`],
                  ['Late in a row', s.consecutiveLate],
                  ['Trend', s.trend ? s.trend.charAt(0) + s.trend.slice(1).toLowerCase() : 'Needs six rents to tell'],
                ]}
              />
            </div>
          </Panel>
        )}
      </Async>
      <Panel title="Payment history" flush>
        <Async query={history}>
          {(page) => (
            <DataTable
              rows={page.data.filter((o) => o.status !== 'CANCELLED')}
              rowKey={(o) => o.id}
              empty={<EmptyState title="No rent has been raised yet" />}
              columns={[
                { key: 'due', header: 'Due', cell: (o) => <span className="num whitespace-nowrap">{date(o.dueDate)}</span> },
                { key: 'amount', header: 'Rent', align: 'right', cell: (o) => <Money value={o.expectedAmount} /> },
                { key: 'paid', header: 'Paid', align: 'right', cell: (o) => <Money value={o.paidAmount} /> },
                { key: 'settled', header: 'Settled on', wide: true, cell: (o) => (o.settledOn ? date(o.settledOn) : <span className="text-ink-3">—</span>) },
                {
                  key: 'late',
                  header: 'Days late',
                  align: 'right',
                  wide: true,
                  cell: (o) => <span className="num">{o.lateDaysBeyondGrace !== null ? (o.lateDaysBeyondGrace > 0 ? o.lateDaysBeyondGrace : 0) : o.daysOverdue > 0 ? o.daysOverdue : '—'}</span>,
                },
                { key: 'status', header: 'Status', cell: (o) => <StatusPill status={o.status} overdue={o.isOverdue} /> },
              ]}
            />
          )}
        </Async>
      </Panel>
    </div>
  )
}

function Part({ name, detail, value, weight }: { name: string; detail: string; value: number; weight: number }) {
  return (
    <tr>
      <td>
        {name}
        <span className="block text-[12.5px] text-ink-3">{detail}</span>
      </td>
      <td className="right num">{Math.round(value * 100)}%</td>
      <td className="right num text-ink-2">{weight}</td>
      <td className="right num font-medium">{(value * weight).toFixed(1)}</td>
    </tr>
  )
}
