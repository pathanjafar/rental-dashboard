import { CURRENCIES, changePasswordSchema, currencyInfo, formatCurrency, updateSettingsSchema, type Settings } from '@rental/shared'
import { useMemo, type FormEvent } from 'react'
import { Async, Banner, Button, Details, Field, Input, PageHeader, Select, Panel, useToast } from '../components/ui'
import { BackupsPanel } from '../components/BackupsPanel'
import { GoogleSheetsPanel } from '../components/GoogleSheetsPanel'
import { HomeScreenButton } from '../components/HomeScreenButton'
import { api } from '../lib/api'
import { useAuth } from '../lib/auth'
import { ROLE_LABELS } from '../lib/format'
import { useAct, useForm, useGet } from '../lib/hooks'
import { timeZoneGroups, timeZoneLabel } from '../lib/timezones'

export function SettingsPage() {
  const { session, can } = useAuth()
  const settings = useGet<Settings>('/settings')
  return (
    <>
      <PageHeader title="Settings" />
      <div className="max-w-3xl space-y-4">
        <Panel title="Your account">
          <Details
            items={[
              ['Name', session?.user.name],
              ['Email', session?.user.email],
              ['Role', session ? ROLE_LABELS[session.user.role] : null],
            ]}
          />
          <HomeScreenButton />
        </Panel>
        <PasswordPanel />
        <Async query={settings}>{(s) => (can('settings.manage') ? <SystemPanel settings={s} /> : <ReadOnlySystem settings={s} />)}</Async>
        {can('settings.manage') && <GoogleSheetsPanel />}
        {can('settings.manage') && <BackupsPanel />}
      </div>
    </>
  )
}

function PasswordPanel() {
  const { logout } = useAuth()
  const toast = useToast()
  const form = useForm({ currentPassword: '', newPassword: '' })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(changePasswordSchema)
    if (!input) return
    void form.run(async () => {
      await api<void>('/auth/change-password', { method: 'POST', body: input })
      toast('Password changed. Sign in again with the new one')
      await logout()
    })
  }
  return (
    <Panel title="Change password">
      <form onSubmit={submit} className="space-y-3" noValidate>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Current password" error={form.errors.currentPassword}>
            {(id) => <Input id={id} type="password" autoComplete="current-password" {...form.bind('currentPassword')} />}
          </Field>
          <Field label="New password" error={form.errors.newPassword} hint="At least 10 characters.">
            {(id) => <Input id={id} type="password" autoComplete="new-password" {...form.bind('newPassword')} />}
          </Field>
        </div>
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
        <Button type="submit" busy={form.busy}>
          Change password
        </Button>
        <p className="text-[13px] text-ink-3">You will be signed out on every device.</p>
      </form>
    </Panel>
  )
}

function ReadOnlySystem({ settings }: { settings: Settings }) {
  return (
    <Panel title="System">
      <Details
        items={[
          ['Timezone', timeZoneLabel(settings.businessTimezone)],
          ['Currency', `${currencyInfo(settings.currency).name} (${settings.currency})`],
          ['Default grace period', `${settings.defaultGraceDays} days`],
        ]}
      />
    </Panel>
  )
}

function SystemPanel({ settings }: { settings: Settings }) {
  const act = useAct()
  const timeZones = useMemo(() => timeZoneGroups(settings.businessTimezone), [settings.businessTimezone])
  const form = useForm({
    businessTimezone: settings.businessTimezone,
    currency: settings.currency,
    defaultGraceDays: String(settings.defaultGraceDays),
    generationHorizonDays: String(settings.generationHorizonDays),
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(updateSettingsSchema, {
      businessTimezone: form.values.businessTimezone,
      currency: form.values.currency,
      defaultGraceDays: Number(form.values.defaultGraceDays),
      generationHorizonDays: Number(form.values.generationHorizonDays),
    })
    if (!input) return
    void form.run(async () => {
      await act(() => api('/settings', { method: 'PATCH', body: input }), 'Settings saved')
    })
  }
  return (
    <Panel title="System">
      <form onSubmit={submit} className="space-y-3" noValidate>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Timezone" error={form.errors.businessTimezone} hint="Decides when a day begins, and so when rent becomes due or overdue.">
            {(id) => (
              <Select id={id} {...form.bind('businessTimezone')}>
                {timeZones.map((group) => (
                  <optgroup key={group.region} label={group.region}>
                    {group.zones.map((zone) => (
                      <option key={zone.value} value={zone.value}>
                        {zone.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Currency" error={form.errors.currency} hint={`Example: ${formatCurrency(1_234_567_50, form.values.currency)}`}>
            {(id) => (
              <Select id={id} {...form.bind('currency')}>
                {CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} {c.name} ({c.symbol})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Default grace period (days)" error={form.errors.defaultGraceDays} hint="Pre-filled on new leases. Each lease keeps its own.">
            {(id) => <Input id={id} type="number" min={0} max={60} {...form.bind('defaultGraceDays')} />}
          </Field>
          <Field label="Raise rent this many days ahead" error={form.errors.generationHorizonDays} hint="How far into the future upcoming rent is listed.">
            {(id) => <Input id={id} type="number" min={7} max={400} {...form.bind('generationHorizonDays')} />}
          </Field>
        </div>
        {form.values.currency !== settings.currency && (
          <Banner tone="warn">
            Amounts are not converted. Every figure already recorded will be shown in {currencyInfo(form.values.currency).name} exactly as entered, for everyone, on the web, the phone app and in exports.
          </Banner>
        )}
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
        <Button type="submit" variant="primary" busy={form.busy}>
          Save settings
        </Button>
      </form>
    </Panel>
  )
}
