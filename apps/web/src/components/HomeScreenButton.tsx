import { Plus, Share, SquarePlus } from 'lucide-react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, Modal } from './ui'

// iPadOS can request desktop sites. iOS installs web apps through the Share menu.
function isAppleMobileBrowser() {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const installed = ('standalone' in navigator && navigator.standalone) ||
    window.matchMedia?.('(display-mode: standalone)').matches
  return ios && !installed
}

export function HomeScreenButton({ menu = false }: { menu?: boolean }) {
  const [open, setOpen] = useState(false)
  if (!isAppleMobileBrowser()) return null
  const chrome = /CriOS\//.test(navigator.userAgent)

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        className={menu
          ? 'flex min-h-11 w-full items-center gap-3 border-t border-white/15 px-3 text-sm font-medium text-white hover:bg-white/10'
          : 'mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded text-sm font-semibold text-brand hover:bg-brand-wash'}
        onClick={() => setOpen(true)}
      >
        <SquarePlus size={18} aria-hidden />
        Add to Home Screen
      </button>
      {open && createPortal(
        <Modal title="Add to Home Screen" onClose={() => setOpen(false)}>
          <div className="flex items-center gap-3">
            <img src="/rent-register-180.png" width={52} height={52} alt="" className="rounded-xl" />
            <div>
              <p className="font-semibold">Rent Register</p>
              <p className="text-sm text-ink-2">Open the register directly from your Home Screen.</p>
            </div>
          </div>
          <ol className="my-4 divide-y divide-rule border-y border-rule">
            <li className="flex items-center gap-3 py-3">
              <Share size={21} className="shrink-0 text-brand" aria-hidden />
              <span>{chrome
                ? <>In Chrome, tap <strong>Share</strong> to the right of the address bar.</>
                : <>In Safari, tap <strong>Share</strong>. If hidden, open the page menu first.</>}</span>
            </li>
            <li className="flex items-center gap-3 py-3">
              <SquarePlus size={21} className="shrink-0 text-brand" aria-hidden />
              <span>Scroll down and tap <strong>Add to Home Screen</strong>.</span>
            </li>
            <li className="flex items-center gap-3 py-3">
              <Plus size={21} className="shrink-0 text-brand" aria-hidden />
              <span>Turn on <strong>Open as Web App</strong> if shown, then tap <strong>Add</strong>.</span>
            </li>
          </ol>
          <p className="mb-4 text-sm text-ink-2">
            {chrome
              ? 'If the option is missing, open this site in Safari and tap Share.'
              : 'If the option is missing, tap Edit Actions at the bottom of the Share menu.'}
          </p>
          <div className="pb-[env(safe-area-inset-bottom)]">
            <Button data-autofocus variant="primary" className="min-h-11 w-full" onClick={() => setOpen(false)}>Got it</Button>
          </div>
        </Modal>,
        document.body,
      )}
    </>
  )
}
