/**
 * Fills the DEVELOPMENT database with a small, realistic portfolio so every
 * screen has something to show. Goes through the HTTP API (not the database),
 * so the data obeys every business rule exactly as real entries would.
 *
 *   1. start the API:   pnpm dev:api
 *   2. in another terminal: pnpm --filter @rental/api db:demo
 *
 * Refuses to run if any property already exists, so it can never mix demo
 * figures into real books.
 */
import { randomUUID } from 'node:crypto'

const BASE = process.env.DEMO_API_URL ?? `http://127.0.0.1:${process.env.PORT ?? 4100}/api/v1`
const email = process.env.SEED_OWNER_EMAIL
const password = process.env.SEED_OWNER_PASSWORD
if (!email || !password) throw new Error('SEED_OWNER_EMAIL and SEED_OWNER_PASSWORD must be set in apps/api/.env')

let token = ''

async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text}`)
  return (text ? JSON.parse(text) : undefined) as T
}

const pad = (n: number) => String(n).padStart(2, '0')
/** A calendar date `months` months before the 1st of the current month, on `day`. */
function monthsAgo(months: number, day: number): string {
  const now = new Date()
  const d = new Date(Date.UTC(now.getFullYear(), now.getMonth() - months, 1))
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(Math.min(day, last))}`
}
const today = (() => {
  const now = new Date()
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
})()
const notFuture = (d: string) => (d > today ? today : d)

interface Obligation {
  id: string
  dueDate: string
  outstandingAmount: string
}

async function main() {
  const login = await call<{ accessToken: string }>('POST', '/auth/login', { email, password, client: 'mobile' })
  token = login.accessToken

  const existing = await call<{ meta: { total: number } }>('GET', '/properties')
  if (existing.meta.total > 0) {
    console.log('Properties already exist — demo data not added.')
    return
  }

  const categories = await call<{ id: string; name: string }[]>('GET', '/expense-categories')
  const cat = (name: string) => categories.find((c) => c.name === name)!.id

  const green = await call<{ id: string }>('POST', '/properties', { name: 'Green Residency', type: 'APARTMENT', addressLine1: '12 MG Road', city: 'Pune', state: 'Maharashtra', postalCode: '411001' })
  const market = await call<{ id: string }>('POST', '/properties', { name: 'Market Street Shops', type: 'COMMERCIAL', addressLine1: '4 Market Street', city: 'Pune', state: 'Maharashtra' })
  const rooms = await call<{ id: string }>('POST', '/properties', { name: 'Lakeview Rooms', type: 'ROOM', addressLine1: '88 Lake Road', city: 'Pune' })

  const unit = (propertyId: string, name: string, unitNumber: string, defaultRent: string) =>
    call<{ id: string }>('POST', `/properties/${propertyId}/units`, { name, unitNumber, defaultRent })
  const g101 = await unit(green.id, 'Flat 101', '101', '18000')
  const g102 = await unit(green.id, 'Flat 102', '102', '18000')
  const g201 = await unit(green.id, 'Flat 201', '201', '21000')
  await unit(green.id, 'Flat 202', '202', '21000')
  const s1 = await unit(market.id, 'Shop 1', 'S1', '35000')
  const s2 = await unit(market.id, 'Shop 2', 'S2', '28000')
  const r1 = await unit(rooms.id, 'Room 1', 'R1', '6500')
  const r2 = await unit(rooms.id, 'Room 2', 'R2', '6500')

  const tenant = (fullName: string, phone: string, extra: object = {}) => call<{ id: string }>('POST', '/tenants', { fullName, phone, ...extra })
  const ravi = await tenant('Ravi Kumar', '9876543210', { email: 'ravi@example.com' })
  const meera = await tenant('Meera Nair', '9820012345')
  const arjun = await tenant('Arjun Shah', '9811122233')
  const fatima = await tenant('Fatima Sheikh', '9898989898', { notes: 'Runs a pharmacy' })
  const sanjay = await tenant('Sanjay Patil', '9765432109')
  const priya = await tenant('Priya Iyer', '9845011223')
  const kiran = await tenant('Kiran Rao', '9900112233')

  const lease = (tenantId: string, unitId: string, terms: object) =>
    call<{ id: string }>('POST', '/leases', { tenantId, unitId, frequency: 'MONTHLY', graceDays: 3, ...terms })

  const l1 = await lease(ravi.id, g101.id, { startDate: monthsAgo(8, 1), firstDueDate: monthsAgo(8, 5), rentAmount: '18000', depositAmount: '36000' })
  const l2 = await lease(meera.id, g102.id, { startDate: monthsAgo(6, 1), firstDueDate: monthsAgo(6, 5), rentAmount: '18000', depositAmount: '36000' })
  const l3 = await lease(arjun.id, g201.id, { startDate: monthsAgo(4, 10), firstDueDate: monthsAgo(4, 10), rentAmount: '21000', graceDays: 5 })
  const l4 = await lease(fatima.id, s1.id, { startDate: monthsAgo(10, 1), firstDueDate: monthsAgo(10, 7), rentAmount: '35000', depositAmount: '100000', graceDays: 7 })
  const l5 = await lease(sanjay.id, s2.id, { startDate: monthsAgo(5, 1), firstDueDate: monthsAgo(5, 1), rentAmount: '28000', depositAmount: '56000' })
  const l6 = await lease(priya.id, r1.id, { startDate: monthsAgo(3, 3), firstDueDate: monthsAgo(3, 3), rentAmount: '1600', frequency: 'WEEKLY', graceDays: 1 })
  const l7 = await lease(kiran.id, r2.id, { startDate: monthsAgo(2, 15), firstDueDate: monthsAgo(2, 15), rentAmount: '3300', frequency: 'EVERY_15_DAYS', graceDays: 2 })

  // A rent increase for Fatima's shop that took effect two months ago.
  await call('POST', `/leases/${l4.id}/revisions`, { effectiveDate: monthsAgo(2, 1), amount: '37500', reason: 'Annual increase', applyToExisting: true })

  for (const [leaseId, amount, date] of [
    [l1.id, '36000', monthsAgo(8, 1)],
    [l2.id, '36000', monthsAgo(6, 1)],
    [l4.id, '100000', monthsAgo(10, 1)],
    [l5.id, '56000', monthsAgo(5, 1)],
  ] as const) {
    await call('POST', `/leases/${leaseId}/deposit/transactions`, { type: 'RECEIVED', amount, txnDate: date, method: 'BANK_TRANSFER' })
  }

  /** Pays each due rent on a lease, `delay(i)` days after it was due (null = leave unpaid). */
  async function payHistory(leaseId: string, delay: (index: number) => number | null, method = 'UPI', part?: (index: number) => string | null) {
    const page = await call<{ data: Obligation[] }>('GET', `/obligations?leaseId=${leaseId}&view=OPEN&pageSize=100`)
    const due = page.data.filter((o) => o.dueDate <= today).sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    for (const [i, o] of due.entries()) {
      const days = delay(i)
      if (days === null) continue
      const d = new Date(`${o.dueDate}T00:00:00Z`)
      d.setUTCDate(d.getUTCDate() + days)
      const paymentDate = notFuture(d.toISOString().slice(0, 10))
      const amount = part?.(i) ?? o.outstandingAmount
      await call('POST', '/payments', { leaseId, amount, paymentDate, method, allocations: [{ obligationId: o.id, amount }], confirmDuplicate: true }, { 'Idempotency-Key': randomUUID() })
    }
  }

  await payHistory(l1.id, (i) => (i % 3 === 0 ? -2 : 1)) // reliable, often early
  await payHistory(l2.id, (i) => [2, 6, 9, 12, 14, null][i] ?? null) // getting later, latest unpaid
  await payHistory(l3.id, (i) => (i < 2 ? 15 : 3)) // improving
  await payHistory(l4.id, () => 4, 'BANK_TRANSFER') // steady, inside grace
  await payHistory(l5.id, (i) => (i < 3 ? 1 : null), 'CASH', (i) => (i === 2 ? '15000' : null)) // part-paid, then stopped
  await payHistory(l6.id, (i) => (i % 4 === 3 ? null : 0), 'CASH')
  await payHistory(l7.id, () => 1, 'UPI')

  const spend = (body: object) => call('POST', '/expenses', { method: 'CASH', ...body })
  await spend({ title: 'Lift annual maintenance', amount: '24000', categoryId: cat('Maintenance'), scope: 'PROPERTY', propertyId: green.id, expenseDate: monthsAgo(3, 12), method: 'BANK_TRANSFER', vendor: 'Otis Service' })
  await spend({ title: 'Common area electricity', amount: '4200', categoryId: cat('Electricity'), scope: 'PROPERTY', propertyId: green.id, expenseDate: monthsAgo(1, 8) })
  await spend({ title: 'Common area electricity', amount: '3900', categoryId: cat('Electricity'), scope: 'PROPERTY', propertyId: green.id, expenseDate: monthsAgo(0, 8) })
  await spend({ title: 'Geyser replacement', amount: '7800', categoryId: cat('Repairs'), scope: 'UNIT', unitId: g101.id, expenseDate: monthsAgo(2, 20), vendor: 'Sharma Electricals' })
  await spend({ title: 'Shutter repair', amount: '3500', categoryId: cat('Repairs'), scope: 'UNIT', unitId: s2.id, expenseDate: monthsAgo(1, 3) })
  await spend({ title: 'Property tax, half year', amount: '31000', categoryId: cat('Property tax'), scope: 'PROPERTY', propertyId: market.id, expenseDate: monthsAgo(4, 25), method: 'BANK_TRANSFER' })
  await spend({ title: 'Water tanker', amount: '1800', categoryId: cat('Water'), scope: 'PROPERTY', propertyId: rooms.id, expenseDate: notFuture(monthsAgo(0, 4)) })
  await spend({ title: 'Deep cleaning, vacant flat', amount: '2500', categoryId: cat('Cleaning'), scope: 'PROPERTY', propertyId: green.id, expenseDate: monthsAgo(1, 22) })
  await spend({ title: 'Accountant fee', amount: '6000', categoryId: cat('Other'), scope: 'GENERAL', expenseDate: monthsAgo(1, 28), method: 'UPI' })

  await call('POST', '/users', { name: 'Anil Admin', email: 'admin@rental.local', role: 'ADMIN', password: 'demo-admin-password' })
  const staff = await call<{ user: { id: string } }>('POST', '/users', { name: 'Suresh Staff', email: 'staff@rental.local', role: 'STAFF', password: 'demo-staff-password' })
  await call('PUT', `/users/${staff.user.id}/property-access`, { propertyIds: [green.id, rooms.id] })

  console.log('Demo portfolio added: 3 properties, 8 units, 7 tenants, payments, expenses.')
  console.log('Extra sign-ins: admin@rental.local / demo-admin-password, staff@rental.local / demo-staff-password')
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
})
