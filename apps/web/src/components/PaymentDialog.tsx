import {
  PAYMENT_METHODS,
  allocateOldestFirst,
  fromMinor,
  isMoney,
  toMinor,
  type CreatePaymentResultDto,
  type LeaseDto,
  type ObligationDto,
  type PaymentDto,
  type PaymentMethod,
} from '@rental/shared'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, api, errorMessage, newIdempotencyKey } from '../lib/api'
import { METHOD_LABELS, date, money, todayLocal, currencySymbol } from '../lib/format'
import { useAct, useGet, useList } from '../lib/hooks'
import { Banner, Button, Field, Input, LoadingRows, Modal, SearchInput, StatusPill, cx, useDebounced } from './ui'

/**
 * Recording a payment is the thing done most often, so it is built to be quick:
 * find the tenant, the amount owed is already filled in, pick the method, save.
 * The amount is applied to the oldest ticked dues first; anything left over is
 * kept as the tenant's advance.
 */
export function PaymentDialog({ onClose, leaseId: presetLeaseId, obligationIds }: { onClose: () => void; leaseId?: string; /** The dues to tick at the start. Left out, everything already due is ticked. */ obligationIds?: string[] }) {
  const [leaseId, setLeaseId] = useState<string | null>(presetLeaseId ?? null)
  return leaseId ? (
    <PaymentForm leaseId={leaseId} onClose={onClose} {...(obligationIds ? { focusObligationIds: obligationIds } : {})} onChangeLease={presetLeaseId ? undefined : () => setLeaseId(null)} />
  ) : (
    <LeasePicker onPick={setLeaseId} onClose={onClose} />
  )
}

function LeasePicker({ onPick, onClose }: { onPick: (leaseId: string) => void; onClose: () => void }) {
  const [search, setSearch] = useState('')
  const term = useDebounced(search, 200)
  const leases = useList<LeaseDto>('/leases', { status: 'ACTIVE', search: term, pageSize: 20 })

  return (
    <Modal title="Record payment" onClose={onClose}>
      <SearchInput value={search} onChange={setSearch} placeholder="Tenant name or unit" />
      <div className="mt-3 max-h-[52dvh] overflow-y-auto rounded border border-rule">
        {leases.isPending ? (
          <LoadingRows rows={4} />
        ) : leases.isError ? (
          <p className="p-4 text-sm text-critical-ink">{errorMessage(leases.error)}</p>
        ) : leases.data.data.length === 0 ? (
          <p className="p-4 text-sm text-ink-2">{term ? 'No active lease matches that search.' : 'There are no active leases yet.'}</p>
        ) : (
          <ul>
            {leases.data.data.map((lease) => (
              <li key={lease.id} className="border-b border-rule last:border-b-0">
                <button type="button" onClick={() => onPick(lease.id)} className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-sunken">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{lease.tenant.fullName}</span>
                    <span className="block truncate text-[13px] text-ink-2">
                      {lease.unit.name}, {lease.property.name}
                    </span>
                  </span>
                  <span className="num text-sm text-ink-2">{money(lease.currentRent)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  )
}

function PaymentForm({ leaseId, focusObligationIds, onClose, onChangeLease }: { leaseId: string; focusObligationIds?: string[]; onClose: () => void; onChangeLease: (() => void) | undefined }) {
  const act = useAct()
  const lease = useGet<LeaseDto>(`/leases/${leaseId}`)
  const open = useList<ObligationDto>('/obligations', { leaseId, view: 'OPEN', pageSize: 100 })
  const today = todayLocal()

  const [amount, setAmount] = useState('')
  const [paymentDate, setPaymentDate] = useState(today)
  const [method, setMethod] = useState<PaymentMethod>('UPI')
  const [reference, setReference] = useState('')
  const [notes, setNotes] = useState('')
  const [ticked, setTicked] = useState<Set<string> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [duplicate, setDuplicate] = useState<PaymentDto | null>(null)
  const [saved, setSaved] = useState<PaymentDto | null>(null)
  // One key for this dialog: pressing Save twice can only ever create one payment.
  const key = useRef(newIdempotencyKey())

  const dues = useMemo(() => open.data?.data ?? [], [open.data])

  // First load: tick what is already due (or the ones the user came from) and fill in the total.
  useEffect(() => {
    if (ticked !== null || !open.data) return
    const initial = focusObligationIds ? dues.filter((o) => focusObligationIds.includes(o.id)) : dues.filter((o) => o.dueDate <= today)
    const chosen = initial.length > 0 ? initial : dues.slice(0, 1)
    setTicked(new Set(chosen.map((o) => o.id)))
    setAmount(fromMinor(chosen.reduce((sum, o) => sum + toMinor(o.outstandingAmount), 0)).replace(/\.00$/, ''))
  }, [open.data, dues, ticked, focusObligationIds, today])

  const amountMinor = isMoney(amount) && toMinor(amount) > 0 ? toMinor(amount) : 0
  const plan = useMemo(() => {
    const chosen = dues.filter((o) => ticked?.has(o.id)).map((o) => ({ id: o.id, dueDate: o.dueDate, outstandingMinor: toMinor(o.outstandingAmount) }))
    return allocateOldestFirst(amountMinor, chosen)
  }, [dues, ticked, amountMinor])
  const applied = new Map(plan.allocations.map((a) => [a.obligationId, a.amountMinor]))

  const toggle = (id: string) => {
    setTicked((current) => {
      const next = new Set(current ?? [])
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const save = async (confirmDuplicate: boolean) => {
    if (amountMinor <= 0) {
      setError('Enter the amount received')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await act(() =>
        api<CreatePaymentResultDto>('/payments', {
          method: 'POST',
          headers: { 'Idempotency-Key': key.current },
          body: {
            leaseId,
            amount: fromMinor(amountMinor),
            paymentDate,
            method,
            reference: reference.trim() || null,
            notes: notes.trim() || null,
            allocations: plan.allocations.map((a) => ({ obligationId: a.obligationId, amount: fromMinor(a.amountMinor) })),
            confirmDuplicate,
          },
        }),
      )
      setSaved(result.payment)
      setDuplicate(null)
    } catch (err) {
      if (err instanceof ApiError && err.code === 'POSSIBLE_DUPLICATE') {
        setDuplicate((err.details as { existing: PaymentDto }).existing)
      } else {
        setError(errorMessage(err))
      }
    } finally {
      setBusy(false)
    }
  }

  if (saved) {
    return (
      <Modal
        title="Payment recorded"
        onClose={onClose}
        footer={
          <Button variant="primary" onClick={onClose} data-autofocus>
            Done
          </Button>
        }
      >
        <p className="text-[32px] leading-none font-semibold">{money(saved.amount)}</p>
        <p className="mt-2 text-sm text-ink-2">
          Receipt {saved.receiptNo}, {saved.tenant.fullName}, {METHOD_LABELS[saved.method]}, {date(saved.paymentDate)}
        </p>
        {toMinor(saved.unallocatedAmount) > 0 && (
          <div className="mt-3">
            <Banner tone="info">{money(saved.unallocatedAmount)} is held as advance. Apply it to a later rent from the payment's page.</Banner>
          </div>
        )}
      </Modal>
    )
  }

  return (
    <Modal
      title="Record payment"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} onClick={() => void save(false)}>
            Save payment
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate font-semibold">{lease.data?.tenant.fullName ?? '…'}</p>
            <p className="truncate text-[13px] text-ink-2">{lease.data ? `${lease.data.unit.name}, ${lease.data.property.name}` : ''}</p>
          </div>
          {onChangeLease && (
            <Button size="sm" variant="ghost" onClick={onChangeLease}>
              Change
            </Button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label={`Amount received (${currencySymbol()})`}>
            {(id) => <Input id={id} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} className="num text-lg font-semibold" autoComplete="off" />}
          </Field>
          <Field label="Received on">{(id) => <Input id={id} type="date" max={today} value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />}</Field>
        </div>

        <fieldset>
          <legend className="mb-1 text-[13px] font-medium text-ink-2">Method</legend>
          <div className="grid grid-cols-4 overflow-hidden rounded border border-rule-strong">
            {PAYMENT_METHODS.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={method === m}
                onClick={() => setMethod(m)}
                className={cx('h-10 border-r border-rule-strong px-1 text-[13px] font-medium last:border-r-0', method === m ? 'bg-brand text-white' : 'bg-surface text-ink-2 hover:bg-sunken')}
              >
                {m === 'BANK_TRANSFER' ? 'Bank' : METHOD_LABELS[m]}
              </button>
            ))}
          </div>
        </fieldset>

        <div>
          <p className="mb-1 text-[13px] font-medium text-ink-2">Apply to</p>
          {open.isPending ? (
            <LoadingRows rows={3} />
          ) : dues.length === 0 ? (
            <Banner tone="info">Nothing is outstanding on this lease. The whole amount will be held as advance.</Banner>
          ) : (
            <ul className="max-h-52 overflow-y-auto rounded border border-rule">
              {dues.map((o) => (
                <li key={o.id} className="border-b border-rule last:border-b-0">
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-sunken">
                    <input type="checkbox" checked={ticked?.has(o.id) ?? false} onChange={() => toggle(o.id)} className="h-4 w-4 accent-brand" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm">Due {date(o.dueDate)}</span>
                      <span className="mt-0.5 block">
                        <StatusPill status={o.status} overdue={o.isOverdue} />
                      </span>
                    </span>
                    <span className="text-right">
                      <span className="num block text-sm">{money(o.outstandingAmount)}</span>
                      <span className="num block text-[12.5px] text-ink-3">{applied.has(o.id) ? `applies ${money(fromMinor(applied.get(o.id)!))}` : 'not applied'}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {plan.unallocatedMinor > 0 && amountMinor > 0 && (
            <p className="mt-1.5 text-[13px] text-ink-2">
              <span className="num font-medium text-ink">{money(fromMinor(plan.unallocatedMinor))}</span> will be held as advance.
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Reference" optional>
            {(id) => <Input id={id} value={reference} onChange={(e) => setReference(e.target.value)} placeholder="UPI or cheque number" maxLength={120} />}
          </Field>
          <Field label="Notes" optional>
            {(id) => <Input id={id} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />}
          </Field>
        </div>

        {duplicate && (
          <Banner tone="warn">
            <p className="font-medium">This looks like a payment already recorded</p>
            <p className="mt-0.5">
              {duplicate.receiptNo}: {money(duplicate.amount)} by {METHOD_LABELS[duplicate.method]} on {date(duplicate.paymentDate)}.
            </p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" busy={busy} onClick={() => void save(true)}>
                Record it anyway
              </Button>
              <Button size="sm" variant="ghost" onClick={onClose}>
                Do not record
              </Button>
            </div>
          </Banner>
        )}
        {error && <Banner tone="critical">{error}</Banner>}
      </div>
    </Modal>
  )
}
