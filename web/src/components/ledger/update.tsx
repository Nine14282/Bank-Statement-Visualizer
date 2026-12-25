import { useState } from 'react'
import { CircleAlert, CircleArrowUp, Loader2 } from 'lucide-react'
import { installUpdate, setAutoUpdate, useUpdate } from '@/lib/update'
import { APP, cn } from '@/lib/utils'

// Top bar: only there once a new version is downloaded. One press restarts into it.
export function UpdatePill() {
  const { update: u } = useUpdate()
  if (u?.state !== 'ready') return null
  return (
    <button type="button" onClick={installUpdate} aria-label={`Update ready: restart to version ${u.latest}`} title={`Version ${u.latest}: restart to update`} data-od-id="update-ready"
      className="enter inline-flex h-11 items-center gap-2 rounded-full bg-brand px-3 text-sm font-medium text-white shadow-[0_8px_20px_-8px_var(--brand)] transition hover:brightness-110 active:scale-95 xl:px-4">
      <CircleArrowUp className="size-[18px]" /><span className="hidden xl:inline">Update</span>
    </button>
  )
}

// Over the dashboard, bottom right: the one question about automatic updates (once, never during the first setup), or why
// an update didn't go through.
export function UpdateNotice() {
  const { update: u, problem } = useUpdate()
  const [closed, setClosed] = useState(false)
  const failed = problem || (u?.failed ? `The update wasn't installed, so this is still the version you had. You can try again. (${u.failed})` : '')
  if (closed || !u || !(failed || u.ask)) return null
  // The buttons go away with the notice: focus moves to Settings, where the choice can be changed.
  const answer = (on: boolean) => { document.querySelector<HTMLElement>('[data-od-id="settings"]')?.focus({ preventScroll: true }); setAutoUpdate(on) }
  const button = 'inline-flex items-center rounded-full border px-4 py-2 text-sm transition hover:bg-muted active:scale-95'
  return (
    <section role={failed ? 'alert' : 'region'} aria-label="App updates" data-od-id="update-notice"
      className="enter fixed inset-x-4 bottom-30 z-40 rounded-2xl border bg-card p-4 text-sm shadow-lg sm:left-auto sm:w-96 md:bottom-6">
      {failed ? (
        <>
          <p className="flex items-start gap-2"><CircleAlert className="mt-0.5 size-4 shrink-0 text-neg" /><span className="min-w-0 break-words">{failed}</span></p>
          <button type="button" className={cn(button, 'mt-3')} onClick={() => setClosed(true)}>OK</button>
        </>
      ) : (
        <>
          <p className="font-medium">Check for new versions automatically?</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Asks GitHub when the app opens, and downloads a new version. GitHub sees your internet address, never your
            statements. Nothing installs until you say so. You can change this in Settings.
          </p>
          <div className="mt-3 flex gap-2">
            <button type="button" className={cn(button, 'border-transparent bg-brand text-white hover:bg-brand hover:brightness-110')} onClick={() => answer(true)}>Yes</button>
            <button type="button" className={button} onClick={() => answer(false)}>No thanks</button>
          </div>
        </>
      )}
    </section>
  )
}

// Over everything while the app closes to install: there is nothing to go back to.
export function Updating() {
  const { installing } = useUpdate()
  if (!installing) return null
  return (
    <div role="status" className="fixed inset-0 z-[70] grid place-items-center bg-background px-6 text-center" data-od-id="updating">
      <div className="max-w-sm space-y-2">
        <Loader2 className="mx-auto size-8 animate-spin text-brand" />
        <h1 className="text-2xl font-normal tracking-tight">Updating</h1>
        <p className="text-sm text-muted-foreground">
          {APP ? 'Statement Visualizer closes now and opens again by itself.' : 'Statement Visualizer opens again in a new tab by itself. You can close this one.'}
          {' '}This can take a minute or two.
        </p>
      </div>
    </div>
  )
}
