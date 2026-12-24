import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { ToastProvider } from '../src/components/ui'
import { LeaseNewPage } from '../src/pages/LeaseNewPage'

const tenantId = 'a2ffd743-b922-4e4a-808e-f26123456789'
const unitId = 'b1234567-abcd-4e4a-808e-f26123456789'
const unit = { id: unitId, name: 'Flat 101', propertyName: 'Garden Court', status: 'VACANT', defaultRent: '10000.00' }

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function openLease(search = '', secondPage = false) {
  const create = vi.fn()
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const url = new URL(path, 'https://example.test')
    switch (url.pathname) {
      case '/api/v1/tenants':
        return Response.json({ data: [{ id: tenantId, fullName: 'Mira Shah', phone: '0000000000' }], meta: { totalPages: 1 } })
      case '/api/v1/units': {
        const firstPage = secondPage && url.searchParams.get('page') !== '2'
        return Response.json({
          data: firstPage ? [{ ...unit, id: tenantId, name: 'Other unit' }] : [unit],
          meta: { totalPages: secondPage ? 2 : 1 },
        })
      }
      case '/api/v1/settings':
        return Response.json({ defaultGraceDays: 3 })
      case '/api/v1/leases/preview-schedule':
        return Response.json([])
      case '/api/v1/leases':
        create(JSON.parse(String(init.body)))
        return Response.json({ id: 'new-lease' })
      default:
        throw new Error(path)
    }
  })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/leases/new' + search]}>
        <ToastProvider><LeaseNewPage /></ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return create
}

it('prompts for the missing selection and submits once after it is corrected', async () => {
  const create = openLease()
  await screen.findByRole('option', { name: 'Garden Court: Flat 101' })
  const save = screen.getByRole('button', { name: 'Create lease' })
  const tenant = screen.getByLabelText('Tenant')
  const unitSelect = screen.getByLabelText('Unit')
  fireEvent.change(screen.getByLabelText(/Rent per period/), { target: { value: '10000' } })
  fireEvent.click(save)
  expect(screen.queryByText(/Invalid UUID/)).toBeNull()
  expect(screen.getByText('Choose a tenant for this lease.')).toBeTruthy()
  expect(document.activeElement).toBe(tenant)
  fireEvent.change(tenant, { target: { value: tenantId } })
  fireEvent.click(save)
  expect(screen.getByRole('alert').textContent).toBe('Choose a unit for this lease.')
  expect(document.activeElement).toBe(unitSelect)
  expect(create).not.toHaveBeenCalled()
  fireEvent.change(unitSelect, { target: { value: unitId } })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(save)
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ tenantId, unitId, activate: true }))
})

it('loads preselected units beyond the first page and keeps draft validation', async () => {
  const create = openLease(`?unitId=${unitId}&tenantId=stale`, true)
  await screen.findByRole('option', { name: 'Garden Court: Flat 101' })
  await screen.findByDisplayValue('10000')
  fireEvent.click(screen.getByLabelText(/Save as a draft/))
  const save = screen.getByRole('button', { name: 'Save draft' })
  fireEvent.click(save)
  expect(screen.getByRole('alert').textContent).toBe('Choose a tenant for this lease.')
  expect(create).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Tenant'), { target: { value: tenantId } })
  fireEvent.click(save)
  await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ tenantId, unitId, activate: false })))
})
