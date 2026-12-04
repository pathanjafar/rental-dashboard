import { ATTACHMENT_KINDS, type AttachmentDto, type AttachmentEntityType, type AttachmentKind } from '@rental/shared'
import { Download, Paperclip, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { api, download, errorMessage } from '../lib/api'
import { dateTime } from '../lib/format'
import { useAct, useGet } from '../lib/hooks'
import { Async, Banner, Button, Panel, Select, useToast } from './ui'

const KIND_LABELS: Record<AttachmentKind, string> = { AGREEMENT: 'Agreement', RECEIPT: 'Receipt', ID_PROOF: 'ID proof', OTHER: 'Other' }

/** Files attached to a lease, tenant, payment or expense. */
export function Attachments({ entityType, entityId, canWrite, defaultKind = 'OTHER', bare }: { entityType: AttachmentEntityType; entityId: string; canWrite: boolean; defaultKind?: AttachmentKind; bare?: boolean }) {
  const act = useAct()
  const toast = useToast()
  const files = useGet<AttachmentDto[]>('/attachments', { entityType, entityId })
  const input = useRef<HTMLInputElement>(null)
  const [kind, setKind] = useState<AttachmentKind>(defaultKind)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const upload = async (file: File) => {
    setBusy(true)
    setError(null)
    try {
      const form = new FormData()
      form.set('entityType', entityType)
      form.set('entityId', entityId)
      form.set('kind', kind)
      form.set('file', file)
      await act(() => api<AttachmentDto>('/attachments', { method: 'POST', form }), 'File attached')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  const body = (
    <div className="space-y-3">
      <Async query={files} rows={2}>
        {(list) =>
          list.length === 0 ? (
            <p className="text-sm text-ink-2">No files attached.</p>
          ) : (
            <ul className="divide-y divide-rule rounded border border-rule">
              {list.map((file) => (
                <li key={file.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Paperclip size={15} className="shrink-0 text-ink-3" aria-hidden />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{file.fileName}</p>
                      <p className="truncate text-[12.5px] text-ink-3">
                        {KIND_LABELS[file.kind]} · {(file.sizeBytes / 1024).toFixed(0)} KB · {dateTime(file.createdAt)}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Button size="sm" variant="ghost" aria-label={`Download ${file.fileName}`} icon={<Download size={15} aria-hidden />} onClick={() => void download(`/attachments/${file.id}/download`).catch((err) => toast(errorMessage(err), 'critical'))} />
                    {canWrite && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Remove ${file.fileName}`}
                        icon={<Trash2 size={15} aria-hidden />}
                        onClick={() => void act(() => api<void>(`/attachments/${file.id}`, { method: 'DELETE' }), 'File removed').catch((err) => toast(errorMessage(err), 'critical'))}
                      />
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )
        }
      </Async>
      {canWrite && (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={kind} onChange={(e) => setKind(e.target.value as AttachmentKind)} className="h-8 w-36 text-[13px]" aria-label="Kind of file">
            {ATTACHMENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </Select>
          <input ref={input} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
          <Button size="sm" busy={busy} icon={<Paperclip size={14} aria-hidden />} onClick={() => input.current?.click()}>
            Attach a file
          </Button>
          <span className="text-[12.5px] text-ink-3">PDF or image, up to 10 MB</span>
        </div>
      )}
      {error && <Banner tone="critical">{error}</Banner>}
    </div>
  )

  return bare ? body : <Panel title="Files">{body}</Panel>
}
