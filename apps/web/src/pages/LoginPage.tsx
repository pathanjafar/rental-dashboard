import { loginSchema } from '@rental/shared'
import { Wallet } from 'lucide-react'
import type { FormEvent } from 'react'
import { HomeScreenButton } from '../components/HomeScreenButton'
import { Banner, Button, Field, Input } from '../components/ui'
import { useAuth } from '../lib/auth'
import { useForm } from '../lib/hooks'

export function LoginPage() {
  const { login } = useAuth()
  const form = useForm({ email: '', password: '' })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = form.validate(loginSchema)
    if (!input) return
    void form.run(() => login(input.email, input.password))
  }

  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      {/* The cover of the register. */}
      <div className="hidden flex-col justify-between bg-brand p-10 text-white lg:flex">
        <span className="flex items-center gap-2 text-lg font-semibold">
          <Wallet size={22} aria-hidden />
          Rent Register
        </span>
        <div>
          <p className="max-w-md text-[40px] leading-[1.1] font-semibold tracking-tight">Every rupee of rent, entered once and never lost.</p>
          <p className="mt-4 max-w-sm text-white/75">Properties, tenants, dues, payments and expenses in one set of books for you and your staff.</p>
        </div>
        <p className="text-[13px] text-white/55">Private system. Access is by invitation of the owner.</p>
      </div>

      <div className="flex items-center justify-center px-5 py-10">
        <form onSubmit={submit} className="w-full max-w-sm" noValidate>
          <span className="mb-8 flex items-center gap-2 font-semibold text-brand lg:hidden">
            <Wallet size={20} aria-hidden />
            Rent Register
          </span>
          <h1 className="text-[26px] font-semibold tracking-tight">Sign in</h1>
          <p className="mt-1 mb-6 text-sm text-ink-2">Use the email and password the owner gave you.</p>

          <div className="space-y-4">
            <Field label="Email" error={form.errors.email}>
              {(id) => <Input id={id} type="email" autoComplete="username" autoFocus {...form.bind('email')} />}
            </Field>
            <Field label="Password" error={form.errors.password}>
              {(id) => <Input id={id} type="password" autoComplete="current-password" {...form.bind('password')} />}
            </Field>
            {form.formError && <Banner tone="critical">{form.formError}</Banner>}
            <Button type="submit" variant="primary" busy={form.busy} className="w-full">
              Sign in
            </Button>
          </div>
          <HomeScreenButton />
        </form>
      </div>
    </div>
  )
}
