import { PERMISSIONS, ROLE_PERMISSIONS, createUserSchema, isGrantable, resetPasswordSchema, type CreateUserInput, type Permission, type PropertyDto, type Role, type UserDetailDto, type UserDto } from '@rental/shared'
import { Plus } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Async, Banner, Button, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, PageHeader, Pagination, Panel, Pill, Select } from '../components/ui'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { ROLE_LABELS, dateTime } from '../lib/format'
import { useAct, useForm, useGet, useList } from '../lib/hooks'

/** Permission names as a person would say them. */
const PERMISSION_LABELS: Record<Permission, string> = {
  'users.manage': 'Manage staff',
  'settings.manage': 'Change system settings',
  'audit.view': 'See the audit log',
  'properties.view': 'See properties and units',
  'properties.manage': 'Add and edit properties and units',
  'tenants.view': 'See tenants',
  'tenants.create': 'Add tenants',
  'tenants.manage': 'Edit tenants',
  'leases.view': 'See leases',
  'leases.manage': 'Create and end leases',
  'rent.manage': 'Change rent and billing schedule',
  'obligations.view': 'See rent due',
  'obligations.override': 'Waive or cancel rent, add ledger adjustments',
  'payments.view': 'See payments',
  'payments.record': 'Record payments',
  'payments.reverse': 'Reverse and correct payments',
  'expenses.view': 'See expenses',
  'expenses.record': 'Record expenses',
  'expenses.manage': 'Edit and void expenses',
  'deposits.view': 'See security deposits',
  'deposits.manage': 'Record deposit entries',
  'ledger.view': 'See tenant ledgers',
  'reports.view': 'See the financial dashboard and reports',
  'analytics.view': 'See tenant payment behaviour',
}

export function UsersPage() {
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const users = useList<UserDto>('/users', { page })

  return (
    <>
      <PageHeader
        title="Staff"
        subtitle="Who can sign in, and what each person may do."
        actions={
          <Button variant="primary" icon={<Plus size={16} aria-hidden />} onClick={() => setAdding(true)}>
            Add staff member
          </Button>
        }
      />
      <Panel flush>
        <Async query={users}>
          {(result) => (
            <>
              <DataTable
                rows={result.data}
                rowKey={(u) => u.id}
                onRowClick={(u) => setOpenId(u.id)}
                empty={<EmptyState title="No users" />}
                columns={[
                  {
                    key: 'name',
                    header: 'Name',
                    cell: (u) => (
                      <>
                        <span className="font-medium">{u.name}</span>
                        <span className="block text-[13px] text-ink-2">{u.email}</span>
                      </>
                    ),
                  },
                  { key: 'role', header: 'Role', cell: (u) => ROLE_LABELS[u.role] },
                  { key: 'last', header: 'Last signed in', wide: true, cell: (u) => (u.lastLoginAt ? dateTime(u.lastLoginAt) : <span className="text-ink-3">Never</span>) },
                  { key: 'status', header: 'Status', cell: (u) => <Pill tone={u.isActive ? 'good' : 'neutral'}>{u.isActive ? 'Active' : 'Deactivated'}</Pill> },
                ]}
              />
              <Pagination meta={result.meta} onPage={setPage} />
            </>
          )}
        </Async>
      </Panel>
      {adding && <AddUserDialog onClose={() => setAdding(false)} />}
      {openId && <UserDialog id={openId} onClose={() => setOpenId(null)} />}
    </>
  )
}

function OwnerConfirmation({ person, onConfirm, onClose }: {
  person: Pick<UserDto, 'name' | 'email'>
  onConfirm: () => Promise<void>
  onClose: () => void
}) {
  return (
    <ConfirmDialog
      title="Grant Owner access?"
      body={
        <div className="space-y-3">
          <p className="break-words"><strong>{person.name}</strong> ({person.email}) will have full access to all properties, financial records, settings and backups.</p>
          <p>They can also grant Owner access to others. You will remain an Owner.</p>
          <p className="font-semibold">You cannot demote or deactivate an Owner from Staff.</p>
        </div>
      }
      confirmLabel="Grant Owner access"
      onConfirm={onConfirm}
      onClose={onClose}
    />
  )
}

function AddUserDialog({ onClose }: { onClose: () => void }) {
  const act = useAct()
  const [pendingOwner, setPendingOwner] = useState<CreateUserInput | null>(null)
  const form = useForm({ name: '', email: '', phone: '', role: 'STAFF' as Role, password: '' })
  const create = async (input: CreateUserInput) => {
    await act(() => api('/users', { method: 'POST', body: input }), input.role === 'OWNER' ? 'Owner added' : 'Staff member added')
    onClose()
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const { phone, ...rest } = form.values
    const input = form.validate(createUserSchema, phone ? form.values : rest)
    if (!input) return
    if (input.role === 'OWNER') setPendingOwner(input)
    else void form.run(() => create(input))
  }
  if (pendingOwner) {
    return <OwnerConfirmation person={pendingOwner} onConfirm={() => create(pendingOwner)} onClose={() => setPendingOwner(null)} />
  }
  return (
    <Modal
      title="Add staff member"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="user-form" busy={form.busy}>
            {form.values.role === 'OWNER' ? 'Review Owner access' : 'Add staff member'}
          </Button>
        </>
      }
    >
      <form id="user-form" onSubmit={submit} className="space-y-3" noValidate autoComplete="off">
        <Field label="Name" error={form.errors.name}>
          {(id) => <Input id={id} {...form.bind('name')} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Email" error={form.errors.email} hint="They sign in with this.">
            {(id) => <Input id={id} type="email" autoComplete="off" {...form.bind('email')} />}
          </Field>
          <Field label="Phone" optional error={form.errors.phone}>
            {(id) => <Input id={id} type="tel" {...form.bind('phone')} />}
          </Field>
        </div>
        <Field label="Role" error={form.errors.role}>
          {(id) => (
            <Select id={id} {...form.bind('role')}>
              <option value="STAFF">Staff: records payments and expenses on assigned properties</option>
              <option value="ADMIN">Admin: manages properties, tenants, leases and money</option>
              <option value="OWNER">Owner: full access, including team and settings</option>
            </Select>
          )}
        </Field>
        <Field label="First password" error={form.errors.password} hint="At least 10 characters. Give it to them privately; they can change it after signing in.">
          {(id) => <Input id={id} type="password" autoComplete="new-password" {...form.bind('password')} />}
        </Field>
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
      </form>
    </Modal>
  )
}

function UserDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { session } = useAuth()
  const act = useAct()
  const detail = useGet<UserDetailDto>(`/users/${id}`)
  const properties = useList<PropertyDto>('/properties', { pageSize: 100 })
  const [error, setError] = useState<string | null>(null)
  const [newPassword, setNewPassword] = useState('')
  const [pendingOwner, setPendingOwner] = useState<UserDto | null>(null)

  const attempt = async (change: () => Promise<unknown>, done: string) => {
    setError(null)
    try {
      await act(change, done)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong')
    }
  }

  if (pendingOwner) {
    return (
      <OwnerConfirmation
        person={pendingOwner}
        onClose={() => setPendingOwner(null)}
        onConfirm={async () => {
          await act(() => api(`/users/${id}`, { method: 'PATCH', body: { role: 'OWNER' } }), 'Owner access granted. Ask them to sign in again.')
        }}
      />
    )
  }

  return (
    <Modal title="Staff member" onClose={onClose} wide>
      <Async query={detail}>
        {(d) => {
          const u = d.user
          const isOwner = u.role === 'OWNER'
          const isSelf = u.id === session?.user.id
          const defaults = new Set<Permission>(ROLE_PERMISSIONS[u.role])
          const effective = new Set(d.permissions)

          /** Flips one permission, keeping only the overrides that differ from the role's defaults. */
          const toggle = (permission: Permission) => {
            const next = new Set(effective)
            if (next.has(permission)) next.delete(permission)
            else next.add(permission)
            const overrides = PERMISSIONS.filter((p) => isGrantable(p) && next.has(p) !== defaults.has(p)).map((p) => ({ permission: p, granted: next.has(p) }))
            void attempt(() => api(`/users/${id}/permissions`, { method: 'PUT', body: { overrides } }), 'Permissions updated')
          }
          const toggleProperty = (propertyId: string) => {
            const next = d.propertyIds.includes(propertyId) ? d.propertyIds.filter((p) => p !== propertyId) : [...d.propertyIds, propertyId]
            void attempt(() => api(`/users/${id}/property-access`, { method: 'PUT', body: { propertyIds: next } }), 'Assigned properties updated')
          }

          return (
            <div className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-lg font-semibold">{u.name}</p>
                  <p className="text-sm text-ink-2">
                    {u.email}, {ROLE_LABELS[u.role]} <Pill tone={u.isActive ? 'good' : 'neutral'}>{u.isActive ? 'Active' : 'Deactivated'}</Pill>
                  </p>
                </div>
                {!isOwner && (
                  <div className="flex flex-wrap gap-2">
                    <Select
                      value={u.role}
                      onChange={(e) => {
                        const role = e.target.value
                        if (role === 'OWNER') setPendingOwner(u)
                        else void attempt(() => api(`/users/${id}`, { method: 'PATCH', body: { role } }), 'Role changed')
                      }}
                      className="h-8 w-28 text-[13px]"
                      aria-label="Role"
                    >
                      <option value="STAFF">Staff</option>
                      <option value="ADMIN">Admin</option>
                      <option value="OWNER" disabled={!u.isActive}>Owner</option>
                    </Select>
                    {!isSelf && (
                      <Button size="sm" variant={u.isActive ? 'danger' : 'secondary'} onClick={() => void attempt(() => api(`/users/${id}`, { method: 'PATCH', body: { isActive: !u.isActive } }), u.isActive ? 'Deactivated' : 'Reactivated')}>
                        {u.isActive ? 'Deactivate' : 'Reactivate'}
                      </Button>
                    )}
                  </div>
                )}
              </div>
              {error && <Banner tone="critical">{error}</Banner>}
              {isOwner ? (
                <Banner tone="info">Owners have full access to all properties and can grant Owner access to others. Each Owner changes their own password in Settings.</Banner>
              ) : (
                <>
                  {!u.isActive && <Banner tone="info">Reactivate this account before granting Owner access.</Banner>}
                  <section>
                    <h3 className="mb-1 text-sm font-semibold">What they can do</h3>
                    <p className="mb-2 text-[13px] text-ink-3">Ticked by default for their role unless marked. Changes apply on their next action.</p>
                    <ul className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
                      {PERMISSIONS.filter(isGrantable).map((permission) => {
                        const on = effective.has(permission)
                        const changed = on !== defaults.has(permission)
                        return (
                          <li key={permission}>
                            <label className="flex cursor-pointer items-start gap-2 text-sm">
                              <input type="checkbox" checked={on} onChange={() => toggle(permission)} className="mt-0.5 h-4 w-4 accent-brand" />
                              <span>
                                {PERMISSION_LABELS[permission]}
                                {changed && <span className="ml-1.5 text-[12.5px] text-info-ink">{on ? 'granted by you' : 'removed by you'}</span>}
                              </span>
                            </label>
                          </li>
                        )
                      })}
                    </ul>
                  </section>

                  {u.role === 'STAFF' && (
                    <section>
                      <h3 className="mb-1 text-sm font-semibold">Assigned properties</h3>
                      <p className="mb-2 text-[13px] text-ink-3">Staff see and work on these properties only. With none ticked they see nothing.</p>
                      {properties.data?.data.length === 0 ? (
                        <p className="text-sm text-ink-2">There are no properties yet.</p>
                      ) : (
                        <ul className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
                          {properties.data?.data.map((property) => (
                            <li key={property.id}>
                              <label className="flex cursor-pointer items-center gap-2 text-sm">
                                <input type="checkbox" checked={d.propertyIds.includes(property.id)} onChange={() => toggleProperty(property.id)} className="h-4 w-4 accent-brand" />
                                {property.name}
                              </label>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  )}

                  <section>
                    <h3 className="mb-1 text-sm font-semibold">Set a new password</h3>
                    <form
                      className="flex flex-wrap items-end gap-2"
                      autoComplete="off"
                      onSubmit={(e) => {
                        e.preventDefault()
                        const parsed = resetPasswordSchema.safeParse({ newPassword })
                        if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Invalid password')
                        void attempt(() => api(`/users/${id}/reset-password`, { method: 'POST', body: parsed.data }), 'Password reset. They have been signed out').then(() => setNewPassword(''))
                      }}
                    >
                      <div className="w-64">
                        <Field label="New password" hint="At least 10 characters. They will be signed out everywhere.">
                          {(fieldId) => <Input id={fieldId} type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />}
                        </Field>
                      </div>
                      <Button type="submit" className="mb-[26px]" disabled={!newPassword}>
                        Reset password
                      </Button>
                    </form>
                  </section>
                </>
              )}
            </div>
          )
        }}
      </Async>
    </Modal>
  )
}
