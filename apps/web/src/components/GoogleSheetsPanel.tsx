import { googleSheetsConfigSchema, type GoogleSheetsStatusDto } from '@rental/shared'
import { Copy, ExternalLink, RefreshCw } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { api, errorMessage } from '../lib/api'
import { dateTime } from '../lib/format'
import { useAct, useForm, useGet } from '../lib/hooks'
import { Async, Banner, Button, ConfirmDialog, Field, Input, Panel, Pill, useToast } from './ui'

/** Owner-only: connects a Google Sheet that mirrors the books, one way, every 15 minutes. */
export function GoogleSheetsPanel() {
  const status = useGet<GoogleSheetsStatusDto>('/integrations/google-sheets')
  return (
    <Panel title="Google Sheets">
      <Async query={status} rows={3}>
        {(s) => (s.available ? <Connected status={s} /> : <NotInstalled />)}
      </Async>
    </Panel>
  )
}

function NotInstalled() {
  return (
    <div className="space-y-2 text-sm text-ink-2">
      <p>Copy every property, tenant, lease, rent due, payment, expense and deposit into a Google Sheet, refreshed every 15 minutes.</p>
      <Banner tone="info">
        The server needs a Google service account key first. Follow the steps in <span className="font-medium">docs/GOOGLE_SHEETS.md</span>, restart the API, then return here.
      </Banner>
    </div>
  )
}

function Connected({ status }: { status: GoogleSheetsStatusDto }) {
  const act = useAct()
  const toast = useToast()
  const [syncing, setSyncing] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const form = useForm({ spreadsheet: status.spreadsheetUrl ?? '', enabled: status.enabled || !status.spreadsheetId })

  const save = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(googleSheetsConfigSchema)
    if (!input) return
    void form.run(async () => {
      await act(() => api('/integrations/google-sheets', { method: 'PUT', body: input }), 'Sheet connected')
    })
  }

  const syncNow = async () => {
    setSyncing(true)
    try {
      await act(() => api('/integrations/google-sheets/sync', { method: 'POST' }), 'Sheet updated')
    } catch (err) {
      toast(errorMessage(err), 'critical')
    } finally {
      setSyncing(false)
    }
  }

  const copyEmail = () => {
    if (!status.serviceAccountEmail) return
    void navigator.clipboard.writeText(status.serviceAccountEmail).then(() => toast('Email copied'))
  }

  return (
    <div className="space-y-4">
      <ol className="list-decimal space-y-1.5 pl-5 text-sm text-ink-2">
        <li>Create a new Google Sheet (or open an empty one).</li>
        <li>
          Click <span className="font-medium text-ink">Share</span> and add this address as an <span className="font-medium text-ink">Editor</span>:
          <span className="mt-1 flex flex-wrap items-center gap-2">
            <code className="rounded bg-sunken px-2 py-1 text-[13px] break-all text-ink">{status.serviceAccountEmail}</code>
            <Button size="sm" variant="ghost" icon={<Copy size={14} aria-hidden />} onClick={copyEmail}>
              Copy
            </Button>
          </span>
        </li>
        <li>Paste the sheet's link below.</li>
      </ol>

      <form onSubmit={save} className="space-y-3" noValidate>
        <Field label="Google Sheet link" error={form.errors.spreadsheet}>
          {(id) => <Input id={id} {...form.bind('spreadsheet')} placeholder="https://docs.google.com/spreadsheets/d/…" />}
        </Field>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={form.values.enabled} onChange={(e) => form.set('enabled', e.target.checked)} className="mt-0.5 h-4 w-4 accent-brand" />
          <span>
            Update the sheet automatically every {status.intervalMinutes} minutes
            <span className="block text-[13px] text-ink-3">The app writes to the sheet; it never reads changes back. Edit your data in the app.</span>
          </span>
        </label>
        {form.formError && <Banner tone="critical">{form.formError}</Banner>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={form.busy}>
            {status.spreadsheetId ? 'Save' : 'Connect sheet'}
          </Button>
          {status.spreadsheetId && (
            <>
              <Button busy={syncing} icon={<RefreshCw size={15} aria-hidden />} onClick={() => void syncNow()}>
                Sync now
              </Button>
              <Button variant="danger" onClick={() => setDisconnecting(true)}>
                Disconnect
              </Button>
            </>
          )}
        </div>
      </form>

      {status.spreadsheetId && (
        <div className="space-y-2 border-t border-rule pt-3 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            <a href={status.spreadsheetUrl ?? '#'} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-brand hover:underline">
              {status.spreadsheetTitle ?? 'Open the sheet'}
              <ExternalLink size={14} aria-hidden />
            </a>
            <Pill tone={status.enabled ? 'good' : 'neutral'}>{status.enabled ? `Auto every ${status.intervalMinutes} min` : 'Manual only'}</Pill>
          </p>
          <p className="text-ink-2">{status.lastSyncedAt ? `Last updated ${dateTime(status.lastSyncedAt)}` : 'Not synced yet. Press Sync now.'}</p>
          {status.lastError && <Banner tone="critical">{`Last attempt ${dateTime(status.lastErrorAt)}: ${status.lastError}`}</Banner>}
          {status.rowCounts && (
            <p className="text-[13px] text-ink-3">
              {Object.entries(status.rowCounts)
                .map(([tab, n]) => `${tab} ${n}`)
                .join(' · ')}
            </p>
          )}
          <p className="text-[13px] text-ink-3">The app rewrites its own tabs each time. Tabs you add yourself are left alone. Tenant ID numbers are never copied.</p>
        </div>
      )}

      {disconnecting && (
        <ConfirmDialog
          title="Disconnect the sheet?"
          body="The app stops updating it. Nothing in the sheet is deleted; to stop access completely, also remove the app's address from the sheet's sharing."
          confirmLabel="Disconnect"
          danger
          onClose={() => setDisconnecting(false)}
          onConfirm={() => act(() => api('/integrations/google-sheets', { method: 'DELETE' }), 'Sheet disconnected')}
        />
      )}
    </div>
  )
}
