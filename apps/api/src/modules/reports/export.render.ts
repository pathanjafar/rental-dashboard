/**
 * Renders a plain table of data as an Excel workbook or a PDF. The same
 * `ExportTable` feeds both, so a report always has the same rows and totals
 * whichever format is downloaded.
 */
import { currencyInfo, formatCurrency, toMinor } from '@rental/shared'
import ExcelJS from 'exceljs'
import PDFDocument from 'pdfkit'

export type CellValue = string | number | null

export interface ExportColumn {
  key: string
  header: string
  /** Relative width; columns share the page in proportion. */
  width?: number
  kind?: 'text' | 'money' | 'number'
}

export interface ExportTable {
  /** Used for the download's file name (no extension). */
  fileName: string
  /** Decides digit grouping (12,34,567 or 1,234,567). Filled in from Settings when sent. */
  currency?: string
  title: string
  subtitle?: string
  /** Label / value lines printed above the table. */
  meta?: [string, string][]
  columns: ExportColumn[]
  rows: Record<string, CellValue>[]
  /** Printed as a final bold row. Keys are column keys. */
  totals?: Record<string, CellValue>
}

const isMoney = (column: ExportColumn): boolean => column.kind === 'money'
const isNumeric = (column: ExportColumn): boolean => column.kind === 'money' || column.kind === 'number'

/**
 * "1234567.5" → "12,34,567.50" (INR) or "1,234,567.50". No currency symbol: the
 * standard PDF fonts lack several of them (₹, ৳); the title states the currency.
 */
function formatMoneyText(value: CellValue, currency: string | undefined): string {
  if (value === null || value === '') return ''
  if (!isMoneyText(value)) return String(value)
  const info = currencyInfo(currency)
  const text = formatCurrency(toMinor(String(value)), info.code, { alwaysDecimals: true })
  return text.replace(`${info.symbol}${info.spaced ? ' ' : ''}`, '')
}
const isMoneyText = (value: CellValue): boolean => {
  try {
    toMinor(String(value))
    return true
  } catch {
    return false
  }
}

function cellText(column: ExportColumn, value: CellValue | undefined, currency?: string): string {
  if (value === null || value === undefined) return ''
  return isMoney(column) ? formatMoneyText(value, currency) : String(value)
}

// ───────────────────────── Excel ─────────────────────────

export async function renderXlsx(table: ExportTable): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  workbook.created = new Date()
  const sheet = workbook.addWorksheet(table.title.slice(0, 31).replace(/[\\/*?:[\]]/g, ' '))

  sheet.addRow([table.title]).font = { bold: true, size: 14 }
  if (table.subtitle) sheet.addRow([table.subtitle]).font = { color: { argb: 'FF555555' } }
  for (const [label, value] of table.meta ?? []) {
    const row = sheet.addRow([label, value])
    row.getCell(1).font = { bold: true }
  }
  sheet.addRow([])

  const header = sheet.addRow(table.columns.map((c) => c.header))
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  header.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } }
    cell.alignment = { vertical: 'middle' }
  })
  sheet.views = [{ state: 'frozen', ySplit: header.number }]

  const writeRow = (values: Record<string, CellValue>, bold: boolean) => {
    const row = sheet.addRow(
      table.columns.map((column) => {
        const value = values[column.key] ?? null
        if (value === null || value === '') return null
        // Amounts are written as numbers so they can be summed and filtered in Excel.
        return isNumeric(column) && Number.isFinite(Number(value)) ? Number(value) : String(value)
      }),
    )
    table.columns.forEach((column, index) => {
      const cell = row.getCell(index + 1)
      if (isMoney(column)) cell.numFmt = '#,##0.00'
      if (isNumeric(column)) cell.alignment = { horizontal: 'right' }
      // A leading =, +, - or @ would otherwise be run as a formula when the file is opened.
      if (typeof cell.value === 'string' && /^[=+\-@\t\r]/.test(cell.value)) cell.value = `'${cell.value}`
    })
    if (bold) row.font = { bold: true }
    return row
  }

  for (const values of table.rows) writeRow(values, false)
  if (table.totals) {
    const row = writeRow(table.totals, true)
    row.eachCell((cell) => {
      cell.border = { top: { style: 'thin' } }
    })
  }

  table.columns.forEach((column, index) => {
    const longest = Math.max(column.header.length, ...table.rows.slice(0, 500).map((r) => cellText(column, r[column.key], table.currency).length))
    sheet.getColumn(index + 1).width = Math.min(60, Math.max(10, longest + 2))
  })

  return Buffer.from(await workbook.xlsx.writeBuffer())
}

// ───────────────────────── PDF ─────────────────────────

const MARGIN = 36
const ROW_HEIGHT = 16
const FONT_SIZE = 8

export function renderPdf(table: ExportTable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const landscape = table.columns.length > 6
    const doc = new PDFDocument({ size: 'A4', layout: landscape ? 'landscape' : 'portrait', margin: MARGIN, bufferPages: true })
    const chunks: Buffer[] = []
    doc.on('data', (chunk: Buffer) => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)

    const pageWidth = doc.page.width - MARGIN * 2
    const bottom = () => doc.page.height - MARGIN - 20
    const totalWeight = table.columns.reduce((sum, c) => sum + (c.width ?? 1), 0)
    const widths = table.columns.map((c) => ((c.width ?? 1) / totalWeight) * pageWidth)

    doc.font('Helvetica-Bold').fontSize(15).fillColor('#111111').text(table.title, MARGIN, MARGIN)
    if (table.subtitle) doc.font('Helvetica').fontSize(9).fillColor('#555555').text(table.subtitle)
    doc.moveDown(0.5)
    for (const [label, value] of table.meta ?? []) {
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#111111').text(`${label}: `, { continued: true })
      doc.font('Helvetica').text(value)
    }
    doc.moveDown(0.8)

    let y = doc.y

    const drawRow = (values: Record<string, CellValue> | null, style: 'header' | 'body' | 'total', index: number) => {
      if (y + ROW_HEIGHT > bottom()) {
        doc.addPage()
        y = MARGIN
        if (style !== 'header') {
          drawRow(null, 'header', 0)
        }
      }
      if (style === 'header') doc.rect(MARGIN, y, pageWidth, ROW_HEIGHT).fill('#1F3A5F')
      else if (style === 'body' && index % 2 === 1) doc.rect(MARGIN, y, pageWidth, ROW_HEIGHT).fill('#F3F5F8')
      if (style === 'total') doc.moveTo(MARGIN, y).lineTo(MARGIN + pageWidth, y).lineWidth(0.7).strokeColor('#111111').stroke()

      doc.font(style === 'body' ? 'Helvetica' : 'Helvetica-Bold').fontSize(FONT_SIZE).fillColor(style === 'header' ? '#FFFFFF' : '#111111')
      let x = MARGIN
      table.columns.forEach((column, i) => {
        const text = values === null ? column.header : cellText(column, values[column.key], table.currency)
        doc.text(text, x + 3, y + 4, { width: widths[i]! - 6, height: ROW_HEIGHT - 4, lineBreak: false, ellipsis: true, align: isNumeric(column) ? 'right' : 'left' })
        x += widths[i]!
      })
      y += ROW_HEIGHT
    }

    drawRow(null, 'header', 0)
    table.rows.forEach((row, index) => drawRow(row, 'body', index))
    if (table.rows.length === 0) {
      doc.font('Helvetica-Oblique').fontSize(9).fillColor('#555555').text('No entries for this selection.', MARGIN, y + 6)
      y += ROW_HEIGHT * 1.5
    }
    if (table.totals) drawRow(table.totals, 'total', 0)

    const pages = doc.bufferedPageRange()
    for (let i = 0; i < pages.count; i++) {
      doc.switchToPage(pages.start + i)
      doc
        .font('Helvetica')
        .fontSize(7)
        .fillColor('#777777')
        .text(`Page ${i + 1} of ${pages.count}`, MARGIN, doc.page.height - MARGIN - 8, { width: pageWidth, align: 'right', lineBreak: false })
    }
    doc.end()
  })
}
