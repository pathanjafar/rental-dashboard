import ExcelJS from 'exceljs'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { api, as, createStaffTrio, obligationsOf, pay, prisma, resetDb, setToday, standardTenancy, url, type Session } from './helpers'

let owner: Session
let admin: Session

beforeEach(async () => {
  await resetDb()
  setToday('2026-11-15')
  const t = await createStaffTrio()
  owner = t.ownerSession
  admin = t.adminSession
})

afterAll(async () => {
  await prisma.$disconnect()
})

const setCurrency = (currency: string, session = owner) => api().patch(url('/settings')).set(as(session)).send({ currency })

async function firstSheetRows(buffer: Buffer): Promise<unknown[][]> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer)
  const rows: unknown[][] = []
  workbook.worksheets[0]!.eachRow((row) => rows.push((row.values as unknown[]).slice(1)))
  return rows
}

describe('business currency', () => {
  it('defaults to INR, and only the owner can change it', async () => {
    expect((await api().get(url('/settings')).set(as(admin))).body.currency).toBe('INR')
    expect((await setCurrency('USD', admin)).status).toBe(403)
    const res = await setCurrency('usd')
    expect(res.status).toBe(200)
    expect(res.body.currency).toBe('USD')
    expect((await api().get(url('/settings')).set(as(admin))).body.currency).toBe('USD')
  })

  it('rejects an unsupported currency', async () => {
    for (const currency of ['JPY', 'XYZ', 'rupees']) {
      expect((await setCurrency(currency)).status).toBe(400)
    }
  })

  it('changes how amounts are shown, never the amounts themselves', async () => {
    const { lease } = await standardTenancy(owner)
    await pay(owner, { leaseId: lease.id, amount: '12345.50', paymentDate: '2026-11-10' })
    const before = await prisma.payment.findFirstOrThrow()

    await setCurrency('AED')

    const after = await prisma.payment.findFirstOrThrow()
    expect(after.amount.toFixed(2)).toBe(before.amount.toFixed(2))
    expect((await api().get(url('/payments')).set(as(owner))).body.data[0].amount).toBe('12345.50')
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'settings.updated' } })
    expect((entry.before as { currency: string }).currency).toBe('INR')
    expect((entry.after as { currency: string }).currency).toBe('AED')
  })

  it('messages quote amounts in the chosen currency', async () => {
    const { lease } = await standardTenancy(owner)
    const [sep] = await obligationsOf(owner, lease.id)
    await setCurrency('USD')
    const res = await pay(owner, { leaseId: lease.id, amount: '12000', paymentDate: '2026-11-15', allocations: [{ obligationId: sep.id, amount: '12000' }] })
    expect(res.status).toBe(400)
    expect(res.body.error.message).toContain('$10,000')
  })

  it('exports name the currency and group digits its way', async () => {
    const { lease, tenant } = await standardTenancy(owner, { rentAmount: '1234567' })
    await pay(owner, { leaseId: lease.id, amount: '1234567', paymentDate: '2026-11-10' })

    const inr = await firstSheetRows((await api().get(url('/reports/export?type=payments&format=xlsx')).set(as(owner)).responseType('blob')).body)
    expect(String(inr[1]?.[0])).toContain('Indian rupee (INR)')

    await setCurrency('GBP')
    const gbp = await firstSheetRows((await api().get(url('/reports/export?type=payments&format=xlsx')).set(as(owner)).responseType('blob')).body)
    expect(String(gbp[1]?.[0])).toContain('Pound sterling (GBP)')
    // Amounts stay real numbers in Excel whatever the currency.
    expect(gbp.flat()).toContain(1234567)

    const ledger = await firstSheetRows((await api().get(url(`/tenants/${tenant.id}/ledger/export?format=xlsx`)).set(as(owner)).responseType('blob')).body)
    expect(String(ledger[1]?.[0])).toContain('Pound sterling (GBP)')

    const pdf = await api().get(url(`/tenants/${tenant.id}/ledger/export?format=pdf`)).set(as(owner)).responseType('blob')
    expect(pdf.status).toBe(200)
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-')
  })
})
