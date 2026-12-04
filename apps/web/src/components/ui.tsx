import { OBLIGATION_STATUS_LABELS, type ObligationStatus, type PageMeta } from '@rental/shared'
import type { UseQueryResult } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, Inbox, Loader2, Search, X } from 'lucide-react'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import { Link } from 'react-router'
import { errorMessage } from '../lib/api'
import { STATUS_TONE, money, type Tone } from '../lib/format'

export const cx = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(' ')

// ───────────────────────── Buttons ─────────────────────────

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

const BUTTON: Record<ButtonVariant, string> = {
  primary: 'bg-brand text-white hover:bg-brand-strong border-brand',
  secondary: 'bg-surface text-ink hover:bg-sunken border-rule-strong',
  ghost: 'bg-transparent text-ink-2 hover:bg-brand-wash hover:text-ink border-transparent',
  danger: 'bg-surface text-critical-ink hover:bg-critical-wash border-critical/50',
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: 'sm' | 'md'
  busy?: boolean
  icon?: ReactNode
}

export function Button({ variant = 'secondary', size = 'md', busy, icon, children, className, disabled, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded border font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-55',
        size === 'sm' ? 'h-8 px-2.5 text-[13px]' : 'h-10 px-3.5 text-sm',
        BUTTON[variant],
        className,
      )}
      {...rest}
    >
      {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  )
}

export function LinkButton({ to, variant = 'secondary', size = 'md', icon, children }: { to: string; variant?: ButtonVariant; size?: 'sm' | 'md'; icon?: ReactNode; children: ReactNode }) {
  return (
    <Link
      to={to}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded border font-medium whitespace-nowrap transition-colors',
        size === 'sm' ? 'h-8 px-2.5 text-[13px]' : 'h-10 px-3.5 text-sm',
        BUTTON[variant],
      )}
    >
      {icon}
      {children}
    </Link>
  )
}

// ───────────────────────── Form controls ─────────────────────────

const CONTROL =
  'block w-full rounded border border-rule-strong bg-surface px-3 text-[15px] text-ink placeholder:text-ink-3 focus:border-brand focus:outline-2 focus:outline-offset-0 focus:outline-brand/30 disabled:bg-sunken disabled:text-ink-3'

export function Field({ label, error, hint, optional, children }: { label: string; error?: string | undefined; hint?: string; optional?: boolean; children: (id: string) => ReactNode }) {
  const id = useId()
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-[13px] font-medium text-ink-2">
        {label}
        {optional && <span className="font-normal text-ink-3"> (optional)</span>}
      </label>
      {children(id)}
      {error ? (
        <p className="mt-1 text-[13px] text-critical-ink" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="mt-1 text-[13px] text-ink-3">{hint}</p>
      ) : null}
    </div>
  )
}

export function Input({ className, invalid, ...rest }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  return <input className={cx(CONTROL, 'h-10', invalid && 'border-critical', className)} aria-invalid={invalid || undefined} {...rest} />
}

export function Select({ className, children, invalid, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }) {
  return (
    <select className={cx(CONTROL, 'h-10 pr-8', invalid && 'border-critical', className)} aria-invalid={invalid || undefined} {...rest}>
      {children}
    </select>
  )
}

export function Textarea({ className, invalid, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }) {
  return <textarea className={cx(CONTROL, 'min-h-[76px] py-2', invalid && 'border-critical', className)} aria-invalid={invalid || undefined} {...rest} />
}

export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <div className="relative w-full sm:w-72">
      <Search size={16} className="pointer-events-none absolute top-3 left-3 text-ink-3" aria-hidden />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className={cx(CONTROL, 'h-10 pl-9')}
      />
    </div>
  )
}

/** A value typed quickly settles before it is used, so a search does not fire on every keystroke. */
export function useDebounced<T>(value: T, ms = 300): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}

// ───────────────────────── Layout pieces ─────────────────────────

export function PageHeader({ title, subtitle, actions, back }: { title: string; subtitle?: ReactNode; actions?: ReactNode; back?: { to: string; label: string } }) {
  return (
    <header className="mb-5">
      {back && (
        <Link to={back.to} className="mb-2 inline-flex items-center gap-1 text-[13px] text-ink-2 hover:text-brand">
          <ArrowLeft size={14} aria-hidden />
          {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[26px] leading-tight font-semibold tracking-tight text-ink">{title}</h1>
          {subtitle && <div className="mt-1 text-sm text-ink-2">{subtitle}</div>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  )
}

export function Panel({ title, actions, children, flush, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean; className?: string }) {
  return (
    <section className={cx('rounded-md border border-rule bg-surface', className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rule px-4 py-3">
          <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={flush ? '' : 'p-4'}>{children}</div>
    </section>
  )
}

export function Toolbar({ children }: { children: ReactNode }) {
  return <div className="mb-3 flex flex-wrap items-center gap-2">{children}</div>
}

/** Label / value pairs, set like the particulars at the head of a register page. */
export function Details({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-[13px] text-ink-3">{label}</dt>
          <dd className="mt-0.5 break-words text-ink">{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (id: T) => void }) {
  return (
    <div role="tablist" className="mb-4 flex gap-5 overflow-x-auto border-b border-rule">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          role="tab"
          type="button"
          aria-selected={tab.id === value}
          onClick={() => onChange(tab.id)}
          className={cx(
            '-mb-px border-b-2 px-0.5 pb-2.5 text-sm font-medium whitespace-nowrap',
            tab.id === value ? 'border-brand text-ink' : 'border-transparent text-ink-3 hover:text-ink',
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}

// ───────────────────────── Status ─────────────────────────

const TONE: Record<Tone, { wash: string; dot: string }> = {
  good: { wash: 'bg-good-wash text-good-ink', dot: 'bg-good' },
  warn: { wash: 'bg-warn-wash text-warn-ink', dot: 'bg-warn' },
  serious: { wash: 'bg-serious-wash text-serious-ink', dot: 'bg-serious' },
  critical: { wash: 'bg-critical-wash text-critical-ink', dot: 'bg-critical' },
  neutral: { wash: 'bg-plane text-ink-2', dot: 'bg-ink-3' },
  info: { wash: 'bg-info-wash text-info-ink', dot: 'bg-s1' },
}

/** State is always written out; the colour only reinforces it. */
export function Pill({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[12.5px] font-medium whitespace-nowrap', TONE[tone].wash)}>
      <span className={cx('h-1.5 w-1.5 rounded-full', TONE[tone].dot)} aria-hidden />
      {children}
    </span>
  )
}

export function StatusPill({ status, overdue }: { status: ObligationStatus; overdue?: boolean }) {
  // A part-paid obligation that has run past its grace period is as urgent as an unpaid one.
  const tone = status === 'PARTIALLY_PAID' && overdue ? 'critical' : STATUS_TONE[status]
  return <Pill tone={tone}>{status === 'PARTIALLY_PAID' && overdue ? 'Part paid, overdue' : OBLIGATION_STATUS_LABELS[status]}</Pill>
}

export function Money({ value, strong, muted }: { value: string | null | undefined; strong?: boolean; muted?: boolean }) {
  return <span className={cx('num whitespace-nowrap', strong && 'font-semibold', muted && 'text-ink-3')}>{money(value)}</span>
}

// ───────────────────────── Loading / empty / error ─────────────────────────

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center">
      <Inbox size={28} className="text-ink-3" aria-hidden />
      <p className="mt-3 font-medium text-ink">{title}</p>
      {body && <p className="mt-1 max-w-md text-sm text-ink-2">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center" role="alert">
      <AlertTriangle size={26} className="text-critical" aria-hidden />
      <p className="mt-3 font-medium text-ink">This could not be loaded</p>
      <p className="mt-1 max-w-md text-sm text-ink-2">{errorMessage(error)}</p>
      {onRetry && (
        <Button className="mt-4" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  )
}

export function LoadingRows({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-3 p-4" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton h-5" style={{ width: `${92 - ((i * 13) % 40)}%` }} />
      ))}
    </div>
  )
}

export function Banner({ tone = 'warn', children }: { tone?: 'warn' | 'critical' | 'info' | 'good'; children: ReactNode }) {
  return (
    <div className={cx('rounded border px-3 py-2.5 text-sm', TONE[tone].wash, 'border-current/20')} role={tone === 'critical' ? 'alert' : 'status'}>
      {children}
    </div>
  )
}

/** Renders the three states every server read has, so no screen forgets one. */
export function Async<T>({ query, children, rows }: { query: UseQueryResult<T>; children: (data: T) => ReactNode; rows?: number }) {
  if (query.isPending) return <LoadingRows {...(rows !== undefined ? { rows } : {})} />
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  return <>{children(query.data)}</>
}

// ───────────────────────── Table ─────────────────────────

export interface Column<T> {
  key: string
  header: string
  cell: (row: T) => ReactNode
  align?: 'right'
  /** Hidden below the md breakpoint to keep the table readable on a phone. */
  wide?: boolean
  footer?: ReactNode
}

export function DataTable<T>({ columns, rows, rowKey, onRowClick, empty }: { columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; onRowClick?: (row: T) => void; empty?: ReactNode }) {
  if (rows.length === 0) return <>{empty ?? <EmptyState title="Nothing here yet" />}</>
  const hasFooter = columns.some((c) => c.footer !== undefined)
  return (
    <div className="overflow-x-auto">
      <table className="ledger">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={cx(c.align === 'right' && 'right', c.wide && 'hidden md:table-cell')}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className={onRowClick ? 'clickable' : undefined}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              onKeyDown={onRowClick ? (e) => (e.key === 'Enter' ? onRowClick(row) : undefined) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
            >
              {columns.map((c) => (
                <td key={c.key} className={cx(c.align === 'right' && 'right', c.wide && 'hidden md:table-cell')}>
                  {c.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {hasFooter && (
          <tfoot>
            <tr>
              {columns.map((c) => (
                <td key={c.key} className={cx(c.align === 'right' && 'right', c.wide && 'hidden md:table-cell')}>
                  {c.footer}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}

export function Pagination({ meta, onPage }: { meta: PageMeta; onPage: (page: number) => void }) {
  if (meta.total === 0) return null
  const first = (meta.page - 1) * meta.pageSize + 1
  const last = Math.min(meta.total, meta.page * meta.pageSize)
  return (
    <div className="flex items-center justify-between gap-3 border-t border-rule px-4 py-2.5 text-[13px] text-ink-2">
      <span className="num">
        {first}–{last} of {meta.total}
      </span>
      <div className="flex gap-1.5">
        <Button size="sm" disabled={meta.page <= 1} onClick={() => onPage(meta.page - 1)} icon={<ChevronLeft size={15} aria-hidden />}>
          Previous
        </Button>
        <Button size="sm" disabled={meta.page >= meta.totalPages} onClick={() => onPage(meta.page + 1)}>
          Next
          <ChevronRight size={15} aria-hidden />
        </Button>
      </div>
    </div>
  )
}

// ───────────────────────── Dialogs ─────────────────────────

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const panel = useRef<HTMLDivElement>(null)
  const titleId = useId()

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    // Start in the first field, so a frequent task can be done from the keyboard.
    panel.current?.querySelector<HTMLElement>('input:not([type=hidden]),select,textarea,button[data-autofocus]')?.focus()
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
      previous?.focus()
    }
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/45 sm:items-center sm:p-4" onMouseDown={(e) => (e.target === e.currentTarget ? onClose() : undefined)}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cx('dialog-in flex max-h-[94dvh] w-full flex-col rounded-t-lg bg-surface sm:rounded-lg', wide ? 'sm:max-w-3xl' : 'sm:max-w-lg')}
      >
        <div className="flex items-center justify-between gap-3 border-b border-rule px-4 py-3">
          <h2 id={titleId} className="text-[17px] font-semibold">
            {title}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-ink-3 hover:bg-plane hover:text-ink">
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="overflow-y-auto p-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-rule px-4 py-3">{footer}</div>}
      </div>
    </div>
  )
}

/** A yes/no question. Financial corrections also ask why, and the reason is stored in the audit log. */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  danger,
  askReason,
  onConfirm,
  onClose,
}: {
  title: string
  body: ReactNode
  confirmLabel: string
  danger?: boolean
  askReason?: boolean
  onConfirm: (reason: string) => Promise<unknown>
  onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const reasonOk = !askReason || reason.trim().length >= 3

  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm(reason.trim())
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} busy={busy} disabled={!reasonOk} onClick={() => void confirm()} data-autofocus={askReason ? undefined : true}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="text-sm text-ink-2">{body}</div>
        {askReason && (
          <Field label="Reason" hint="Kept in the audit log with your name.">
            {(id) => <Input id={id} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this being done?" maxLength={500} />}
          </Field>
        )}
        {error && <Banner tone="critical">{error}</Banner>}
      </div>
    </Modal>
  )
}

// ───────────────────────── Toasts ─────────────────────────

interface Toast {
  id: number
  message: string
  tone: 'good' | 'critical'
}

const ToastContext = createContext<((message: string, tone?: Toast['tone']) => void) | null>(null)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const push = useCallback((message: string, tone: Toast['tone'] = 'good') => {
    const id = Date.now() + Math.random()
    setToasts((list) => [...list, { id, message, tone }])
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), tone === 'critical' ? 7000 : 3500)
  }, [])
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-20 z-[60] flex flex-col items-center gap-2 px-4 lg:bottom-6" aria-live="polite">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={cx('dialog-in pointer-events-auto max-w-md rounded px-4 py-2.5 text-sm font-medium text-white shadow-lg', toast.tone === 'good' ? 'bg-brand-strong' : 'bg-critical-ink')}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast() {
  const push = useContext(ToastContext)
  if (!push) throw new Error('useToast must be used inside ToastProvider')
  return push
}
