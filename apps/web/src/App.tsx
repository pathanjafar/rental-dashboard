import type { Permission, Settings as AppSettings } from '@rental/shared'
import {
  BarChart3,
  Building2,
  ClipboardList,
  FileText,
  History,
  Banknote,
  LayoutDashboard,
  LogOut,
  Menu,
  Plus,
  Receipt,
  ScrollText,
  Settings,
  UserCog,
  Users,
  Wallet,
  X,
} from 'lucide-react'
import { Suspense, lazy, useState, type ReactNode } from 'react'
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router'
import { HomeScreenButton } from './components/HomeScreenButton'
import { PaymentDialog } from './components/PaymentDialog'
import { LoadingRows, cx } from './components/ui'
import { useAuth } from './lib/auth'
import { ROLE_LABELS, setDisplayCurrency } from './lib/format'
import { useGet } from './lib/hooks'
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })))
const AuditPage = lazy(() => import('./pages/AuditPage').then((m) => ({ default: m.AuditPage })))
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })))
const ExpensesPage = lazy(() => import('./pages/ExpensesPage').then((m) => ({ default: m.ExpensesPage })))
const LeaseDetailPage = lazy(() => import('./pages/LeaseDetailPage').then((m) => ({ default: m.LeaseDetailPage })))
const LeaseNewPage = lazy(() => import('./pages/LeaseNewPage').then((m) => ({ default: m.LeaseNewPage })))
const LeasesPage = lazy(() => import('./pages/LeasesPage').then((m) => ({ default: m.LeasesPage })))
import { LoginPage } from './pages/LoginPage'
const PaymentsPage = lazy(() => import('./pages/PaymentsPage').then((m) => ({ default: m.PaymentsPage })))
const PropertiesPage = lazy(() => import('./pages/PropertiesPage').then((m) => ({ default: m.PropertiesPage })))
const PropertyDetailPage = lazy(() => import('./pages/PropertyDetailPage').then((m) => ({ default: m.PropertyDetailPage })))
const RentPage = lazy(() => import('./pages/RentPage').then((m) => ({ default: m.RentPage })))
const ReportsPage = lazy(() => import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage })))
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })))
const TenantDetailPage = lazy(() => import('./pages/TenantDetailPage').then((m) => ({ default: m.TenantDetailPage })))
const TenantsPage = lazy(() => import('./pages/TenantsPage').then((m) => ({ default: m.TenantsPage })))
const UsersPage = lazy(() => import('./pages/UsersPage').then((m) => ({ default: m.UsersPage })))

interface NavItem {
  to: string
  label: string
  icon: ReactNode
  permission?: Permission
}

/** In three groups: the daily round, the records behind it, and looking back or administering. */
const NAV_GROUPS: NavItem[][] = [
  [
    { to: '/', label: 'Overview', icon: <LayoutDashboard size={18} aria-hidden /> },
    { to: '/rent', label: 'Rent due', icon: <ClipboardList size={18} aria-hidden />, permission: 'obligations.view' },
    { to: '/payments', label: 'Payments', icon: <Banknote size={18} aria-hidden />, permission: 'payments.view' },
  ],
  [
    { to: '/tenants', label: 'Tenants', icon: <Users size={18} aria-hidden />, permission: 'tenants.view' },
    { to: '/properties', label: 'Properties', icon: <Building2 size={18} aria-hidden />, permission: 'properties.view' },
    { to: '/leases', label: 'Leases', icon: <ScrollText size={18} aria-hidden />, permission: 'leases.view' },
    { to: '/expenses', label: 'Expenses', icon: <Receipt size={18} aria-hidden />, permission: 'expenses.view' },
  ],
  [
    { to: '/analytics', label: 'Payment behaviour', icon: <BarChart3 size={18} aria-hidden />, permission: 'analytics.view' },
    { to: '/reports', label: 'Reports', icon: <FileText size={18} aria-hidden />, permission: 'reports.view' },
    { to: '/users', label: 'Staff', icon: <UserCog size={18} aria-hidden />, permission: 'users.manage' },
    { to: '/audit', label: 'Audit log', icon: <History size={18} aria-hidden />, permission: 'audit.view' },
    { to: '/settings', label: 'Settings', icon: <Settings size={18} aria-hidden /> },
  ],
]

const MOBILE_TABS = ['/', '/rent', '/tenants']

function NavList({ groups, onNavigate }: { groups: NavItem[][]; onNavigate?: () => void }) {
  return (
    <div className="divide-y divide-white/15">
      {groups.map((items) => (
        <ul key={items[0]?.to} className="space-y-0.5 py-2.5 first:pt-0">
          {items.map((item) => (
            <li key={item.to}>
              <NavLink
                to={item.to}
                end={item.to === '/'}
                {...(onNavigate ? { onClick: onNavigate } : {})}
                className={({ isActive }) =>
                  cx(
                    // The open page is an index tab: cut from the same paper as the page beside it.
                    'flex items-center gap-3 rounded-l px-3 py-2 text-[15px] leading-tight font-medium',
                    isActive ? 'bg-plane text-brand-strong' : 'text-white/80 hover:bg-white/10 hover:text-white',
                  )
                }
              >
                {item.icon}
                {item.label}
              </NavLink>
            </li>
          ))}
        </ul>
      ))}
    </div>
  )
}

function Shell({ children }: { children: ReactNode }) {
  const { session, can, logout } = useAuth()
  // Settings decide how every amount is shown, so they load before any page does.
  const settings = useGet<AppSettings>('/settings')
  if (settings.data) setDisplayCurrency(settings.data.currency)
  const [paying, setPaying] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const groups = NAV_GROUPS.map((items) => items.filter((item) => !item.permission || can(item.permission))).filter((items) => items.length > 0)
  const tabs = groups.flat().filter((item) => MOBILE_TABS.includes(item.to))
  const canPay = can('payments.record')

  const account = (
    <div className="border-t border-white/15 px-3 pt-3">
      <p className="truncate text-sm font-medium text-white">{session?.user.name}</p>
      <p className="truncate text-[13px] text-white/65">{session ? ROLE_LABELS[session.user.role] : ''}</p>
      <button type="button" onClick={() => void logout()} className="mt-2 inline-flex items-center gap-2 rounded px-1 py-1 text-[13px] text-white/75 hover:text-white">
        <LogOut size={15} aria-hidden />
        Sign out
      </button>
    </div>
  )

  return (
    <div className="min-h-dvh lg:pl-60">
      {/* Desktop: a fixed register spine down the left. */}
      <aside className="fixed inset-y-0 left-0 hidden w-60 flex-col bg-brand py-4 lg:flex">
        <div className="mb-4 flex items-center gap-2 px-5">
          <Wallet size={20} className="text-white" aria-hidden />
          <span className="figure text-[23px] leading-none font-bold text-white">Rent Register</span>
        </div>
        {canPay && (
          <div className="mb-3 px-3">
            <button
              type="button"
              onClick={() => setPaying(true)}
              className="flex h-10 w-full items-center justify-center gap-1.5 rounded bg-white text-sm font-semibold text-brand hover:bg-brand-wash"
            >
              <Plus size={17} aria-hidden />
              Record payment
            </button>
          </div>
        )}
        <nav className="flex-1 overflow-y-auto pl-3" aria-label="Main">
          <NavList groups={groups} />
        </nav>
        {account}
      </aside>

      {/* Phone: a slim title bar, and the frequent destinations along the bottom. */}
      <header className="sticky top-0 z-30 flex h-[calc(3rem+env(safe-area-inset-top))] items-center justify-between bg-brand px-4 pt-[env(safe-area-inset-top)] lg:hidden">
        <span className="figure flex items-center gap-2 text-xl leading-none font-bold text-white">
          <Wallet size={18} aria-hidden />
          Rent Register
        </span>
        <button type="button" onClick={() => setMenuOpen(true)} aria-label="Open menu" className="rounded p-1.5 text-white">
          <Menu size={22} aria-hidden />
        </button>
      </header>

      {menuOpen && (
        <div className="fixed inset-0 z-40 bg-ink/50 lg:hidden" onClick={() => setMenuOpen(false)}>
          <div className="dialog-in ml-auto flex h-full w-72 max-w-[85vw] flex-col bg-brand pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between px-4">
              <span className="font-semibold text-white">Menu</span>
              <button type="button" onClick={() => setMenuOpen(false)} aria-label="Close menu" className="rounded p-1 text-white">
                <X size={20} aria-hidden />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto pl-3" aria-label="Main">
              <NavList groups={groups} onNavigate={() => setMenuOpen(false)} />
            </nav>
            <HomeScreenButton menu />
            {account}
          </div>
        </div>
      )}

      {/* Keyed by currency: changing it in Settings redraws every figure at once. */}
      <main key={settings.data?.currency ?? 'loading'} className="mx-auto max-w-[1180px] px-4 pt-5 pb-28 lg:px-8 lg:pt-7 lg:pb-12">
        {settings.data ? children : <LoadingRows rows={6} />}
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 items-end border-t border-rule bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden" aria-label="Quick">
        {tabs.slice(0, 2).map((item) => (
          <MobileTab key={item.to} item={item} />
        ))}
        <div className="flex justify-center">
          {canPay && (
            <button
              type="button"
              onClick={() => setPaying(true)}
              aria-label="Record payment"
              className="-mt-5 flex h-14 w-14 items-center justify-center rounded-full bg-brand text-white shadow-lg ring-4 ring-surface"
            >
              <Plus size={26} aria-hidden />
            </button>
          )}
        </div>
        {tabs.slice(2, 3).map((item) => (
          <MobileTab key={item.to} item={item} />
        ))}
        <button type="button" onClick={() => setMenuOpen(true)} className="flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-ink-3">
          <Menu size={20} aria-hidden />
          More
        </button>
      </nav>

      {paying && <PaymentDialog onClose={() => setPaying(false)} />}
    </div>
  )
}

function MobileTab({ item }: { item: NavItem }) {
  return (
    <NavLink to={item.to} end={item.to === '/'} className={({ isActive }) => cx('flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium', isActive ? 'text-brand' : 'text-ink-3')}>
      {item.icon}
      {item.label}
    </NavLink>
  )
}

/** Shows a page only to those allowed. The API refuses the data either way; this just avoids a dead screen. */
function Guard({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { can } = useAuth()
  if (!can(permission)) {
    return (
      <div className="py-16 text-center">
        <p className="font-medium">You do not have access to this page</p>
        <p className="mt-1 text-sm text-ink-2">Ask the owner if you need it.</p>
      </div>
    )
  }
  return <>{children}</>
}

export function App() {
  const { status } = useAuth()
  const location = useLocation()

  if (status === 'loading') {
    return (
      <div className="flex min-h-dvh items-center justify-center text-sm text-ink-3" aria-busy="true">
        Opening the register…
      </div>
    )
  }
  if (status === 'signed-out') return <LoginPage />

  return (
    <Shell>
      <Suspense fallback={<LoadingRows rows={6} />}>
      <Routes location={location}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/rent" element={<Guard permission="obligations.view"><RentPage /></Guard>} />
        <Route path="/payments" element={<Guard permission="payments.view"><PaymentsPage /></Guard>} />
        <Route path="/tenants" element={<Guard permission="tenants.view"><TenantsPage /></Guard>} />
        <Route path="/tenants/:id" element={<Guard permission="tenants.view"><TenantDetailPage /></Guard>} />
        <Route path="/properties" element={<Guard permission="properties.view"><PropertiesPage /></Guard>} />
        <Route path="/properties/:id" element={<Guard permission="properties.view"><PropertyDetailPage /></Guard>} />
        <Route path="/leases" element={<Guard permission="leases.view"><LeasesPage /></Guard>} />
        <Route path="/leases/new" element={<Guard permission="leases.manage"><LeaseNewPage /></Guard>} />
        <Route path="/leases/:id" element={<Guard permission="leases.view"><LeaseDetailPage /></Guard>} />
        <Route path="/expenses" element={<Guard permission="expenses.view"><ExpensesPage /></Guard>} />
        <Route path="/analytics" element={<Guard permission="analytics.view"><AnalyticsPage /></Guard>} />
        <Route path="/reports" element={<Guard permission="reports.view"><ReportsPage /></Guard>} />
        <Route path="/users" element={<Guard permission="users.manage"><UsersPage /></Guard>} />
        <Route path="/audit" element={<Guard permission="audit.view"><AuditPage /></Guard>} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </Shell>
  )
}
