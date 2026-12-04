import { EXPENSE_SCOPES, PAYMENT_METHODS, createExpenseSchema, type ExpenseCategoryDto, type ExpenseDto, type ExpenseScope, type PaymentMethod, type PropertyDto, type UnitDto } from '@rental/shared'
import { Download, Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Attachments } from '../components/Attachments'
import { Async, Banner, Button, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, Money, PageHeader, Pagination, Panel, Pill, SearchInput, Select, Textarea, Toolbar, useDebounced, useToast } from '../components/ui'
import { api, download, errorMessage } from '../lib/api'
import { useAuth } from '../lib/auth'
import { METHOD_LABELS, date, todayLocal, currencySymbol } from '../lib/format'
import { useAct, useForm, useGet, useList } from '../lib/hooks'

const SCOPE_LABELS: Record<ExpenseScope, string> = { PROPERTY: 'A property', UNIT: 'A unit', GENERAL: 'The business in general' }

export function ExpensesPage() {
  const { can, session } = useAuth()
  const toast = useToast()
  const [search, setSearch] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [propertyId, setPropertyId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [page, setPage] = useState(1)
  const [editing, setEditing] = useState<ExpenseDto | 'new' | null>(null)
  const [managingCategories, setManagingCategories] = useState(false)
  const term = useDebounced(search)
  const reset = () => setPage(1)

  const categories = useGet<ExpenseCategoryDto[]>('/expense-categories')
  const properties = useList<PropertyDto>('/properties', { pageSize: 100 })
  const expenses = useList<ExpenseDto>('/expenses', { search: term, categoryId, propertyId, from, to, page, pageSize: 25 })

  const exportAs = (format: 'pdf' | 'xlsx') => {
    const range = from && to ? { preset: 'custom', from, to } : { preset: 'this_year' }
    return download('/reports/export', { type: 'expenses', format, ...range, ...(propertyId ? { propertyId } : {}) }).catch((err) => toast(errorMessage(err), 'critical'))
  }

  return (
    <>
      <PageHeader
        title="Expenses"
        actions={
          <>
            {can('reports.view') && (
              <Button icon={<Download size={15} aria-hidden />} onClick={() => void exportAs('xlsx')}>
                Excel
              </Button>
            )}
            {can('expenses.manage') && <Button onClick={() => setManagingCategories(true)}>Categories</Button>}
            {can('expenses.record') && (
              <Button variant="primary" icon={<Plus size={16} aria-hidden />} onClick={() => setEditing('new')}>
                Add expense
              </Button>
            )}
          </>
        }
      />
      <Toolbar>
        <SearchInput value={search} onChange={(v) => (setSearch(v), reset())} placeholder="Search title, vendor or notes" />
        <Select value={categoryId} onChange={(e) => (setCategoryId(e.target.value), reset())} className="w-44" aria-label="Category">
          <option value="">All categories</option>
          {categories.data?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select value={propertyId} onChange={(e) => (setPropertyId(e.target.value), reset())} className="w-48" aria-label="Property">
          <option value="">All properties</option>
          {properties.data?.data.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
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
        <Async query={expenses}>
          {(result) => (
            <>
              <DataTable
                rows={result.data}
                rowKey={(e) => e.id}
                onRowClick={setEditing}
                empty={<EmptyState title="No expenses match" body="Record repairs, bills, tax and other costs here to see your net rental cash flow." />}
                columns={[
                  { key: 'date', header: 'Paid on', cell: (e) => <span className="num whitespace-nowrap">{date(e.expenseDate)}</span> },
                  {
                    key: 'title',
                    header: 'Expense',
                    cell: (e) => (
                      <>
                        <span className="font-medium">{e.title}</span>
                        <span className="block text-[13px] text-ink-2">{e.unit ? `${e.unit.name}, ${e.property?.name}` : (e.property?.name ?? 'General business')}</span>
                      </>
                    ),
                  },
                  { key: 'category', header: 'Category', wide: true, cell: (e) => e.category.name },
                  { key: 'vendor', header: 'Vendor', wide: true, cell: (e) => e.vendor ?? <span className="text-ink-3">—</span> },
                  {
                    key: 'amount',
                    header: 'Amount',
                    align: 'right',
                    cell: (e) => (
                      <span className={e.status === 'VOIDED' ? 'text-ink-3 line-through' : ''}>
                        <Money value={e.amount} strong />
                      </span>
                    ),
                  },
                  { key: 'status', header: 'Status', wide: true, cell: (e) => <Pill tone={e.status === 'POSTED' ? 'good' : 'neutral'}>{e.status === 'POSTED' ? 'Posted' : 'Voided'}</Pill> },
                ]}
              />
              <Pagination meta={result.meta} onPage={setPage} />
            </>
          )}
        </Async>
      </Panel>
      {editing && (
        <ExpenseDialog
          expense={editing === 'new' ? undefined : editing}
          categories={categories.data ?? []}
          properties={properties.data?.data ?? []}
          allowGeneral={session?.propertyScope === 'ALL'}
          onClose={() => setEditing(null)}
        />
      )}
      {managingCategories && <CategoriesDialog categories={categories.data ?? []} onClose={() => setManagingCategories(false)} />}
    </>
  )
}

function ExpenseDialog({ expense, categories, properties, allowGeneral, onClose }: { expense: ExpenseDto | undefined; categories: ExpenseCategoryDto[]; properties: PropertyDto[]; allowGeneral: boolean; onClose: () => void }) {
  const { can } = useAuth()
  const act = useAct()
  const [voiding, setVoiding] = useState(false)
  const readOnly = expense ? !can('expenses.manage') || expense.status === 'VOIDED' : false
  const form = useForm({
    title: expense?.title ?? '',
    amount: expense?.amount.replace(/\.00$/, '') ?? '',
    categoryId: expense?.category.id ?? '',
    scope: (expense?.scope ?? 'PROPERTY') as ExpenseScope,
    propertyId: expense?.property?.id ?? '',
    unitId: expense?.unit?.id ?? '',
    expenseDate: expense?.expenseDate ?? todayLocal(),
    method: (expense?.method ?? 'CASH') as PaymentMethod,
    vendor: expense?.vendor ?? '',
    description: expense?.description ?? '',
  })
  const v = form.values
  const units = useList<UnitDto>('/units', { propertyId: v.propertyId, pageSize: 100 }, v.scope === 'UNIT' && v.propertyId !== '')

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(createExpenseSchema, {
      ...v,
      propertyId: v.scope === 'GENERAL' ? null : v.propertyId || null,
      unitId: v.scope === 'UNIT' ? v.unitId || null : null,
    })
    if (!input) return
    void form.run(async () => {
      await act(() => api(expense ? `/expenses/${expense.id}` : '/expenses', { method: expense ? 'PATCH' : 'POST', body: input }), expense ? 'Expense updated' : 'Expense added')
      onClose()
    })
  }

  if (voiding && expense) {
    return (
      <ConfirmDialog
        title="Void this expense?"
        body="It will stop counting towards expenses and cash flow. The entry is kept and marked void."
        confirmLabel="Void expense"
        danger
        askReason
        onClose={() => setVoiding(false)}
        onConfirm={async (reason) => {
          await act(() => api(`/expenses/${expense.id}/void`, { method: 'POST', body: { reason } }), 'Expense voided')
          onClose()
        }}
      />
    )
  }

  return (
    <Modal
      title={expense ? 'Expense' : 'Add expense'}
      onClose={onClose}
      wide={!!expense}
      footer={
        !readOnly && (
          <>
            {expense && (
              <Button variant="danger" className="mr-auto" onClick={() => setVoiding(true)}>
                Void
              </Button>
            )}
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" type="submit" form="expense-form" busy={form.busy}>
              {expense ? 'Save changes' : 'Add expense'}
            </Button>
          </>
        )
      }
    >
      <div className={expense ? 'grid gap-6 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : ''}>
        <form id="expense-form" onSubmit={submit} noValidate>
          <fieldset disabled={readOnly} className="space-y-3">
            {expense?.status === 'VOIDED' && <Banner tone="warn">Voided: {expense.voidReason}</Banner>}
            <Field label="What was it for" error={form.errors.title}>
              {(id) => <Input id={id} {...form.bind('title')} placeholder="Geyser repair" />}
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={`Amount (${currencySymbol()})`} error={form.errors.amount}>
                {(id) => <Input id={id} inputMode="decimal" {...form.bind('amount')} className="num" />}
              </Field>
              <Field label="Paid on" error={form.errors.expenseDate}>
                {(id) => <Input id={id} type="date" max={todayLocal()} {...form.bind('expenseDate')} />}
              </Field>
              <Field label="Category" error={form.errors.categoryId}>
                {(id) => (
                  <Select id={id} {...form.bind('categoryId')}>
                    <option value="">Choose a category</option>
                    {categories
                      .filter((c) => c.isActive || c.id === expense?.category.id)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </Select>
                )}
              </Field>
              <Field label="Paid by" error={form.errors.method}>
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
            </div>
            <Field label="This expense is for" error={form.errors.scope}>
              {(id) => (
                <Select id={id} {...form.bind('scope')}>
                  {EXPENSE_SCOPES.filter((s) => s !== 'GENERAL' || allowGeneral).map((s) => (
                    <option key={s} value={s}>
                      {SCOPE_LABELS[s]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {v.scope !== 'GENERAL' && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Property" error={form.errors.propertyId}>
                  {(id) => (
                    <Select id={id} {...form.bind('propertyId')} onChange={(e) => (form.set('propertyId', e.target.value), form.set('unitId', ''))}>
                      <option value="">Choose a property</option>
                      {properties.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                {v.scope === 'UNIT' && (
                  <Field label="Unit" error={form.errors.unitId}>
                    {(id) => (
                      <Select id={id} {...form.bind('unitId')} disabled={!v.propertyId}>
                        <option value="">Choose a unit</option>
                        {units.data?.data.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name} ({u.unitNumber})
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                )}
              </div>
            )}
            <Field label="Vendor" optional>
              {(id) => <Input id={id} {...form.bind('vendor')} />}
            </Field>
            <Field label="Notes" optional>
              {(id) => <Textarea id={id} {...form.bind('description')} />}
            </Field>
            {form.formError && <Banner tone="critical">{form.formError}</Banner>}
          </fieldset>
        </form>
        {expense && (
          <div>
            <h3 className="mb-1.5 text-sm font-semibold">Bill or receipt</h3>
            <Attachments bare entityType="expense" entityId={expense.id} canWrite={can('expenses.record') && expense.status === 'POSTED'} defaultKind="RECEIPT" />
          </div>
        )}
      </div>
    </Modal>
  )
}

function CategoriesDialog({ categories, onClose }: { categories: ExpenseCategoryDto[]; onClose: () => void }) {
  const act = useAct()
  const toast = useToast()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const add = async (event: FormEvent) => {
    event.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    try {
      await act(() => api('/expense-categories', { method: 'POST', body: { name: name.trim() } }), 'Category added')
      setName('')
    } catch (err) {
      toast(errorMessage(err), 'critical')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="Expense categories" onClose={onClose}>
      <ul className="mb-4 divide-y divide-rule rounded border border-rule">
        {categories.map((c) => (
          <li key={c.id} className="flex items-center justify-between gap-3 px-3 py-2">
            <span className={c.isActive ? '' : 'text-ink-3 line-through'}>{c.name}</span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void act(() => api(`/expense-categories/${c.id}`, { method: 'PATCH', body: { isActive: !c.isActive } }), c.isActive ? 'Category retired' : 'Category restored').catch((err) => toast(errorMessage(err), 'critical'))}
            >
              {c.isActive ? 'Retire' : 'Restore'}
            </Button>
          </li>
        ))}
      </ul>
      <form onSubmit={(e) => void add(e)} className="flex items-end gap-2">
        <div className="flex-1">
          <Field label="New category">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />}</Field>
        </div>
        <Button type="submit" busy={busy}>
          Add
        </Button>
      </form>
      <p className="mt-3 text-[13px] text-ink-3">A retired category keeps its past expenses but cannot be chosen for new ones.</p>
    </Modal>
  )
}
