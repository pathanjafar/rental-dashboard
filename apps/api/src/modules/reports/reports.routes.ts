import {
  exportQuerySchema,
  idParamSchema,
  ledgerExportQuerySchema,
  listAnalyticsQuerySchema,
  reportFilterSchema,
  uuidSchema,
  type ExportFormat,
} from '@rental/shared'
import { Router, type Response } from 'express'
import { z } from 'zod'
import { currentAuth, parse } from '../../lib/http'
import { authenticate, requirePermission } from '../../middleware/authenticate'
import { getLedger } from '../rent/ledger.service'
import { renderPdf, renderXlsx, type ExportTable } from './export.render'
import { buildExport, ledgerTable } from './export.service'
import * as reports from './reports.service'
import { getSettings } from '../settings/settings.service'

export const reportsRouter = Router()

const CONTENT_TYPE: Record<ExportFormat, string> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

async function sendExport(res: Response, table: ExportTable, format: ExportFormat): Promise<void> {
  table.currency ??= (await getSettings()).currency
  const body = format === 'pdf' ? await renderPdf(table) : await renderXlsx(table)
  const fileName = `${table.fileName.replace(/[^a-z0-9._-]+/gi, '-')}.${format}`
  res.setHeader('Content-Type', CONTENT_TYPE[format])
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`)
  // Financial reports must not be kept by shared caches or the browser's disk cache.
  res.setHeader('Cache-Control', 'no-store')
  res.send(body)
}

// ── Dashboard ──

reportsRouter.get('/dashboard/summary', authenticate, requirePermission('reports.view'), async (req, res) => {
  res.json(await reports.getSummary(parse(reportFilterSchema, req.query), currentAuth(req)))
})

reportsRouter.get('/dashboard/charts', authenticate, requirePermission('reports.view'), async (req, res) => {
  res.json(await reports.getCharts(parse(reportFilterSchema, req.query), currentAuth(req)))
})

// ── Tenant payment analytics ──

reportsRouter.get('/analytics/tenants', authenticate, requirePermission('analytics.view'), async (req, res) => {
  res.json(await reports.listTenantAnalytics(parse(listAnalyticsQuerySchema, req.query), currentAuth(req)))
})

reportsRouter.get('/analytics/tenants/:id', authenticate, requirePermission('analytics.view'), async (req, res) => {
  res.json(await reports.getTenantAnalytics(parse(idParamSchema, req.params).id, currentAuth(req)))
})

// ── Reports ──

reportsRouter.get('/reports/rent-roll', authenticate, requirePermission('reports.view'), async (req, res) => {
  const { propertyId } = parse(z.object({ propertyId: uuidSchema.optional() }), req.query)
  res.json(await reports.getRentRoll(currentAuth(req), propertyId))
})

reportsRouter.get('/reports/property/:id', authenticate, requirePermission('reports.view'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  res.json(await reports.getPropertyReport(id, parse(reportFilterSchema, req.query), currentAuth(req)))
})

reportsRouter.get('/reports/export', authenticate, requirePermission('reports.view'), async (req, res) => {
  const query = parse(exportQuerySchema, req.query)
  await sendExport(res, await buildExport(query, currentAuth(req)), query.format)
})

// The ledger export follows the ledger's own permission, so staff can hand a tenant their statement.
reportsRouter.get('/tenants/:id/ledger/export', authenticate, requirePermission('ledger.view'), async (req, res) => {
  const { id } = parse(idParamSchema, req.params)
  const { format, ...query } = parse(ledgerExportQuerySchema, req.query)
  const ledger = await getLedger(
    id,
    { ...(query.from ? { from: query.from } : {}), ...(query.to ? { to: query.to } : {}), ...(query.leaseId ? { leaseId: query.leaseId } : {}) },
    currentAuth(req),
  )
  await sendExport(res, ledgerTable(ledger, (await getSettings()).currency), format)
})
