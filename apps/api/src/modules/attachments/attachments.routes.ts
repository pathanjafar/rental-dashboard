import { MAX_ATTACHMENT_BYTES, attachmentTargetSchema, idParamSchema, uploadAttachmentSchema } from '@rental/shared'
import { Router } from 'express'
import multer from 'multer'
import { badRequest } from '../../lib/errors'
import { currentAuth, parse, requestMeta } from '../../lib/http'
import { authenticate } from '../../middleware/authenticate'
import * as service from './attachments.service'

export const attachmentsRouter = Router()

// Held in memory only long enough to inspect and store; one file, size-capped.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1, fields: 10 } })

// Permission is decided inside the service, because it depends on what the file is attached to.
attachmentsRouter.post('/attachments', authenticate, upload.single('file'), async (req, res) => {
  const target = parse(uploadAttachmentSchema, req.body)
  if (!req.file) throw badRequest('FILE_REQUIRED', 'Attach a file in the "file" field')
  const created = await service.uploadAttachment({ originalName: req.file.originalname, data: req.file.buffer }, target, currentAuth(req), requestMeta(req))
  res.status(201).json(created)
})

attachmentsRouter.get('/attachments', authenticate, async (req, res) => {
  const { entityType, entityId } = parse(attachmentTargetSchema, req.query)
  res.json(await service.listAttachments(entityType, entityId, currentAuth(req)))
})

attachmentsRouter.get('/attachments/:id/download', authenticate, async (req, res) => {
  const { attachment, data } = await service.readAttachment(parse(idParamSchema, req.params).id, currentAuth(req))
  const asciiName = attachment.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  res.setHeader('Content-Type', attachment.mimeType)
  // Always a download, never rendered in the page: an uploaded file is never trusted as content.
  res.setHeader('Content-Disposition', `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`)
  res.setHeader('Cache-Control', 'private, no-store')
  res.send(data)
})

attachmentsRouter.delete('/attachments/:id', authenticate, async (req, res) => {
  await service.removeAttachment(parse(idParamSchema, req.params).id, currentAuth(req), requestMeta(req))
  res.status(204).end()
})
