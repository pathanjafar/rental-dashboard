import type { BackupStatusDto } from '@rental/shared'
import { DatabaseBackup, Download } from 'lucide-react'
import { useState } from 'react'
import { api, download, errorMessage } from '../lib/api'
import { dateTime } from '../lib/format'
import { useAct, useGet } from '../lib/hooks'
import { Async, Banner, Button, Panel, Pill, useToast } from './ui'

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`)

/** Owner-only: nightly database backups, kept in the file store. */
export function BackupsPanel() {
  const status = useGet<BackupStatusDto>('/backups')
  return (
    <Panel title="Database backups">
      <Async query={status} rows={3}>
        {(s) => <Backups status={s} />}
      </Async>
    </Panel>
  )
}

function Backups({ status }: { status: BackupStatusDto }) {
  const act = useAct()
  const toast = useToast()
  const [running, setRunning] = useState(false)

  const runNow = async () => {
    setRunning(true)
    try {
      await act(() => api('/backups', { method: 'POST' }), 'Backup stored')
    } catch (err) {
      toast(errorMessage(err), 'critical')
    } finally {
      setRunning(false)
    }
  }

  const fetchFile = (name: string) => void download(`/backups/${name}`).catch((err: unknown) => toast(errorMessage(err), 'critical'))
  const where = status.storage === 's3' ? 'the file store (bucket)' : "this server's disk"

  return (
    <div className="space-y-3 text-sm">
      <p className="flex flex-wrap items-center gap-2 text-ink-2">
        <Pill tone={status.enabled ? 'good' : 'neutral'}>{status.enabled ? 'Nightly at 02:00' : 'Nightly off'}</Pill>
        <span>
          Kept in {where} for {status.keepDays} days.
        </span>
      </p>
      {!status.enabled && <Banner tone="info">Set BACKUP_ENABLED=true on the server to back up every night. You can still make one now.</Banner>}
      <p className="text-ink-2">{status.lastSuccessAt ? `Last backup ${dateTime(status.lastSuccessAt)}` : 'No backup yet.'}</p>
      {status.lastError && <Banner tone="critical">{`Last attempt ${dateTime(status.lastErrorAt)}: ${status.lastError}`}</Banner>}
      <Button busy={running || status.running} icon={<DatabaseBackup size={15} aria-hidden />} onClick={() => void runNow()}>
        Back up now
      </Button>

      {status.files.length > 0 && (
        <ul className="divide-y divide-rule border-t border-rule">
          {status.files.slice(0, 10).map((f) => (
            <li key={f.name} className="flex items-center justify-between gap-3 py-2">
              <span>
                {dateTime(f.createdAt)} <span className="text-ink-3">· {size(f.sizeBytes)}</span>
              </span>
              <Button size="sm" variant="ghost" icon={<Download size={14} aria-hidden />} onClick={() => fetchFile(f.name)}>
                Download
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[13px] text-ink-3">
        Keep a downloaded copy somewhere else now and then. Restore with pg_restore; see docs/DEPLOY_RENDER_SUPABASE.md.
      </p>
    </div>
  )
}
