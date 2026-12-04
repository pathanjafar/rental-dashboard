import { PAYMENT_METHODS, allocateOldestFirst, correctPaymentSchema, fromMinor, toMinor, type CreatePaymentResultDto, type ObligationDto, type PaymentDto, type PaymentMethod } from '@rental/shared'
import { Download } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { Attachments } from '../components/Attachments'
import { Async, Banner, Button, ConfirmDialog, DataTable, Details, EmptyState, Field, Input, Modal, Money, PageHeader, Pagination, Panel, Pill, SearchInput, Select, Toolbar, useDebounced, useToast } from '../components/ui'
import { api, download, errorMessage, newIdempotencyKey } from '../lib/api'
import { useAuth } from '../lib/auth'
import { METHOD_LABELS, date, dateTime, todayLocal, currencySymbol, money } from '../lib/format'
import { useAct, useForm, useGet, useList } from '../lib/hooks'

export function PaymentsPage() {
  const { can } = useAuth()
  const toast = useToast()
  const [search, setSearch] = useState('')
  const [method, setMethod] = useState('')
  const [status, setStatus] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useState<string | null>(null)
  const term = useDebounced(search)
  const payments = useList<PaymentDto>('/payments', { search: term, method, status, from, to, page, pageSize: 25 })
  const reset = () => setPage(1)

  const exportAs = (format: 'pdf' | 'xlsx') => {
    const range = from && to ? { preset: 'custom', from, to } : { preset: 'this_year' }
    return download('/reports/export', { type: 'payments', format, ...range }).catch((err) => toast(errorMessage(err), 'critical'))
  }

  return (
    <>
      <PageHeader
        title="Payments"
        subtitle="Money received from tenants. Use the Record payment button to add one."
        actions={
          can('reports.view') && (
            <>
              <Button icon={<Download size={15} aria-hidden />} onClick={() => void exportAs('xlsx')}>
                Excel
              </Button>
              <Button icon={<Download size={15} aria-hidden />} onClick={() => void exportAs('pdf')}>
                PDF
              </Button>
            </>
          )
        }
      />
      <Toolbar>
        <SearchInput value={search} onChange={(v) => (setSearch(v), reset())} placeholder="Tenant, reference or receipt no." />
        <Select value={method} onChange={(e) => (setMethod(e.target.value), reset())} className="w-40" aria-label="Method">
          <option value="">Any method</option>
          {PAYMENT_METHODS.map((m) => (
            <option key={m} value={m}>
              {METHOD_LABELS[m]}
            </option>
          ))}
        </Select>
        <Select value={status} onChange={(e) => (setStatus(e.target.value), reset())} className="w-36" aria-label="Status">
          <option value="">Any status</option>
          <option value="POSTED">Posted</option>
          <option value="REVERSED">Reversed</option>
        </Select>
        <label className="flex items-center gap-2 text-[13px] text-ink-2">
          From
          <Input type="date" value={from} max={to || undefined} onChange={(e) => (setFrom(e.target.value), reset())} className="w-40" />
        </label>
        <label className="flex items-center gap-2 text-[13px] text-ink-2">
          to
          <Input type="date" value={to} min={from || undefined} onChange={(e) => (setTo(e.target.value), reset())} className="w-40" />
        </label>
      </Toolbar>
      <Panel flush>
        <Async query={payments}>
          {(result) => (
            <>
              <DataTable
                rows={result.data}
                rowKey={(p) => p.id}
                onRowClick={(p) => setOpenId(p.id)}
                empty={<EmptyState title="No payments match" body="Payments appear here as soon as they are recorded." />}
                columns={[
                  { key: 'date', header: 'Received', cell: (p) => <span className="num whitespace-nowrap">{date(p.paymentDate)}</span> },
                  {
                    key: 'tenant',
                    header: 'Tenant',
                    cell: (p) => (
                      <>
                        <span className="font-medium">{p.tenant.fullName}</span>
                        <span className="block text-[13px] text-ink-2">
                          {p.unit.name}, {p.property.name}
                        </span>
                      </>
                    ),
                  },
                  { key: 'receipt', header: 'Receipt', wide: true, cell: (p) => <span className="num">{p.receiptNo}</span> },
                  {
                    key: 'method',
                    header: 'Method',
                    wide: true,
                    cell: (p) => (
                      <>
                        {METHOD_LABELS[p.method]}
                        {p.reference && <span className="block text-[13px] text-ink-3">{p.reference}</span>}
                      </>
                    ),
                  },
                  {
                    key: 'amount',
                    header: 'Amount',
                    align: 'right',
                    cell: (p) => (
                      <>
                        <span className={p.status === 'REVERSED' ? 'text-ink-3 line-through' : ''}>
                          <Money value={p.amount} strong />
                        </span>
                        {p.unallocatedAmount !== '0.00' && <span className="num block text-[12.5px] text-ink-3">{fromMinor(toMinor(p.unallocatedAmount)).replace(/\.00$/, '')} held as advance</span>}
                      </>
                    ),
                  },
                  { key: 'status', header: 'Status', cell: (p) => <Pill tone={p.status === 'POSTED' ? 'good' : 'neutral'}>{p.status === 'POSTED' ? 'Posted' : 'Reversed'}</Pill> },
                ]}
              />
              <Pagination meta={result.meta} onPage={setPage} />
            </>
          )}
        </Async>
      </Panel>
      {openId && <PaymentDetail id={openId} onClose={() => setOpenId(null)} onOpen={setOpenId} />}
    </>
  )
}

function PaymentDetail({ id, onClose, onOpen }: { id: string; onClose: () => void; onOpen: (id: string) => void }) {
  const { can } = useAuth()
  const act = useAct()
  const payment = useGet<PaymentDto>(`/payments/${id}`)
  const [mode, setMode] = useState<'view' | 'reverse' | 'correct' | 'apply'>('view')

  if (mode === 'reverse' && payment.data) {
    return (
      <ConfirmDialog
        title={`Reverse ${payment.data.receiptNo}?`}
        body="The rent it settled becomes owed again. The payment stays on record, marked as reversed, with your reason."
        confirmLabel="Reverse payment"
        danger
        askReason
        onClose={() => setMode('view')}
        onConfirm={(reason) => act(() => api(`/payments/${id}/reverse`, { method: 'POST', body: { reason } }), 'Payment reversed')}
      />
    )
  }
  if (mode === 'correct' && payment.data) return <CorrectDialog payment={payment.data} onClose={() => setMode('view')} onDone={onOpen} />
  if (mode === 'apply' && payment.data) return <ApplyCreditDialog payment={payment.data} onClose={() => setMode('view')} />

  return (
    <Modal title="Payment" onClose={onClose} wide>
      <Async query={payment}>
        {(p) => (
          <div className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className={`text-[34px] leading-none font-semibold ${p.status === 'REVERSED' ? 'text-ink-3 line-through' : ''}`}>
                  <Money value={p.amount} />
                </p>
                <p className="mt-2 text-sm text-ink-2">
                  {p.receiptNo} · <Pill tone={p.status === 'POSTED' ? 'good' : 'neutral'}>{p.status === 'POSTED' ? 'Posted' : 'Reversed'}</Pill>
                </p>
              </div>
              {p.status === 'POSTED' && (
                <div className="flex flex-wrap gap-2">
                  {p.unallocatedAmount !== '0.00' && can('payments.record') && (
                    <Button size="sm" variant="primary" onClick={() => setMode('apply')}>
                      Apply advance
                    </Button>
                  )}
                  {can('payments.reverse') && (
                    <>
                      <Button size="sm" onClick={() => setMode('correct')}>
                        Correct
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => setMode('reverse')}>
                        Reverse
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>

            {p.status === 'REVERSED' && (
              <Banner tone="warn">
                Reversed {dateTime(p.reversedAt)}
                {p.reversedBy ? ` by ${p.reversedBy.name}` : ''}: {p.reversalReason}
                {p.correctedByPaymentId && (
                  <>
                    {' '}
                    <button type="button" className="underline" onClick={() => onOpen(p.correctedByPaymentId!)}>
                      See the replacement
                    </button>
                  </>
                )}
              </Banner>
            )}
            {p.correctsPaymentId && (
              <Banner tone="info">
                This replaces an earlier entry.{' '}
                <button type="button" className="underline" onClick={() => onOpen(p.correctsPaymentId!)}>
                  See the original
                </button>
              </Banner>
            )}

            <Details
              items={[
                ['Tenant', <Link to={`/tenants/${p.tenant.id}`} className="text-brand hover:underline">{p.tenant.fullName}</Link>],
                ['Unit', `${p.unit.name}, ${p.property.name}`],
                ['Received on', date(p.paymentDate)],
                ['Method', METHOD_LABELS[p.method]],
                ['Reference', p.reference],
                ['Notes', p.notes],
                ['Entered by', p.createdBy ? `${p.createdBy.name}, ${dateTime(p.createdAt)}` : dateTime(p.createdAt)],
                ['Held as advance', <Money value={p.unallocatedAmount} />],
              ]}
            />

            <div>
              <h3 className="mb-1.5 text-sm font-semibold">Applied to</h3>
              {p.allocations.length === 0 ? (
                <p className="text-sm text-ink-2">Not applied to any rent. The whole amount is held as advance.</p>
              ) : (
                <table className="ledger text-sm">
                  <thead>
                    <tr>
                      <th>Rent for</th>
                      <th>Due</th>
                      <th className="right">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.allocations.map((a) => (
                      <tr key={a.id} className={a.reversed ? 'text-ink-3 line-through' : undefined}>
                        <td>
                          {date(a.periodStart)} to {date(a.periodEnd)}
                        </td>
                        <td className="whitespace-nowrap">{date(a.dueDate)}</td>
                        <td className="right">
                          <Money value={a.amount} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div>
              <h3 className="mb-1.5 text-sm font-semibold">Receipt</h3>
              <Attachments bare entityType="payment" entityId={p.id} canWrite={can('payments.record')} defaultKind="RECEIPT" />
            </div>
          </div>
        )}
      </Async>
    </Modal>
  )
}

function CorrectDialog({ payment, onClose, onDone }: { payment: PaymentDto; onClose: () => void; onDone: (id: string) => void }) {
  const act = useAct()
  const key = useRef(newIdempotencyKey())
  const form = useForm({
    amount: payment.amount.replace(/\.00$/, ''),
    paymentDate: payment.paymentDate,
    method: payment.method as PaymentMethod,
    reference: payment.reference ?? '',
    reason: '',
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(correctPaymentSchema)
    if (!input) return
    void form.run(async () => {
      const result = await act(
        () => api<CreatePaymentResultDto>(`/payments/${payment.id}/correct`, { method: 'POST', headers: { 'Idempotency-Key': key.current }, body: input }),
        'Payment corrected',
      )
      onDone(result.payment.id)
      onClose()
    })
  }
  return (
    <Modal
      title={`Correct ${payment.receiptNo}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="correct-form" busy={form.busy}>
            Save correction
          </Button>
        </>
      }
    >
      <form id="correct-form" onSubmit={submit} className="space-y-3" noValidate>
        <p className="text-sm text-ink-2">A recorded payment is never edited. The original is reversed and a corrected one is recorded in its place; both stay on record, linked to each other.</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label={`Correct amount (${currencySymbol()})`} error={form.errors.amount}>
            {(id) => <Input id={id} inputMode="decimal" {...form.bind('amount')} className="num" />}
          </Field>
          <Field label="Received on" error={form.errors.paymentDate}>
            {(id) => <Input id={id} type="date" max={todayLocal()} {...form.bind('paymentDate')} />}
          </Field>
          <Field label="Method" error={form.errors.method}>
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
        <Field label="What was wrong" error={form.errors.reason}>
          {(id) => <Input id={id} {...form.bind('reason')} placeholder="Amount was mistyped" />}
        </Field>
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
      </form>
    </Modal>
  )
}

/** Applies advance sitting on a payment to rent that is still owed, oldest first among those ticked. */
function ApplyCreditDialog({ payment, onClose }: { payment: PaymentDto; onClose: () => void }) {
  const act = useAct()
  const open = useList<ObligationDto>('/obligations', { leaseId: payment.leaseId ?? '', view: 'OPEN', pageSize: 100 }, payment.leaseId !== null)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const dues = open.data?.data ?? []
  const plan = allocateOldestFirst(
    toMinor(payment.unallocatedAmount),
    dues.filter((o) => ticked.has(o.id)).map((o) => ({ id: o.id, dueDate: o.dueDate, outstandingMinor: toMinor(o.outstandingAmount) })),
  )
  const applied = new Map(plan.allocations.map((a) => [a.obligationId, a.amountMinor]))

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await act(
        () => api(`/payments/${payment.id}/allocate`, { method: 'POST', body: { allocations: plan.allocations.map((a) => ({ obligationId: a.obligationId, amount: fromMinor(a.amountMinor) })) } }),
        'Advance applied',
      )
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Apply advance to rent"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} disabled={plan.allocations.length === 0} onClick={() => void save()}>
            Apply
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-ink-2">
        <Money value={payment.unallocatedAmount} strong /> from {payment.receiptNo} is held as advance. Tick the rent it should pay.
      </p>
      <Async query={open} rows={3}>
        {() =>
          dues.length === 0 ? (
            <EmptyState title="Nothing is owed on this lease right now" body="The advance stays on the payment until there is rent to apply it to." />
          ) : (
            <ul className="rounded border border-rule">
              {dues.map((o) => (
                <li key={o.id} className="border-b border-rule last:border-b-0">
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-sunken">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-brand"
                      checked={ticked.has(o.id)}
                      onChange={() =>
                        setTicked((current) => {
                          const next = new Set(current)
                          if (next.has(o.id)) next.delete(o.id)
                          else next.add(o.id)
                          return next
                        })
                      }
                    />
                    <span className="flex-1 text-sm">Due {date(o.dueDate)}</span>
                    <span className="text-right text-sm">
                      <Money value={o.outstandingAmount} />
                      <span className="num block text-[12.5px] text-ink-3">{applied.has(o.id) ? `applies ${money(fromMinor(applied.get(o.id)!))}` : ''}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )
        }
      </Async>
      {error && (
        <div className="mt-3">
          <Banner tone="critical">{error}</Banner>
        </div>
      )}
    </Modal>
  )
}
