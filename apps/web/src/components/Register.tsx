import { addMonths, endOfMonth, startOfMonth, type ObligationDto } from '@rental/shared'
import { Check } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../lib/auth'
import { date, dateShort, money, monthLabel, todayLocal } from '../lib/format'
import { useWholeList } from '../lib/hooks'
import { buildRegister, type RegisterCell, type RegisterRow } from '../lib/register'
import { PaymentDialog } from './PaymentDialog'
import { Banner, EmptyState, ErrorState, LoadingRows, Panel, cx } from './ui'

const MONTHS_SHOWN = 6
/** Above this many tenancies the register opens on those who owe, so the page stays short. */
const LONG = 20

interface Paying {
  leaseId: string
  obligationIds: string[]
}

/** Who has paid and who has not, month by month: the page this whole system is named after. */
export function Register({ propertyId }: { propertyId: string }) {
  const { can } = useAuth()
  const today = todayLocal()
  const first = startOfMonth(addMonths(startOfMonth(today), 1 - MONTHS_SHOWN))
  const scope: Record<string, string> = propertyId ? { propertyId } : {}
  const rents = useWholeList<ObligationDto>('/obligations', { from: first, to: endOfMonth(today), ...scope })
  const overdue = useWholeList<ObligationDto>('/obligations', { view: 'OVERDUE', ...scope })
  const [choice, setChoice] = useState<'all' | 'owing' | null>(null)
  const [paying, setPaying] = useState<Paying | null>(null)

  const rows = useMemo(() => (rents.data && overdue.data ? buildRegister(rents.data.rows, overdue.data.rows, today) : null), [rents.data, overdue.data, today])
  const months = Array.from({ length: MONTHS_SHOWN }, (_, i) => addMonths(first, i).slice(0, 7))
  const owing = rows?.filter((row) => row.owes) ?? []
  const show = choice ?? (rows && rows.length > LONG && owing.length > 0 ? 'owing' : 'all')
  const shown = show === 'owing' ? owing : (rows ?? [])
  const pay = can('payments.record') ? setPaying : null
  const failed = rents.isError ? rents : overdue.isError ? overdue : null

  return (
    <Panel
      title="Rent register"
      flush
      className="mb-4"
      actions={
        rows &&
        rows.length > 0 && (
          <div className="flex gap-4 text-[15px]" role="group" aria-label="Tenants shown">
            {(
              [
                ['all', `Everyone (${rows.length})`],
                ['owing', `Overdue (${owing.length})`],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={show === id}
                onClick={() => setChoice(id)}
                className={cx('border-b-2 py-0.5 font-medium', show === id ? 'border-brand text-ink' : 'border-transparent text-ink-3 hover:text-ink')}
              >
                {label}
              </button>
            ))}
          </div>
        )
      }
    >
      {failed ? (
        <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />
      ) : !rows ? (
        <LoadingRows rows={6} />
      ) : (
        <>
          {!(rents.data?.complete && overdue.data?.complete) && (
            <div className="px-4 pb-3">
              <Banner tone="warn">There is more rent here than one register can hold, so some entries are missing. Choose one property above to see it in full.</Banner>
            </div>
          )}
          {shown.length === 0 ? (
            show === 'owing' ? (
              <EmptyState title="Nothing is overdue" body="Every rent that has fallen due is paid or still within its grace period." />
            ) : (
              <EmptyState title="The register is empty" body="Create a lease to place a tenant in a unit. Their rent appears here from the month it first falls due." />
            )
          ) : (
            <div className="register">
              <table>
                <thead>
                  <tr>
                    <th scope="col" className="who">
                      Tenant
                    </th>
                    {months.map((month, i) => (
                      <th key={month} scope="col" className={cx('month', age(i))}>
                        {monthLabel(month)}
                      </th>
                    ))}
                    <th scope="col" className="owes">
                      Overdue
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => (
                    <Row key={row.leaseId} row={row} months={months} pay={pay} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {paying && <PaymentDialog leaseId={paying.leaseId} obligationIds={paying.obligationIds} onClose={() => setPaying(null)} />}
    </Panel>
  )
}

/** Which months give way first when the page is narrow. The current one never does. */
const age = (index: number): string | undefined => (index === MONTHS_SHOWN - 1 ? 'now' : index < 2 ? 'old-2 old-1 old-0' : index < 3 ? 'old-1 old-0' : index < 4 ? 'old-0' : undefined)

function Row({ row, months, pay }: { row: RegisterRow; months: string[]; pay: ((paying: Paying) => void) | null }) {
  const { owes, tenant } = row
  const payAll = pay && owes ? () => pay({ leaseId: row.leaseId, obligationIds: owes.obligationIds }) : null
  return (
    <tr>
      <th scope="row" className="who">
        <Link to={`/tenants/${tenant.id}`} className="block leading-snug font-semibold hover:text-brand hover:underline">
          {tenant.fullName}
        </Link>
        <span className="block text-sm leading-snug text-ink-2">
          {row.unit.name}, {row.property.name}
        </span>
        {owes && (
          <span className="owes-inline num mt-1 text-sm font-semibold text-critical-ink">
            {payAll ? (
              <button type="button" onClick={payAll} className="text-left underline underline-offset-2">
                {money(owes.outstanding)} overdue
              </button>
            ) : (
              `${money(owes.outstanding)} overdue`
            )}
          </span>
        )}
      </th>
      {months.map((month, i) => (
        <td key={month} className={age(i)}>
          <Square cell={row.cells[month]} who={tenant.fullName} month={monthLabel(month)} pay={pay ? (obligationIds) => pay({ leaseId: row.leaseId, obligationIds }) : null} />
        </td>
      ))}
      <td className="owes">
        {owes ? (
          <>
            <span className="num block text-[17px] leading-tight font-bold text-critical-ink">{money(owes.outstanding)}</span>
            {payAll && (
              <button type="button" onClick={payAll} aria-label={`Record payment from ${tenant.fullName}`} className="text-sm font-medium whitespace-nowrap text-brand underline underline-offset-2 hover:text-brand-strong">
                Record payment
              </button>
            )}
          </>
        ) : (
          <span className="text-sm text-ink-3">Nothing</span>
        )}
      </td>
    </tr>
  )
}

function Square({ cell, who, month, pay }: { cell: RegisterCell | undefined; who: string; month: string; pay: ((obligationIds: string[]) => void) | null }) {
  if (!cell) return null

  if (cell.kind === 'overdue' || cell.kind === 'due') {
    const late = cell.kind === 'overdue'
    const note = late ? (cell.partPaid ? 'left to pay' : 'unpaid') : `due ${dateShort(cell.dueDate)}`
    const look = cx('num block w-full max-w-28 rounded-sm px-2 py-1 text-left leading-tight', late ? 'bg-critical-wash text-critical-ink' : 'bg-warn-wash text-warn-ink')
    const body = (
      <>
        <span className="block font-bold whitespace-nowrap">{money(cell.amount)}</span>
        <span className="block text-[13px] whitespace-nowrap">{note}</span>
      </>
    )
    return pay ? (
      <button
        type="button"
        onClick={() => pay(cell.obligationIds)}
        aria-label={`${month}: ${money(cell.amount)} ${note}. Record payment from ${who}`}
        className={cx(look, late ? 'hover:bg-critical-ink hover:text-white' : 'hover:bg-warn-ink hover:text-white')}
      >
        {body}
      </button>
    ) : (
      <span className={look}>{body}</span>
    )
  }

  if (cell.kind === 'paid') {
    return (
      <span className="num block px-2 leading-tight whitespace-nowrap" title={cell.on ? `Paid ${date(cell.on)}` : 'Paid'}>
        <span className="flex items-center gap-1 text-ink">
          <Check size={15} strokeWidth={2.5} className="shrink-0 text-received" aria-label="Paid" />
          {cell.on ? dateShort(cell.on) : 'Paid'}
        </span>
        {(cell.late || cell.count > 1) && <span className="block text-[13px] text-ink-3">{[cell.count > 1 ? `${cell.count} rents` : '', cell.late ? 'late' : ''].filter(Boolean).join(', ')}</span>}
      </span>
    )
  }

  if (cell.kind === 'waived') return <span className="block px-2 text-sm text-ink-3">Waived</span>

  return (
    <span className="num block px-2 leading-tight whitespace-nowrap text-ink-3">
      Due {dateShort(cell.dueDate)}
      {cell.count > 1 && (
        <span className="block text-[13px]">
          {cell.paid} of {cell.count} paid
        </span>
      )}
    </span>
  )
}
