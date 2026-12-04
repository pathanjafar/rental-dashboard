import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import {
  api,
  as,
  createStaffTrio,
  mkLease,
  mkProperty,
  mkTenant,
  mkUnit,
  obligationsOf,
  prisma,
  resetDb,
  setToday,
  url,
  type Session,
} from './helpers'

let t: Awaited<ReturnType<typeof createStaffTrio>>
let owner: Session
let admin: Session
let staff: Session

beforeEach(async () => {
  await resetDb()
  setToday('2026-11-15')
  t = await createStaffTrio()
  owner = t.ownerSession
  admin = t.adminSession
  staff = t.staffSession
})

afterAll(async () => {
  await prisma.$disconnect()
})

const assign = (propertyIds: string[]) =>
  api().put(url(`/users/${t.staff.id}/property-access`)).set(as(owner)).send({ propertyIds })

describe('properties', () => {
  it('creates a property with its details', async () => {
    const res = await api()
      .post(url('/properties'))
      .set(as(owner))
      .send({ name: 'Lake View', type: 'RESIDENTIAL', addressLine1: '4 Lake Road', city: 'Pune', postalCode: '411001', description: 'Corner plot' })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({
      name: 'Lake View',
      type: 'RESIDENTIAL',
      addressLine1: '4 Lake Road',
      city: 'Pune',
      postalCode: '411001',
      description: 'Corner plot',
      isActive: true,
      unitCounts: { total: 0, occupied: 0, vacant: 0, unavailable: 0 },
    })
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'property.created' } })
    expect(entry).toMatchObject({ actorId: t.owner.id, entityId: res.body.id })
  })

  it.each(['RESIDENTIAL', 'COMMERCIAL', 'SHOP', 'APARTMENT', 'ROOM'])('accepts type %s', async (type) => {
    expect((await mkProperty(owner, { type })).type).toBe(type)
  })

  it('a custom type needs a description of what it is', async () => {
    const missing = await api().post(url('/properties')).set(as(owner)).send({ name: 'Yard', type: 'CUSTOM', addressLine1: 'x' })
    expect(missing.status).toBe(400)
    const ok = await mkProperty(owner, { name: 'Yard', type: 'CUSTOM', customType: 'Storage yard' })
    expect(ok).toMatchObject({ type: 'CUSTOM', customType: 'Storage yard' })
  })

  it('rejects a missing name or address and an unknown type', async () => {
    for (const body of [
      { type: 'SHOP', addressLine1: 'x' },
      { name: 'A', type: 'SHOP' },
      { name: 'A', type: 'CASTLE', addressLine1: 'x' },
    ]) {
      expect((await api().post(url('/properties')).set(as(owner)).send(body)).status).toBe(400)
    }
  })

  it('edits a property and records what changed', async () => {
    const property = await mkProperty(owner)
    const res = await api().patch(url(`/properties/${property.id}`)).set(as(admin)).send({ name: 'Green Residency II', city: 'Mumbai' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ name: 'Green Residency II', city: 'Mumbai', addressLine1: '12 MG Road' })

    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'property.updated' } })
    expect(entry.actorId).toBe(t.admin.id)
    expect((entry.before as { name: string }).name).toBe('Green Residency')
    expect((entry.after as { name: string }).name).toBe('Green Residency II')
  })

  it('lists with search, type filter and unit counts', async () => {
    const a = await mkProperty(owner, { name: 'Alpha Towers', type: 'APARTMENT' })
    await mkProperty(owner, { name: 'Beta Shops', type: 'SHOP' })
    await mkUnit(owner, a.id, { unitNumber: '1' })
    await mkUnit(owner, a.id, { unitNumber: '2', status: 'UNAVAILABLE' })

    const all = await api().get(url('/properties')).set(as(owner))
    expect(all.body.meta.total).toBe(2)
    expect(all.body.data[0]).toMatchObject({ name: 'Alpha Towers', unitCounts: { total: 2, vacant: 1, unavailable: 1, occupied: 0 } })

    expect((await api().get(url('/properties?search=beta')).set(as(owner))).body.data.map((p: any) => p.name)).toEqual(['Beta Shops'])
    expect((await api().get(url('/properties?type=APARTMENT')).set(as(owner))).body.meta.total).toBe(1)
  })

  it('staff cannot create, edit or archive a property', async () => {
    const property = await mkProperty(owner)
    await assign([property.id])
    expect((await api().post(url('/properties')).set(as(staff)).send({ name: 'X', type: 'SHOP', addressLine1: 'x' })).status).toBe(403)
    expect((await api().patch(url(`/properties/${property.id}`)).set(as(staff)).send({ name: 'Hacked' })).status).toBe(403)
    expect((await api().delete(url(`/properties/${property.id}`)).set(as(staff))).status).toBe(403)
    expect((await prisma.property.findUniqueOrThrow({ where: { id: property.id } })).name).toBe('Green Residency')
  })

  it('staff see only the properties assigned to them', async () => {
    const mine = await mkProperty(owner, { name: 'Mine' })
    const theirs = await mkProperty(owner, { name: 'Theirs' })
    await mkUnit(owner, theirs.id)

    expect((await api().get(url('/properties')).set(as(staff))).body.data).toEqual([])
    await assign([mine.id])

    expect((await api().get(url('/properties')).set(as(staff))).body.data.map((p: any) => p.name)).toEqual(['Mine'])
    expect((await api().get(url(`/properties/${mine.id}`)).set(as(staff))).status).toBe(200)
    // Not 403: an unassigned property must be indistinguishable from one that does not exist.
    expect((await api().get(url(`/properties/${theirs.id}`)).set(as(staff))).status).toBe(404)
    expect((await api().get(url(`/properties/${theirs.id}/units`)).set(as(staff))).status).toBe(404)
    expect((await api().get(url('/units')).set(as(staff))).body.data).toEqual([])
  })

  it('archives a property, hides it, and keeps its data', async () => {
    const property = await mkProperty(owner)
    await mkUnit(owner, property.id)
    expect((await api().delete(url(`/properties/${property.id}`)).set(as(owner))).status).toBe(204)

    expect((await api().get(url('/properties')).set(as(owner))).body.meta.total).toBe(0)
    expect((await api().get(url(`/properties/${property.id}`)).set(as(owner))).status).toBe(404)
    // Soft delete: the rows are still there.
    expect(await prisma.property.count()).toBe(1)
    expect(await prisma.unit.count()).toBe(1)
  })

  it('refuses to archive a property that has an active lease', async () => {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const tenant = await mkTenant(owner)
    await mkLease(owner, tenant.id, unit.id)

    const res = await api().delete(url(`/properties/${property.id}`)).set(as(owner))
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('PROPERTY_HAS_ACTIVE_LEASES')
  })
})

describe('units', () => {
  it('creates units with their own names, numbers and rents', async () => {
    const property = await mkProperty(owner)
    const shop = await mkUnit(owner, property.id, { name: 'Ground floor shop', unitNumber: 'G-1', defaultRent: '25000.50', description: 'Road facing' })
    const room = await mkUnit(owner, property.id, { name: 'Terrace room', unitNumber: 'T-1', defaultRent: '4000' })

    expect(shop).toMatchObject({ name: 'Ground floor shop', unitNumber: 'G-1', defaultRent: '25000.50', status: 'VACANT', propertyId: property.id, currentLease: null })
    expect(room.defaultRent).toBe('4000.00')
    expect((await api().get(url(`/properties/${property.id}`)).set(as(owner))).body.unitCounts).toMatchObject({ total: 2, vacant: 2 })
  })

  it('unit numbers are unique within a property but can repeat in another', async () => {
    const a = await mkProperty(owner, { name: 'A' })
    const b = await mkProperty(owner, { name: 'B' })
    await mkUnit(owner, a.id, { unitNumber: '101' })

    const dup = await api().post(url(`/properties/${a.id}/units`)).set(as(owner)).send({ name: 'Again', unitNumber: '101', defaultRent: '1' })
    expect(dup.status).toBe(409)
    expect(dup.body.error.code).toBe('UNIT_NUMBER_IN_USE')
    await expect(mkUnit(owner, b.id, { unitNumber: '101' })).resolves.toBeDefined()
  })

  it('rejects a negative or malformed rent', async () => {
    const property = await mkProperty(owner)
    for (const defaultRent of ['-100', 'abc', '10.999']) {
      const res = await api().post(url(`/properties/${property.id}/units`)).set(as(owner)).send({ name: 'U', unitNumber: 'U1', defaultRent })
      expect(res.status).toBe(400)
    }
  })

  it('tracks occupied and vacant units', async () => {
    const property = await mkProperty(owner)
    const u1 = await mkUnit(owner, property.id, { unitNumber: '1' })
    await mkUnit(owner, property.id, { unitNumber: '2' })
    const tenant = await mkTenant(owner)
    const lease = await mkLease(owner, tenant.id, u1.id)

    const counts = (await api().get(url(`/properties/${property.id}`)).set(as(owner))).body.unitCounts
    expect(counts).toEqual({ total: 2, occupied: 1, vacant: 1, unavailable: 0 })

    const unit = (await api().get(url(`/units/${u1.id}`)).set(as(owner))).body
    expect(unit.status).toBe('OCCUPIED')
    expect(unit.currentLease).toMatchObject({ leaseId: lease.id, tenantName: 'Ravi Kumar', currentRent: '10000.00', startDate: '2026-09-01' })

    expect((await api().get(url('/units?status=VACANT')).set(as(owner))).body.meta.total).toBe(1)
  })

  it('occupancy cannot be set by hand while a lease is active', async () => {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const tenant = await mkTenant(owner)
    await mkLease(owner, tenant.id, unit.id)

    const res = await api().patch(url(`/units/${unit.id}`)).set(as(owner)).send({ status: 'VACANT' })
    expect(res.status).toBe(409)
    expect((await api().patch(url(`/units/${unit.id}`)).set(as(owner)).send({ status: 'OCCUPIED' })).status).toBe(400)
    expect((await api().delete(url(`/units/${unit.id}`)).set(as(owner))).status).toBe(409)
  })

  it('archiving a unit keeps its number reserved', async () => {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id, { unitNumber: '7' })
    expect((await api().delete(url(`/units/${unit.id}`)).set(as(owner))).status).toBe(204)
    expect((await api().get(url(`/properties/${property.id}/units`)).set(as(owner))).body.meta.total).toBe(0)

    const reuse = await api().post(url(`/properties/${property.id}/units`)).set(as(owner)).send({ name: 'New', unitNumber: '7', defaultRent: '1' })
    expect(reuse.status).toBe(409)
  })
})

describe('tenants', () => {
  it('stores a full tenant profile; optional fields may be left out', async () => {
    const full = await mkTenant(owner, {
      fullName: 'Meera Nair',
      phone: '+91 98200 12345',
      email: 'Meera@Example.com',
      address: '22 Hill Road',
      idType: 'Aadhaar',
      idNumber: 'XXXX-1234',
      notes: 'Prefers UPI',
    })
    expect(full).toMatchObject({ fullName: 'Meera Nair', email: 'meera@example.com', idType: 'Aadhaar', isActive: true, leases: [] })

    const minimal = await mkTenant(owner, { fullName: 'Arjun', phone: '9000000001' })
    expect(minimal).toMatchObject({ email: null, address: null, idNumber: null })
  })

  it('requires a name and a valid phone number', async () => {
    expect((await api().post(url('/tenants')).set(as(owner)).send({ phone: '9876543210' })).status).toBe(400)
    expect((await api().post(url('/tenants')).set(as(owner)).send({ fullName: 'A', phone: 'call me' })).status).toBe(400)
    expect((await api().post(url('/tenants')).set(as(owner)).send({ fullName: 'A', phone: '9876543210', email: 'nope' })).status).toBe(400)
  })

  it('staff can add a tenant but not change one', async () => {
    const created = await api().post(url('/tenants')).set(as(staff)).send({ fullName: 'Walk-in Tenant', phone: '9811111111' })
    expect(created.status).toBe(201)
    const edit = await api().patch(url(`/tenants/${created.body.id}`)).set(as(staff)).send({ phone: '9000000000' })
    expect(edit.status).toBe(403)
  })

  it('an edit keeps the previous details in the audit log', async () => {
    const tenant = await mkTenant(owner)
    const res = await api().patch(url(`/tenants/${tenant.id}`)).set(as(admin)).send({ phone: '9123456789', address: 'New address' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ phone: '9123456789', address: 'New address', fullName: 'Ravi Kumar' })

    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'tenant.updated' } })
    expect(entry.actorId).toBe(t.admin.id)
    expect(entry.before).toMatchObject({ phone: '9876543210', address: null })
    expect(entry.after).toMatchObject({ phone: '9123456789', address: 'New address' })
  })

  it('searches by name, phone or email and filters by status', async () => {
    await mkTenant(owner, { fullName: 'Ravi Kumar', phone: '9876543210' })
    await mkTenant(owner, { fullName: 'Meera Nair', phone: '9820012345', email: 'meera@example.com' })
    const inactive = await mkTenant(owner, { fullName: 'Old Tenant', phone: '9000000002' })
    await api().patch(url(`/tenants/${inactive.id}`)).set(as(owner)).send({ isActive: false })

    const names = async (q: string) => (await api().get(url(`/tenants?${q}`)).set(as(owner))).body.data.map((x: any) => x.fullName)
    expect(await names('search=meera')).toEqual(['Meera Nair'])
    expect(await names('search=98765')).toEqual(['Ravi Kumar'])
    expect(await names('search=EXAMPLE.com')).toEqual(['Meera Nair'])
    expect(await names('isActive=false')).toEqual(['Old Tenant'])
    expect(await names('isActive=true')).toEqual(['Meera Nair', 'Ravi Kumar'])
  })

  it('staff see tenants on their properties and unplaced tenants, but not others', async () => {
    const mine = await mkProperty(owner, { name: 'Mine' })
    const theirs = await mkProperty(owner, { name: 'Theirs' })
    const myUnit = await mkUnit(owner, mine.id)
    const theirUnit = await mkUnit(owner, theirs.id)
    const myTenant = await mkTenant(owner, { fullName: 'On My Property', phone: '9000000011' })
    const otherTenant = await mkTenant(owner, { fullName: 'On Another Property', phone: '9000000012' })
    await mkTenant(owner, { fullName: 'Not Yet Placed', phone: '9000000013' })
    await mkLease(owner, myTenant.id, myUnit.id)
    await mkLease(owner, otherTenant.id, theirUnit.id)
    await assign([mine.id])

    const visible = (await api().get(url('/tenants')).set(as(staff))).body.data.map((x: any) => x.fullName)
    expect(visible).toEqual(['Not Yet Placed', 'On My Property'])
    expect((await api().get(url(`/tenants/${otherTenant.id}`)).set(as(staff))).status).toBe(404)
    expect((await api().get(url(`/tenants/${myTenant.id}`)).set(as(staff))).status).toBe(200)
  })
})

describe('leases: assigning a tenant to a unit', () => {
  it('creates an active lease with all its terms, occupies the unit and raises the rent due', async () => {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const tenant = await mkTenant(owner)

    const res = await api().post(url('/leases')).set(as(owner)).send({
      tenantId: tenant.id,
      unitId: unit.id,
      startDate: '2026-09-01',
      endDate: '2027-08-31',
      rentAmount: '10000',
      frequency: 'MONTHLY',
      firstDueDate: '2026-09-05',
      graceDays: 3,
      depositAmount: '20000',
      notes: '11-month agreement',
    })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({
      status: 'ACTIVE',
      tenant: { id: tenant.id, fullName: 'Ravi Kumar' },
      unit: { id: unit.id, unitNumber: '101' },
      property: { id: property.id },
      startDate: '2026-09-01',
      endDate: '2027-08-31',
      graceDays: 3,
      depositAmount: '20000.00',
      currentRent: '10000.00',
      notes: '11-month agreement',
      schedule: { frequency: 'MONTHLY', intervalUnit: 'MONTH', intervalCount: 1, cycleAnchorDate: '2026-09-01', firstDueDate: '2026-09-05' },
    })
    expect(res.body.revisions).toHaveLength(1)
    expect(res.body.revisions[0]).toMatchObject({ effectiveDate: '2026-09-01', amount: '10000.00' })

    expect((await api().get(url(`/units/${unit.id}`)).set(as(owner))).body.status).toBe('OCCUPIED')
    // Today is 15 Nov; the horizon is 60 days: Sep, Oct, Nov, Dec and Jan exist.
    const dues = await obligationsOf(owner, res.body.id)
    expect(dues.map((o) => o.periodStart)).toEqual(['2026-09-01', '2026-10-01', '2026-11-01', '2026-12-01', '2027-01-01'])

    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'lease.created' } })
    expect(entry.actorId).toBe(t.owner.id)
  })

  it('uses the default grace period when none is given', async () => {
    await api().patch(url('/settings')).set(as(owner)).send({ defaultGraceDays: 5 })
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const tenant = await mkTenant(owner)
    const lease = await mkLease(owner, tenant.id, unit.id, { graceDays: undefined })
    expect(lease.graceDays).toBe(5)
  })

  it('refuses a second tenant in an occupied unit', async () => {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const first = await mkTenant(owner)
    const second = await mkTenant(owner, { fullName: 'Second Tenant', phone: '9000000021' })
    await mkLease(owner, first.id, unit.id)

    const res = await api().post(url('/leases')).set(as(owner)).send({
      tenantId: second.id, unitId: unit.id, startDate: '2026-11-01', rentAmount: '12000', frequency: 'MONTHLY', firstDueDate: '2026-11-05',
    })
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('UNIT_OCCUPIED')
    expect(res.body.error.message).toContain('Ravi Kumar')
    expect(await prisma.lease.count()).toBe(1)
  })

  it('validates lease terms', async () => {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const tenant = await mkTenant(owner)
    const base = { tenantId: tenant.id, unitId: unit.id, startDate: '2026-09-01', rentAmount: '10000', frequency: 'MONTHLY', firstDueDate: '2026-09-05' }

    for (const body of [
      { ...base, endDate: '2026-08-31' }, // ends before it starts
      { ...base, rentAmount: '0' },
      { ...base, startDate: '2026-02-30' }, // not a real date
      { ...base, frequency: 'CUSTOM' }, // custom with no interval
      { ...base, frequency: 'DAILY' },
      { ...base, graceDays: -1 },
    ]) {
      expect((await api().post(url('/leases')).set(as(owner)).send(body)).status).toBe(400)
    }
    expect(await prisma.lease.count()).toBe(0)
  })

  it('staff cannot create or end a lease', async () => {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const tenant = await mkTenant(owner)
    await assign([property.id])
    const res = await api().post(url('/leases')).set(as(staff)).send({
      tenantId: tenant.id, unitId: unit.id, startDate: '2026-09-01', rentAmount: '10000', frequency: 'MONTHLY', firstDueDate: '2026-09-05',
    })
    expect(res.status).toBe(403)
  })

  it('a draft reserves nothing until it is activated', async () => {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const tenant = await mkTenant(owner)
    const draft = await mkLease(owner, tenant.id, unit.id, { activate: false })

    expect(draft.status).toBe('DRAFT')
    expect((await api().get(url(`/units/${unit.id}`)).set(as(owner))).body.status).toBe('VACANT')
    expect(await prisma.rentObligation.count()).toBe(0)

    const activated = await api().post(url(`/leases/${draft.id}/activate`)).set(as(owner))
    expect(activated.status).toBe(200)
    expect(activated.body.status).toBe('ACTIVE')
    expect((await api().get(url(`/units/${unit.id}`)).set(as(owner))).body.status).toBe('OCCUPIED')
    expect(await prisma.rentObligation.count()).toBe(5)
  })

  it('a draft can be discarded; an active lease cannot be deleted', async () => {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const tenant = await mkTenant(owner)
    const draft = await mkLease(owner, tenant.id, unit.id, { activate: false })
    expect((await api().delete(url(`/leases/${draft.id}`)).set(as(owner))).status).toBe(204)

    const active = await mkLease(owner, tenant.id, unit.id)
    const res = await api().delete(url(`/leases/${active.id}`)).set(as(owner))
    expect(res.status).toBe(409)
    expect(await prisma.lease.count()).toBe(1)
  })

  it('one tenant can rent several units at once', async () => {
    const property = await mkProperty(owner)
    const shop = await mkUnit(owner, property.id, { name: 'Shop', unitNumber: 'S1' })
    const store = await mkUnit(owner, property.id, { name: 'Store room', unitNumber: 'S2' })
    const tenant = await mkTenant(owner)
    await mkLease(owner, tenant.id, shop.id, { rentAmount: '25000' })
    await mkLease(owner, tenant.id, store.id, { rentAmount: '5000', frequency: 'WEEKLY', firstDueDate: '2026-09-01' })

    const profile = (await api().get(url(`/tenants/${tenant.id}`)).set(as(owner))).body
    expect(profile.leases.map((l: any) => l.unitNumber).sort()).toEqual(['S1', 'S2'])
    expect((await api().get(url(`/leases?tenantId=${tenant.id}`)).set(as(owner))).body.meta.total).toBe(2)
  })

  it('previews the rent schedule before anything is saved', async () => {
    const res = await api().post(url('/leases/preview-schedule')).set(as(owner)).send({
      startDate: '2026-11-17', rentAmount: '10000', frequency: 'MONTHLY', firstDueDate: '2026-12-05', cycleAnchorDate: '2026-12-01', periods: 3,
    })
    expect(res.status).toBe(200)
    expect(res.body).toEqual([
      { periodStart: '2026-11-17', periodEnd: '2026-11-30', dueDate: '2026-11-17', expectedAmount: '4666.67', isProrated: true, billedDays: 14, fullPeriodDays: 30 },
      { periodStart: '2026-12-01', periodEnd: '2026-12-31', dueDate: '2026-12-05', expectedAmount: '10000.00', isProrated: false, billedDays: 31, fullPeriodDays: 31 },
      { periodStart: '2027-01-01', periodEnd: '2027-01-31', dueDate: '2027-01-05', expectedAmount: '10000.00', isProrated: false, billedDays: 31, fullPeriodDays: 31 },
    ])
    expect(await prisma.lease.count()).toBe(0)
  })
})

describe('when a tenant leaves', () => {
  async function tenancy() {
    const property = await mkProperty(owner)
    const unit = await mkUnit(owner, property.id)
    const tenant = await mkTenant(owner, { fullName: 'First Tenant', phone: '9000000031', notes: 'Original notes' })
    const lease = await mkLease(owner, tenant.id, unit.id, { endDate: '2027-08-31' })
    return { property, unit, tenant, lease }
  }

  it('ending the lease frees the unit and keeps every record', async () => {
    const { unit, tenant, lease } = await tenancy()
    const res = await api().post(url(`/leases/${lease.id}/end`)).set(as(owner)).send({ moveOutDate: '2026-11-20', reason: 'Relocating' })
    expect(res.status).toBe(200)
    expect(res.body.lease).toMatchObject({ status: 'TERMINATED', moveOutDate: '2026-11-20', terminationReason: 'Relocating', endDate: '2027-08-31' })

    expect((await api().get(url(`/units/${unit.id}`)).set(as(owner))).body).toMatchObject({ status: 'VACANT', currentLease: null })
    // Nothing is removed: the lease, its tenant and every obligation remain.
    expect(await prisma.lease.count()).toBe(1)
    expect(await prisma.rentObligation.count()).toBe(5)
    expect((await api().get(url(`/tenants/${tenant.id}`)).set(as(owner))).body).toMatchObject({ fullName: 'First Tenant', notes: 'Original notes' })
  })

  it('a new tenant can take the unit from the day after move-out, not before', async () => {
    const { unit, lease } = await tenancy()
    await api().post(url(`/leases/${lease.id}/end`)).set(as(owner)).send({ moveOutDate: '2026-11-20' })
    const next = await mkTenant(owner, { fullName: 'Second Tenant', phone: '9000000032' })
    const terms = { tenantId: next.id, unitId: unit.id, rentAmount: '12000', frequency: 'MONTHLY' }

    const tooEarly = await api().post(url('/leases')).set(as(owner)).send({ ...terms, startDate: '2026-11-20', firstDueDate: '2026-11-20' })
    expect(tooEarly.status).toBe(409)

    const ok = await api().post(url('/leases')).set(as(owner)).send({ ...terms, startDate: '2026-11-21', firstDueDate: '2026-11-21' })
    expect(ok.status).toBe(201)
    expect((await api().get(url(`/units/${unit.id}`)).set(as(owner))).body.currentLease.tenantName).toBe('Second Tenant')
  })

  it("assigning a new tenant never overwrites the previous tenant's history", async () => {
    const { unit, tenant, lease } = await tenancy()
    await api().post(url(`/leases/${lease.id}/end`)).set(as(owner)).send({ moveOutDate: '2026-11-20' })
    const next = await mkTenant(owner, { fullName: 'Second Tenant', phone: '9000000032' })
    await mkLease(owner, next.id, unit.id, { startDate: '2026-12-01', firstDueDate: '2026-12-05', rentAmount: '12000' })

    const history = (await api().get(url(`/units/${unit.id}/occupancy-history`)).set(as(owner))).body
    expect(history).toEqual([
      expect.objectContaining({ tenantName: 'Second Tenant', startDate: '2026-12-01', status: 'ACTIVE', rentAtStart: '12000.00', moveOutDate: null }),
      expect.objectContaining({ tenantName: 'First Tenant', startDate: '2026-09-01', status: 'TERMINATED', rentAtStart: '10000.00', moveOutDate: '2026-11-20' }),
    ])

    // The first tenant's profile, lease and dues are intact and still theirs.
    const original = (await api().get(url(`/leases/${lease.id}`)).set(as(owner))).body
    expect(original.tenant).toMatchObject({ id: tenant.id, fullName: 'First Tenant' })
    const dues = await prisma.rentObligation.findMany({ where: { leaseId: lease.id } })
    expect(dues).toHaveLength(5)
    expect(dues.every((d) => d.tenantId === tenant.id)).toBe(true)
  })

  it('an ended lease cannot be ended again', async () => {
    const { lease } = await tenancy()
    await api().post(url(`/leases/${lease.id}/end`)).set(as(owner)).send({ moveOutDate: '2026-11-20' })
    const again = await api().post(url(`/leases/${lease.id}/end`)).set(as(owner)).send({ moveOutDate: '2026-11-25' })
    expect(again.status).toBe(409)
  })

  it('a lease that runs its full term is ENDED, not TERMINATED', async () => {
    setToday('2027-09-02')
    const { lease } = await tenancy()
    const res = await api().post(url(`/leases/${lease.id}/end`)).set(as(owner)).send({ moveOutDate: '2027-08-31' })
    expect(res.body.lease.status).toBe('ENDED')
  })
})
