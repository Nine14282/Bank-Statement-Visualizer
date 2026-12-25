import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft, ArrowRight, Check, CircleAlert, Eye, EyeOff, FileText, FolderOpen, GitMerge, LayoutDashboard, Loader2, LockKeyhole,
  Mail, Plus, ShieldCheck, Sparkles, Trash2, Upload, type LucideIcon,
} from 'lucide-react'
import { useRemoval } from '@/components/ledger/plan'
import { BankLogo, Segmented } from '@/components/ledger/widgets'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { api, type Api } from '@/lib/api'
import { bankName } from '@/lib/banks'
import { TX, baht, signed } from '@/lib/ledger'
import { expectedFor, newId, type PlanItem } from '@/lib/plan'
import { busy as updating, checkForUpdate, installUpdate, setAutoUpdate, useUpdate } from '@/lib/update'
import { APP, HOSTED, OPEN_APP, cn, park } from '@/lib/utils'

// Setup: the app's first run (App.tsx, mode="setup", in the window or the browser app at ?web), or the browser's setup
// page alone (/?setup, welcome.py --setup).
// Add statements (mode="add") is the short version over the dashboard: no welcome or spending steps, and
// finishing leaves the saved expected spending alone.
// Settings (mode="settings", the gear) is one page in the same frame: the app's own settings, no steps and no build.
// One screen per step, no page scroll. The server already swapped its one-time link token for an HttpOnly cookie
// (sent automatically); every call adds the X-Setup header, which other sites can't send without a CORS preflight.
const SETUP_STEPS = ['Welcome', 'Statements', 'Passwords', 'Spending', 'Finish'] as const
const ADD_STEPS = ['Statements', 'Passwords', 'Finish'] as const
type Step = (typeof SETUP_STEPS)[number] | 'Settings'

type Progress = { stage: string; done: number; total: number }   // /api/progress: what the build is doing
type BankRow = { id: string; name: string; saved: boolean }
type FileRow = { name: string; bank: string | null; locked: boolean; ok: boolean; uploaded: boolean }
// gmail: the Google keys are set; google: the Gmail settings (the secret only as saved or not); folder: the data folder
type Google = { id: string; secret: boolean; project: string; topic: string; subscription: string }
type State = { banks: BankRow[]; files: FileRow[]; plan: PlanItem[]; gmail: boolean; google: Google; folder: string; entries: Entry[] }
type Entry = { date: string; amount: string; desc: string; cat: string; bank: string }   // a hand-typed transaction


const primary = 'inline-flex items-center justify-center gap-2 rounded-full bg-brand px-5 py-2.5 text-sm font-medium text-white shadow-[0_8px_20px_-8px_var(--brand)] transition hover:brightness-110 active:scale-95 disabled:pointer-events-none disabled:opacity-40 disabled:shadow-none'
const ghost = 'inline-flex items-center justify-center gap-2 rounded-full border px-4 py-2.5 text-sm transition hover:bg-muted active:scale-95 disabled:opacity-40 aria-disabled:opacity-40'
const trash = 'grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-neg pointer-coarse:size-11'

// mode: App.tsx says which; none = the browser's setup page. onClose: add and settings, which open over the dashboard.
export function Wizard({ mode, onClose }: {
  mode?: 'setup' | 'add' | 'settings'; onClose?: () => void
}) {
  const add = mode === 'add'
  const settings = mode === 'settings'
  const steps: readonly Step[] = add ? ADD_STEPS : settings ? ['Settings'] : SETUP_STEPS
  const [step, setStep] = useState(0)
  const [way, setWay] = useState(0)   // the last move: 1 next, -1 back, 0 none yet
  const [st, setSt] = useState<State | null>(null)
  const [error, setError] = useState('')
  const [plan, setPlan] = useState<PlanItem[]>([])
  const [result, setResult] = useState<{ ok: boolean; log?: string; dashboard?: string } | null>(null)
  const [building, setBuilding] = useState(false)
  const [wiped, setWiped] = useState(false)   // Delete all my data went through
  const [progress, setProgress] = useState<Progress>({ stage: 'start', done: 0, total: 0 })

  const refresh = useCallback(() => api('/api/state').then((s: State) => setSt(s)).catch((e) => setError(e.message)), [setError])
  useEffect(() => {
    api('/api/state').then((s: State) => { setSt(s); setPlan(s.plan ?? []) }).catch((e) => setError(e.message))
  }, [])

  const files = st?.files ?? []
  const lockedBanks = [...new Set(files.filter((f) => f.locked && f.bank).map((f) => f.bank!))]
  const [uploading, setUploading] = useState(0)
  const name = steps[step]
  // A bank is only needed to route a password: an unrecognised file that opens without one (e.g. a non-statement
  // PDF from a statement email) doesn't block, and the build just reads nothing from it.
  const canNext = name === 'Statements' ? files.length > 0 && files.every((f) => f.bank || f.ok) && !uploading
    : name === 'Passwords' ? files.every((f) => f.ok) : true
  const hint = name === 'Statements' ? (!files.length ? 'Add at least one statement to continue' : files.some((f) => !f.bank && !f.ok) ? 'Pick the bank for each locked file' : '')
    : name === 'Passwords' ? (files.some((f) => !f.ok) ? 'Unlock every bank to continue' : '')
    : name === 'Spending' ? 'Optional: you can skip this' : ''

  const go = (d: number) => { setError(''); setResult(null); setStep((s) => s + d); setWay(d) }   // a failed build's log doesn't outlive the fix
  // Esc goes back to the dashboard, like the Dashboard button (only over it: onClose). Not while files upload or the
  // update builds, nor after it worked (the page reloads by itself then). A popover or menu closes first: Base UI stops
  // its Esc before it reaches the window.
  const closable = !!onClose && !building && !uploading && !result?.ok && !wiped
  // Typed but not saved (a step's form says what, useDraft): leaving that step, or the page, asks first.
  const [draft, setDraft] = useState('')
  const [asking, setAsking] = useState<{ what: string; go: () => void } | null>(null)
  const leave = (then: () => void) => {
    if (draft) setAsking({ what: draft, go: then })
    else then()
  }
  useEffect(() => {
    if (!closable) return
    // Not from a text field: Esc there belongs to the field (a datalist, autofill), and what was typed would be lost.
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented && !(e.target as HTMLElement | null)?.closest?.('input, textarea, select')) {
        if (asking) setAsking(null)
        else leave(onClose!)
      }
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  })
  const finish = async () => {
    setBuilding(true)
    setResult(null)
    setProgress({ stage: 'start', done: 0, total: 0 })
    // The build answers only when it's done; meanwhile ask what it's doing, for the loader.
    const poll = setInterval(() => api('/api/progress').then((p: Progress) => p.stage && setProgress(p)).catch(() => {}), 300)
    try {
      const r = await api('/api/finish', add ? {} : { plan })
      clearInterval(poll)
      if (HOSTED && r.ok) {
        // The app: the loader lands on "Done", this page's content fades to its bare background, and the page reloads
        // for the new data (it's baked into the page), which then plays the dashboard's entrance.
        setProgress({ stage: 'done', done: 0, total: 0 })
        setTimeout(() => {
          for (const c of document.querySelector('[data-od-id="setup-wizard"]')?.children ?? [])
            c.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, easing: 'ease-out', fill: 'forwards' })
          // by the clock, not the animations' `finished` (a cancelled one never resolves): nothing can keep it here
          setTimeout(() => location.replace(APP ? '?app' : '?web'), 420)
        }, 900)
        return
      }
      setResult(r)
    }
    catch (e) { setResult({ ok: false, log: (e as Error).message }) }
    clearInterval(poll)
    setBuilding(false)
  }

  const body: ReactNode = {
    Welcome: null,   // the full-screen Hero, rendered below
    Statements: <Statements key="s" add={add} api={api} st={st} refresh={refresh} onError={setError} onDraft={setDraft} onBusy={(d) => setUploading((n) => Math.max(0, n + d))} />,
    Passwords: <Passwords key="p" api={api} st={st} banks={lockedBanks} refresh={refresh} />,
    Spending: <Spending key="e" plan={plan} setPlan={setPlan} onDraft={setDraft} />,
    Finish: <Finish key="f" add={add} building={building} progress={progress} result={result} retry={finish}
      api={api} st={st} refresh={refresh} onError={setError} onDraft={setDraft} />,
    Settings: (
      <Frame key="o" title="Settings" sub="Each part saves by itself. Statements are in Add statements, regular spending in the Expected Spending tab.">
        <Updates onInstall={() => leave(installUpdate)} />
        <section className="space-y-3 rounded-2xl border p-4" data-od-id="gmail">
          <div>
            <p className="text-sm font-medium">Gmail</p>
            <p className="text-xs text-muted-foreground">Optional. Banks email statements; Statement Visualizer can fetch them from Gmail by itself (read-only).</p>
          </div>
          <GmailSettings settings api={api} st={st} refresh={refresh} onError={setError} onDraft={setDraft} />
        </section>
        {st && <YourData api={api} folder={st.folder} onError={setError} onWiped={() => setWiped(true)} />}
      </Frame>
    ),
  }[name]

  // Over everything, with no way back: the dashboard underneath still holds the deleted numbers until the page closes.
  if (wiped) {
    return (
      <div role="status" className="fixed inset-0 z-50 grid place-items-center bg-background px-6 text-center" data-od-id="wiped">
        <div className="max-w-sm space-y-2">
          <Check className="mx-auto size-8 text-pos" />
          <h1 className="text-2xl font-normal tracking-tight">Everything is deleted</h1>
          <p className="text-sm text-muted-foreground">Statement Visualizer closes now. Open it again to start fresh.</p>
        </div>
      </div>
    )
  }

  if (name === 'Welcome') return <Hero onStart={() => go(1)} />

  return (
    <div className={cn('flex h-dvh flex-col overflow-hidden', onClose ? 'fixed inset-0 z-50 bg-background' : 'relative')} data-od-id="setup-wizard"
      {...(onClose && { role: 'dialog', 'aria-modal': true, 'aria-label': add ? 'Add statements' : 'Settings' })}>
      <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
        <span className="glow -top-24 left-1/4 size-96 bg-brand" />
        <span className="glow bottom-0 right-0 size-80 bg-expense" />
      </div>

      <header className="relative flex items-center gap-3 px-4 pt-4 sm:px-8">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-foreground text-lg text-background" aria-hidden>฿</span>
        <div className="min-w-0">
          <p className="text-sm font-medium">Statement Visualizer</p>
          <p className="text-xs text-muted-foreground">{settings ? 'Settings' : <>{add ? 'Add statements' : 'Setup'} · step {step + 1} of {steps.length}</>}</p>
        </div>
        {!settings && (
          <ol className="ml-auto hidden items-center gap-1 rounded-full border bg-card p-1 md:flex" aria-label="Setup steps">
            {steps.map((s, i) => (
              <li key={s} aria-current={i === step ? 'step' : undefined}
                className={cn('relative rounded-full px-3 py-1.5 text-xs font-medium', i === step ? 'text-white' : i < step ? 'text-foreground' : 'text-muted-foreground')}>
                {i === step && <span className="absolute inset-0 rounded-full bg-brand" />}
                <span className="relative flex items-center gap-1">{i < step && <Check className="size-3" />}{s}</span>
              </li>
            ))}
          </ol>
        )}
      </header>

      <main className="relative flex min-h-0 flex-1 items-center justify-center px-4 py-3 sm:px-8">
        {/* the first step is just there; the next ones slide in, from the side you are heading to */}
        <section key={step} className={cn('flex max-h-full min-h-0 w-full max-w-2xl flex-col', way && 'enter [--dy:0px] [animation-duration:250ms]', way > 0 ? '[--dx:24px]' : '[--dx:-24px]')}>
          {body}
        </section>
      </main>

      {error && (
        <div role="alert" className="relative mx-4 mb-2 flex items-start gap-2 rounded-2xl border border-neg/40 bg-neg/10 px-4 py-2 text-sm text-neg sm:mx-8">
          <CircleAlert className="mt-0.5 size-4 shrink-0" /><span className="min-w-0 flex-1">{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs underline">Dismiss</button>
        </div>
      )}

      {asking && (
        <footer role="alertdialog" aria-label="Not saved" className="relative flex flex-wrap items-center justify-end gap-3 border-t bg-background/80 px-4 py-3 backdrop-blur sm:px-8">
          <p className="min-w-0 flex-1 basis-60 text-sm">Not saved: {asking.what}.</p>
          <button type="button" autoFocus className={ghost} onClick={() => { setAsking(null); document.querySelector<HTMLElement>('[data-od-id="setup-wizard"] h1')?.focus() }}>Keep editing</button>
          <button type="button" className={cn(ghost, 'text-neg')} onClick={() => { setAsking(null); asking.go() }}>Continue without it</button>
        </footer>
      )}
      {!asking && !result?.ok && !building && (   // while building, the loader is the whole story
        <footer className="relative flex items-center gap-3 border-t bg-background/80 px-4 py-3 backdrop-blur sm:px-8">
          {/* over the dashboard (app window), Back on the first step returns to it */}
          <button type="button" className={ghost} onClick={() => leave(onClose && step === 0 ? onClose : () => go(-1))}
            disabled={step === 0 && !onClose}>
            <ArrowLeft className="size-4" />{onClose && step === 0 ? 'Dashboard' : 'Back'}
          </button>
          <span className="min-w-0 flex-1 text-center text-xs text-balance text-muted-foreground">{hint}</span>
          {settings ? null : step < steps.length - 1 ? (
            <button type="button" className={primary} disabled={!canNext} onClick={() => leave(() => go(1))}>
              {name === 'Spending' && !plan.length ? 'Skip' : 'Next'}<ArrowRight className="size-4" />
            </button>
          ) : (
            <button type="button" className={primary} onClick={() => leave(finish)}>
              {add ? 'Update my dashboard' : 'Build my dashboard'}<ArrowRight className="size-4" />
            </button>
          )}
        </footer>
      )}
    </div>
  )
}

// Tells the wizard what is typed here but not saved ('' = nothing); gone with the form.
function useDraft(onDraft: (what: string) => void, what: string) {
  useEffect(() => { onDraft(what); return () => onDraft('') }, [onDraft, what])
}

// A form field with its name above it.
const Field = ({ label, className, children }: { label: string; className?: string; children: ReactNode }) => (
  <label className={cn('block min-w-0 space-y-1', className)}><span className="px-3 text-xs text-muted-foreground">{label}</span>{children}</label>
)
const NOT_BLANK = '.*\\S.*'   // `required` alone accepts spaces

// A step's frame: title + subtitle, then content that may scroll inside the card (the page itself never does). Its title
// takes the focus when it appears: a screen reader says the new step, and Tab goes on from there.
function Frame({ title, sub, children, icon }: { title: string; sub: ReactNode; children?: ReactNode; icon?: ReactNode }) {
  const h1 = useRef<HTMLHeadingElement>(null)
  useEffect(() => h1.current?.focus({ preventScroll: true }), [])
  return (
    <Card className="flex min-h-0 flex-col gap-4! overflow-y-auto p-5! sm:p-7!">
      <div className="space-y-1.5">
        {icon && <div className="mb-3 grid size-11 place-items-center rounded-2xl bg-brand/12 text-brand">{icon}</div>}
        <h1 ref={h1} tabIndex={-1} className="text-2xl font-normal tracking-tight outline-none sm:text-3xl">{title}</h1>
        <p className="text-sm text-muted-foreground">{sub}</p>
      </div>
      {children}
    </Card>
  )
}

// Welcome: a full-screen landing hero, one big name, one line, one button.
function Hero({ onStart }: { onStart: () => void }) {
  const rise = 'enter [--dy:24px] [animation-duration:600ms]'
  return (
    <div className="hero relative h-dvh overflow-hidden text-foreground" data-od-id="setup-hero">
      <div className="hero-glow" aria-hidden />
      <header className="absolute inset-x-0 top-0 z-10 flex items-center justify-between px-5 py-5 sm:px-10">
        <span className="flex items-center gap-2.5 text-sm font-semibold tracking-wide">
          <span className="grid size-9 place-items-center rounded-full bg-foreground text-base text-background" aria-hidden>฿</span>
          Statement Visualizer
        </span>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><ShieldCheck className="size-4 text-pos" />Stays on this computer</span>
      </header>
      <main className="relative z-10 grid h-full place-items-center px-6 text-center">
        <div>
          <p className={`${rise} text-sm font-medium uppercase tracking-[0.35em] text-muted-foreground`}>Welcome to</p>
          <h1 className={`${rise} mt-4 font-semibold leading-[0.92] tracking-tight text-[clamp(3.25rem,13vw,9.5rem)] [animation-delay:80ms]`}>
            Statement<br />Visualizer
          </h1>
          <p className={`${rise} mt-6 text-lg text-muted-foreground [animation-delay:160ms] sm:text-xl`}>Your bank statements, made clear.</p>
          <button type="button" onClick={onStart} autoFocus
            className={`${rise} mt-10 inline-flex items-center gap-2 rounded-full bg-brand px-8 py-3.5 text-base font-semibold text-white shadow-[0_18px_40px_-12px_var(--brand)] transition-transform [animation-delay:240ms] hover:scale-105 active:scale-95`}>
            Get started<ArrowRight className="size-5" />
          </button>
        </div>
      </main>
      <p className="absolute inset-x-0 bottom-5 z-10 text-center text-xs text-muted-foreground">About 2 minutes · {SETUP_STEPS.length} short steps</p>
    </div>
  )
}

function Statements({ add, api, st, refresh, onError, onDraft, onBusy }: {
  onDraft: (what: string) => void; add: boolean; api: Api; st: State | null; refresh: () => Promise<void>; onError: (m: string) => void; onBusy: (n: number) => void
}) {
  const [over, setOver] = useState(false)
  const [asking, setAsking] = useState('')   // a file that was already there: removing it asks first
  const remove = async (name: string) => {
    await api('/api/remove', { name, confirm: true }).catch((x) => onError(x.message))
    setAsking('')
    refresh()
  }
  const [busy, setBusy] = useState<string[]>([])
  const addFiles = async (list: FileList | null) => {
    const pdfs = Array.from(list ?? [])
    onError('')   // an earlier try's
    const bad = pdfs.filter((f) => !/\.pdf$/i.test(f.name))
    if (bad.length) onError(`${bad.map((f) => f.name).join(', ')}: only PDF statements can be added.`)
    const good = pdfs.filter((f) => /\.pdf$/i.test(f.name))
    setBusy((b) => [...b, ...good.map((f) => f.name)])   // add and take away: another drop or a Gmail fetch may overlap this one
    onBusy(good.length)
    for (const f of good) {
      try { await api(`/api/upload?name=${encodeURIComponent(f.name)}`, f, true) }
      catch (e) { onError(`${f.name}: ${(e as Error).message}`) }
    }
    setBusy((b) => b.filter((n) => !good.some((f) => f.name === n)))
    onBusy(-good.length)
    await refresh()
  }
  // The add page lists only what's new, or locked with no bank known (pick one to unlock it); the rest, including a
  // PDF that opens but isn't a statement, is in a closed list below, to look through or remove.
  const all = st?.files ?? []
  const files = add ? all.filter((f) => f.uploaded || (!f.bank && !f.ok)) : all
  const older = all.filter((f) => !files.includes(f))
  const row = (f: FileRow) => (
    <li key={f.name} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
      {f.bank ? <BankLogo bank={f.bank} size={30} /> : <span className="grid size-[30px] place-items-center rounded-full bg-muted"><FileText className="size-4" /></span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium" title={f.name}>{f.name}</span>
        <span className="block text-xs text-muted-foreground">
          {f.bank ? bankName(f.bank) : f.ok ? 'Not recognised as a statement (adds nothing)' : 'Bank not recognised'} · {f.locked ? (f.ok ? 'unlocked' : 'password needed') : 'no password'}
          {!f.uploaded && ' · already in Statement/'}
        </span>
      </span>
      {!f.bank && !f.ok && (   // only to know whose password opens it
        <select aria-label={`Bank for ${f.name}`} defaultValue="" className="h-9 rounded-full border bg-card px-3 text-sm"
          onChange={async (e) => { await api('/api/bank', { name: f.name, bank: e.target.value }).catch((x) => onError(x.message)); refresh() }}>
          <option value="" disabled>Which bank?</option>
          {(st?.banks ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      )}
      {asking !== f.name && (
        <button type="button" aria-label={`Remove ${f.name}`} className={trash}
          onClick={(e) => { if (f.uploaded) { park(e); remove(f.name) } else setAsking(f.name) }}>
          <Trash2 className="size-4" />
        </button>
      )}
      {asking === f.name && (
        <div role="alert" className="flex w-full flex-wrap items-center gap-2 rounded-xl bg-neg/10 px-3 py-2 text-xs">
          <span className="min-w-0 flex-1">Delete this PDF from Statement/? Its transactions leave the dashboard at the next update.</span>
          <button type="button" className={cn(ghost, 'py-1.5! text-neg')} onClick={(e) => { park(e); remove(f.name) }}>Remove</button>
          <button type="button" autoFocus className={cn(ghost, 'py-1.5!')} onClick={(e) => { park(e); setAsking('') }}>Keep</button>
        </div>
      )}
    </li>
  )
  return (
    <Frame title={add ? 'Add new statements' : 'Add your statements'} icon={<Upload className="size-5" />}
      sub={add ? <>Drop the PDFs your bank sent since last time. Supported: {(st?.banks ?? []).map((b) => b.name).join(', ') || '…'}.</>
        : <>PDF statements from your bank, as many as you have. Supported: {(st?.banks ?? []).map((b) => b.name).join(', ') || '…'}.</>}>
      <label onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); addFiles(e.dataTransfer.files) }}
        className={cn('flex cursor-pointer flex-col items-center gap-1.5 rounded-2xl border-2 border-dashed px-4 py-6 text-center transition-colors focus-within:ring-2 focus-within:ring-ring/40',
          over ? 'border-brand bg-brand/10' : 'hover:bg-muted/50')}>
        <Upload className="size-6 text-brand" />
        <span className="text-sm font-medium">Drop PDFs here, or click to choose</span>
        <span className="text-xs text-muted-foreground">They are copied into the Statement/ folder</span>
        <input type="file" accept="application/pdf,.pdf" multiple className="sr-only" onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
      </label>
      {st?.gmail && <GmailFetch api={api} refresh={refresh} onError={onError} onBusy={onBusy} />}
      {add && st && <OneTransaction api={api} st={st} refresh={refresh} onDraft={onDraft} />}
      <ul tabIndex={-1} className="min-h-16 shrink-0 divide-y overflow-y-auto rounded-2xl border sm:shrink" aria-label="Statements">
        {!files.length && !busy.length && <li className="px-4 py-5 text-center text-sm text-muted-foreground">{add ? 'No new statements yet.' : 'No statements yet.'}</li>}
        {files.map(row)}
        {busy.map((n) => (
          <li key={`busy-${n}`} className="flex items-center gap-3 px-3 py-2.5 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /><span className="truncate">Adding {n}…</span>
          </li>
        ))}
      </ul>
      {older.length > 0 && (
        <details className="shrink-0 rounded-2xl border px-4 py-3" data-od-id="older-statements">
          <summary className="cursor-pointer text-sm font-medium">Already in Statement/ <span className="font-normal text-muted-foreground">({older.length} file{older.length === 1 ? '' : 's'}, included too)</span></summary>
          <ul tabIndex={-1} className="mt-3 max-h-60 divide-y overflow-y-auto border-t" aria-label="Statements already in Statement/">{older.map(row)}</ul>
        </details>
      )}
    </Frame>
  )
}

// One transaction typed by hand (welcome.py /api/entry), for when a whole new statement isn't worth it: money in, which
// banks don't email about, or cash. The update drops it again once a statement or a payment email has the same one.
function OneTransaction({ api, st, refresh, onDraft }: { api: Api; st: State; refresh: () => Promise<void>; onDraft: (what: string) => void }) {
  const [today] = useState(() => new Date().toLocaleDateString('sv-SE'))   // local YYYY-MM-DD
  const [way, setWay] = useState<'in' | 'out'>('in')
  const [bank, setBank] = useState('')   // asked, not guessed: the wrong account would change that bank's balance
  const [date, setDate] = useState(today)
  const [time, setTime] = useState('')
  const [amount, setAmount] = useState('')
  const [desc, setDesc] = useState('')
  const [cat, setCat] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string; undo?: Entry } | null>(null)
  const first = useRef<HTMLInputElement>(null)
  useDraft(onDraft, amount || desc ? 'the transaction you typed (press Add to keep it)' : '')
  const send = async (path: string, body: unknown, done: string, { undo, clear }: { undo?: Entry; clear?: boolean } = {}) => {
    if (busy) return
    setBusy(true)
    setMsg(null)
    try {
      await api(path, body)
      setMsg({ ok: true, text: done, undo })
      if (clear) { setAmount(''); setDesc(''); setTime(''); first.current?.focus() }
      await refresh()
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }) }
    setBusy(false)
  }
  const field = 'h-10 rounded-full!'
  return (
    <details tabIndex={-1} className="shrink-0 rounded-2xl border px-4 py-3" data-od-id="one-transaction">
      <summary className="cursor-pointer text-sm font-medium">Add one transaction by hand <span className="font-normal text-muted-foreground">(optional)</span></summary>
      <form className="mt-3 space-y-2" onChange={() => setMsg(null)} onSubmit={(e) => {
        e.preventDefault()
        send('/api/entry', { date, time, amount, out: way === 'out', bank, desc, cat }, 'Added. Press Next, then Update my dashboard.', { clear: true })
      }}>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Direction" value={way} onChange={setWay} options={[{ value: 'in', label: 'Money in' }, { value: 'out', label: 'Money out' }]} />
          <select aria-label="Account" required value={bank} onChange={(e) => setBank(e.target.value)} className="h-10 rounded-full border bg-card px-3 text-sm">
            <option value="" disabled>Which account?</option>
            {st.banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            <option value="Manual">Cash / other</option>
          </select>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Field label="Amount (฿)" className="col-span-2 sm:col-span-1">
            <Input ref={first} type="number" inputMode="decimal" min={0.01} step={0.01} required placeholder="0.00" value={amount}
              onChange={(e) => setAmount(e.target.value)} className={cn(field, 'num')} /></Field>
          <Field label="Date"><Input type="date" required max={today} value={date} onChange={(e) => setDate(e.target.value)} className={field} /></Field>
          <Field label="Time (optional)"><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} className={field} /></Field>
        </div>
        <div className="grid items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <Field label="What for"><Input required pattern={NOT_BLANK} title="Say what it was for" maxLength={200} placeholder="e.g. Salary" value={desc} onChange={(e) => setDesc(e.target.value)} className={field} /></Field>
          <Field label="Category (optional)"><Input maxLength={80} list="entry-cats" value={cat} onChange={(e) => setCat(e.target.value)} className={field} /></Field>
          <datalist id="entry-cats">{[...new Set(TX.map((t) => t.cat))].sort().map((c) => <option key={c} value={c} />)}</datalist>
          <button type="submit" className={cn(primary, 'px-4!')} aria-disabled={busy}><Plus className="size-4" />Add</button>
        </div>
        <p className="text-xs text-muted-foreground">When a statement or Gmail brings the same payment later (same account and amount, about the same time), it is counted once.</p>
      </form>
      {msg && <p role="status" className={cn('mt-2 text-xs', msg.ok ? 'text-pos' : 'text-neg')}>{msg.text}
        {msg.undo && <> <button type="button" autoFocus className="font-medium underline underline-offset-4" onClick={(e) => {
          const r = msg.undo!
          park(e)
          send('/api/entry', { date: r.date.slice(0, 10), time: r.date.slice(11, 16), amount: Math.abs(+r.amount), out: +r.amount < 0, bank: r.bank, desc: r.desc, cat: r.cat }, 'Put back.')
        }}>Undo</button></>}</p>}
      {st.entries.length > 0 && (
        <ul className="mt-3 max-h-40 divide-y overflow-y-auto border-t" aria-label="Transactions added by hand">
          {st.entries.map((r, i) => (
            <li key={i} className="flex items-center gap-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate" title={r.desc}>{r.desc}</span>
                <span className="block text-xs text-muted-foreground">{r.date} · {bankName(r.bank)}</span>
              </span>
              {/* a broken line of a hand-edited file: the update skips it too */}
              {/^\d{4}-\d\d-\d\d/.test(r.date) && r.amount.trim() && Number.isFinite(+r.amount)
                ? <span className={cn('num', +r.amount >= 0 ? 'text-pos' : 'text-neg')}>{signed(+r.amount)}</span>
                : <span className="text-xs text-muted-foreground">can't be read, not counted</span>}
              <button type="button" aria-label={`Remove ${r.desc}`} aria-disabled={busy} className={trash}
                onClick={(e) => {
                  park(e)
                  send('/api/entry/remove', r, `Removed “${r.desc}”. It leaves the dashboard at the next update.`, { undo: /^\d{4}-\d\d-\d\d/.test(r.date) && +r.amount ? r : undefined })
                }}><Trash2 className="size-4" /></button>
            </li>
          ))}
        </ul>
      )}
    </details>
  )
}

// Fetch from Gmail: the Statements step, and the setup's Gmail step once its settings are saved. The first press signs in to
// Google.
function GmailFetch({ api, refresh, onError, onBusy }: {
  api: Api; refresh: () => Promise<void>; onError: (m: string) => void; onBusy?: (change: number) => void   // +n when n things start, −n when they end
}) {
  const [mail, setMail] = useState<'' | 'busy' | string>('')   // idle, fetching, or what it found
  const fetchMail = async () => {
    if (mail === 'busy') return
    setMail('busy')
    onError('')   // an earlier try's
    onBusy?.(1)
    try {
      const r = await api('/api/gmail', {})
      setMail(r.files || r.notices
        ? `Gmail: ${r.files} new statement${r.files === 1 ? '' : 's'}, ${r.notices} payment notice${r.notices === 1 ? '' : 's'}.`
        : 'Gmail: nothing new.')
    }
    catch (e) { setMail(''); onError((e as Error).message) }
    onBusy?.(-1)
    await refresh()
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" className={ghost} aria-disabled={mail === 'busy'} onClick={fetchMail}>
        {mail === 'busy' ? <Loader2 className="size-4 animate-spin" /> : <Mail className="size-4" />}
        {mail === 'busy' ? 'Checking Gmail…' : 'Fetch from Gmail'}
      </button>
      <span className="text-xs text-muted-foreground" aria-live="polite">
        {mail === 'busy' ? 'The first time, sign in to Google in your browser.' : mail}
      </span>
    </div>
  )
}

function Passwords({ api, st, banks, refresh }: { api: Api; st: State | null; banks: string[]; refresh: () => Promise<void> }) {
  return (
    <Frame title="Unlock your statements" icon={<LockKeyhole className="size-5" />}
      sub="Banks lock statement PDFs with a password (often your birth date or ID number). Enter it once per bank.">
      {!banks.length ? (
        <p className="flex items-center gap-2 rounded-2xl border bg-muted/40 px-4 py-4 text-sm"><Check className="size-4 text-pos" />None of your statements need a password.</p>
      ) : (
        <div className="min-h-0 space-y-3 overflow-y-auto">
          {banks.map((id) => (
            <Unlock key={id} api={api} bank={id} refresh={refresh}
              files={(st?.files ?? []).filter((f) => f.bank === id && f.locked)} saved={!!st?.banks.find((b) => b.id === id)?.saved} />
          ))}
        </div>
      )}
    </Frame>
  )
}

function Unlock({ api, bank, files, saved, refresh }: { api: Api; bank: string; files: FileRow[]; saved: boolean; refresh: () => Promise<void> }) {
  const [pw, setPw] = useState('')
  const [show, setShow] = useState(false)
  const [remember, setRemember] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const done = files.every((f) => f.ok)
  const field = useRef<HTMLInputElement>(null), card = useRef<HTMLDivElement>(null)
  const submit = async () => {
    if (busy) return
    setBusy(true)
    setMsg(null)
    try {
      const r = await api('/api/password', { bank, password: pw, remember })
      setMsg(r.ok ? { ok: true, text: `Opened ${r.files} file${r.files === 1 ? '' : 's'} · ${r.rows} transactions${remember ? ' · saved on this computer' : ''}` }
        : { ok: false, text: `That password doesn't open ${r.bad.join(', ')}.` })
      if (r.ok) { setPw(''); card.current?.focus() } else { field.current?.focus(); field.current?.select() }
      await refresh()
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }) }
    setBusy(false)
  }
  return (
    <div ref={card} tabIndex={-1} className="rounded-2xl border p-4">
      <div className="flex items-center gap-3">
        <BankLogo bank={bank} size={34} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{bankName(bank)}</p>
          <p className="text-xs text-muted-foreground">{files.length} file{files.length === 1 ? '' : 's'}{done && saved && !msg ? ' · opened with your saved password' : ''}</p>
        </div>
        {done && <span className="flex items-center gap-1 rounded-full bg-pos/15 px-2.5 py-1 text-xs font-medium text-pos"><Check className="size-3.5" />Unlocked</span>}
      </div>
      {!done && (
        <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Input ref={field} required type={show ? 'text' : 'password'} autoComplete="off" value={pw} onChange={(e) => { setPw(e.target.value); setMsg(null) }}
                aria-invalid={msg?.ok === false} aria-describedby={`pw-${bank}`}
                aria-label={`${bankName(bank)} statement password`} placeholder="Statement password" className="h-11 rounded-full! pr-11" />
              <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'}
                className="absolute right-1 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:text-foreground">
                {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
            <button type="submit" className={primary} aria-label={busy ? 'Unlocking…' : undefined} aria-disabled={busy}>{busy ? <Loader2 className="size-4 animate-spin" /> : 'Unlock'}</button>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} className="size-4 accent-[var(--brand)]" />
            Remember on this computer (saved in the app's own folder, so updates and Gmail downloads can run on their own)
          </label>
        </form>
      )}
      <p id={`pw-${bank}`} role="status" className={cn('text-xs', msg && 'mt-2', msg?.ok ? 'text-pos' : 'text-neg')}>{msg?.text}</p>
    </div>
  )
}

function Spending({ plan, setPlan, onDraft }: { plan: PlanItem[]; setPlan: (p: PlanItem[]) => void; onDraft: (what: string) => void }) {
  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [every, setEvery] = useState<PlanItem['every']>('day')
  const amt = Math.max(0, parseFloat(amount) || 0)
  const month = expectedFor(plan, 30)
  const first = useRef<HTMLInputElement>(null)
  const [remove, undo] = useRemoval(plan, setPlan)
  useDraft(onDraft, name.trim() || amount ? 'the item you typed (press Add to keep it)' : '')
  return (
    <Frame title="What do you spend regularly?" sub={<>Optional. Things you pay every day (food, fare) or every month (rent, phone) become the full bar of
      “Spent this month”. You can change them later in the Expected Spending tab.</>}>
      <form className="grid shrink-0 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_auto_auto]" onSubmit={(e) => {
        e.preventDefault()
        if (!name.trim() || !amt) return
        setPlan([...plan, { id: newId(), name: name.trim(), amount: amt, every }])
        setName(''); setAmount('')
        first.current?.focus()
      }}>
        <Field label="What"><Input ref={first} required pattern={NOT_BLANK} title="Say what it is" placeholder="e.g. Lunch, rent" value={name} onChange={(e) => setName(e.target.value)} className="h-10 rounded-full!" /></Field>
        <Field label="Amount (฿)"><Input required type="number" inputMode="decimal" min={0.01} step="any" placeholder="0" value={amount}
          onChange={(e) => setAmount(e.target.value)} className="num h-10 rounded-full! text-right" /></Field>
        <Segmented label="How often" value={every} onChange={setEvery} options={[{ value: 'day', label: 'Daily' }, { value: 'month', label: 'Monthly' }]} />
        <button type="submit" className={cn(primary, 'px-4!')}><Plus className="size-4" />Add</button>
      </form>
      <ul tabIndex={-1} className="min-h-0 divide-y overflow-y-auto rounded-2xl border" aria-label="Regular spending">
        {!plan.length && <li className="px-4 py-5 text-center text-sm text-muted-foreground">Nothing yet. That's fine: you can skip this step.</li>}
        {plan.map((i) => (
          <li key={i.id} className="flex items-center gap-3 px-3 py-2">
            <span className="min-w-0 flex-1 truncate text-sm" title={i.name}>{i.name}</span>
            <span className="num text-sm">{baht(i.amount)} <span className="text-muted-foreground">/ {i.every === 'day' ? 'day' : 'month'}</span></span>
            <button type="button" aria-label={`Remove ${i.name}`} onClick={() => remove(i)} className={trash}><Trash2 className="size-4" /></button>
          </li>
        ))}
        {undo && <li className="px-3 py-2">{undo}</li>}
      </ul>
      {plan.length > 0 && <p className="text-sm text-muted-foreground">About <b className="num text-foreground">{baht(month)}</b> a month.</p>}
    </Frame>
  )
}

function Finish({ add, building, progress, result, retry, api, st, refresh, onError, onDraft }: {
  onDraft: (what: string) => void; add: boolean; building: boolean; progress: Progress; result: { ok: boolean; log?: string; dashboard?: string } | null
  retry: () => void; api: Api; st: State | null; refresh: () => Promise<void>; onError: (m: string) => void
}) {
  if (building) {
    return (
      <Frame key="building" title={add ? 'Updating your dashboard' : 'Building your dashboard'} sub="">
        <Loader p={progress} />
      </Frame>
    )
  }
  if (result?.ok) {
    return (
      <Frame key="done" title="Your dashboard is ready" icon={<Check className="size-5" />}
        sub="It is opening in a new browser tab. You can close this one; the setup server has stopped.">
        <p className="rounded-2xl border bg-muted/40 px-4 py-3 text-sm">
          Next time, open Statement Visualizer again to add new statements. {OPEN_APP}
          The dashboard is the file <code className="num break-all">{result.dashboard}</code>.
        </p>
      </Frame>
    )
  }
  if (result && !result.ok) {
    return (
      <Frame key="failed" title="The build didn't finish" icon={<CircleAlert className="size-5" />}
        sub="Your choices are saved. Fix the problem below (often a missing password: go Back), then try again.">
        <pre className="num min-h-0 overflow-auto whitespace-pre-wrap rounded-2xl border bg-muted/40 p-3 text-xs">{result.log}</pre>
        <button type="button" className={cn(primary, 'self-start')} onClick={retry}>Try again</button>
      </Frame>
    )
  }
  if (add) {
    return (
      <Frame title="Ready to update" icon={<Check className="size-5" />}
        sub="Reads every statement in Statement/, new ones included, and rebuilds your dashboard.">
        <p className="rounded-2xl border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
          Tired of adding statements by hand? Statement Visualizer can fetch them from Gmail: Settings (the gear on
          the dashboard) shows how.
        </p>
        <p className="text-xs text-muted-foreground">Press “Update my dashboard” when you are ready.</p>
      </Frame>
    )
  }
  return (
    <Frame title="Last thing: statements by email" icon={<Mail className="size-5" />}
      sub="Gmail is optional, and you can set it up any time. Banks email statements; Statement Visualizer can fetch them from Gmail by itself (read-only).">
      <div className="min-h-0 overflow-y-auto">
        <GmailSettings api={api} st={st} refresh={refresh} onError={onError} onDraft={onDraft} />
      </div>
      <p className="text-xs text-muted-foreground">Press “Build my dashboard” when you are ready.</p>
    </Frame>
  )
}

// Gmail settings, saved into the settings file (welcome.py /api/google). Each field shows what is saved until edited;
// the secret never comes back to the page, a blank one keeps the saved one. In Settings (settings) there is no Fetch from
// Gmail: what it fetches needs an update of the dashboard, which Add statements does.
const GMAIL_STEPS: [string, ReactNode][] = [
  ['Google Cloud', <>In <b>console.cloud.google.com</b> create a project and enable the <b>Gmail API</b>.</>],
  ['Consent screen', <>Choose <b>External</b> and add your own Gmail as a test user.</>],
  ['Credentials', <>Create an <b>OAuth client ID</b> of type <b>Desktop app</b>, then paste its ID and secret below and save.</>],
]
const SIGN_IN = 'and sign in once. From then on the app checks Gmail each time it opens.'

// The words the server's messages use for each field (welcome.py GOOGLE_FORMAT).
const NAMED: Record<keyof Google, RegExp> = { id: /client ID/i, secret: /client secret/i, project: /project ID/i, topic: /topic/i, subscription: /subscription/i }

function GmailSettings({ settings, api, st, refresh, onError, onDraft }: {
  settings?: boolean; onDraft: (what: string) => void
  api: Api; st: State | null; refresh: () => Promise<void>; onError: (m: string) => void
}) {
  const [typed, setTyped] = useState<Partial<Record<keyof Google, string>>>({})
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [shown, setShown] = useState(false)
  const [wrong, setWrong] = useState('')   // what the server said of the last save
  useDraft(onDraft, Object.values(typed).some((v) => v?.trim()) ? 'the Gmail settings you typed (press Save Gmail settings)' : '')
  const value = (k: keyof Google) => typed[k] ?? (k === 'secret' ? '' : st?.google?.[k] || '')
  // The field to fix: the one whose format is wrong, or, when something is missing, the blank ones.
  const isWrong = (k: keyof Google) => NAMED[k].test(wrong)
    && (/look right/.test(wrong) || (!value(k) && !(k === 'secret' && st?.google?.secret)))
  const field = (k: keyof Google, label: string, placeholder = '') => (
    <label className="block space-y-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <Input type={k === 'secret' || !shown ? 'password' : 'text'} autoComplete="off" spellCheck={false} value={value(k)} placeholder={placeholder}
        aria-invalid={isWrong(k)} aria-describedby={isWrong(k) ? 'gmail-error' : undefined}
        onChange={(e) => { setTyped((t) => ({ ...t, [k]: e.target.value })); setSaved(false); setWrong('') }} className="h-10 rounded-xl" />
    </label>
  )
  const save = async () => {
    if (busy) return
    setBusy(true)
    setWrong('')   // an earlier try's
    try {
      await api('/api/google', Object.fromEntries((['id', 'secret', 'project', 'topic', 'subscription'] as const).map((k) => [k, value(k)])))
      setTyped({})
      setSaved(true)
      await refresh()
    } catch (e) { setWrong((e as Error).message) }
    setBusy(false)
  }
  const signIn: [string, ReactNode] = ['Sign in', settings ? <>In <b>Add statements</b>, press <b>Fetch from Gmail</b> {SIGN_IN}</> : <>Press <b>Fetch from Gmail</b> {SIGN_IN}</>]
  return (
    <section className="space-y-3" data-od-id="gmail-settings">
      <ol className="space-y-2">
        {[...GMAIL_STEPS, signIn].map(([t, text], i) => (
          <li key={t} className="flex gap-3 rounded-2xl border px-3 py-2.5">
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-brand/15 text-xs font-semibold text-brand">{i + 1}</span>
            <p className="text-sm"><b className="font-medium">{t}.</b> <span className="text-muted-foreground">{text}</span></p>
          </li>
        ))}
      </ol>
      <form className="space-y-3 rounded-2xl border p-4" onSubmit={(e) => { e.preventDefault(); save() }}>
        <div className="grid gap-3 sm:grid-cols-2">
          {field('id', 'Client ID', '….apps.googleusercontent.com')}
          {field('secret', 'Client secret', st?.google?.secret ? 'Saved (leave blank to keep it)' : '')}
        </div>
        <details className="group">
          <summary className="cursor-pointer text-xs text-muted-foreground">Real time (optional): new mail within seconds while the app is open</summary>
          <p className="mt-2 text-xs text-muted-foreground">
            Needs a Pub/Sub topic and pull subscription in the same Google Cloud project (README, “Real time”, steps 1–5).
            Leave these blank to keep it off.
          </p>
          <div className="mt-2 grid gap-3 sm:grid-cols-3">
            {field('project', 'Project ID')}
            {field('topic', 'Topic')}
            {field('subscription', 'Subscription')}
          </div>
        </details>
        <p id="gmail-error" role="alert" className="text-xs text-neg empty:hidden">{wrong}</p>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={ghost} aria-disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}Save Gmail settings
          </button>
          {saved && <span role="status" className="text-xs text-pos">Saved.</span>}
          <Reveal what="the Gmail settings" shown={shown} onShown={setShown} />
        </div>
      </form>
      {!settings && st?.gmail && <GmailFetch api={api} refresh={refresh} onError={onError} />}
    </section>
  )
}

// Account details (Gmail keys, the folder path, which names the user) show as dots until asked for, and the asking is
// confirmed: Settings may be open while someone else sees the screen.
function Reveal({ what, shown, onShown }: { what: string; shown: boolean; onShown: (v: boolean) => void }) {
  const [asking, setAsking] = useState(false)
  const [back, setBack] = useState(false)   // Show takes the focus when it comes back, not on first sight
  if (shown) return <button key="hide" type="button" autoFocus className={ghost} onClick={() => { setBack(true); onShown(false) }}><EyeOff className="size-4" />Hide</button>
  if (!asking) return <button key="show" type="button" autoFocus={back} className={ghost} onClick={() => setAsking(true)}><Eye className="size-4" />Show</button>
  return (
    <span role="alert" className="flex flex-wrap items-center gap-2 text-xs">
      Show {what} on screen?
      <button type="button" className={cn(ghost, 'py-1.5!')} autoFocus onClick={() => { setAsking(false); onShown(true) }}>Yes, show</button>
      <button type="button" className={cn(ghost, 'py-1.5!')} onClick={() => { setBack(true); setAsking(false) }}>Cancel</button>
    </span>
  )
}

// Settings only: updates of the app itself (lib/update.ts, workspace/self_update.py). Installing closes the app, so
// anything typed but not saved here is asked about first (onInstall).
function Updates({ onInstall }: { onInstall: () => void }) {
  const { update: u, problem } = useUpdate()
  if (!u) return null
  const wait = updating(u)
  const text = problem || (u.state === 'checking' ? 'Checking…' : u.state === 'downloading' ? `Downloading version ${u.latest}…`
    : u.state === 'current' ? 'You have the latest version.' : u.state === 'ready' ? `Version ${u.latest} is ready to install.`
    : u.state === 'manual' ? `Version ${u.latest} is out. ${u.message}` : u.message)
  return (
    <section className="space-y-3 rounded-2xl border p-4" data-od-id="updates">
      <div>
        <p className="text-sm font-medium">Updates</p>
        <p className="text-xs text-muted-foreground">{u.current ? <>This is version <span className="num">{u.current}</span></> : 'This copy has no version number'}</p>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={u.on} onChange={(e) => setAutoUpdate(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]" />
        <span>
          Look for new versions automatically
          <span className="block text-xs text-muted-foreground">
            Checks GitHub when the app opens and downloads new versions. GitHub sees your internet address, never your
            statements. Nothing installs until you press Restart to update.
          </span>
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        {u.state === 'ready' && <button type="button" className={primary} onClick={onInstall}>Restart to update</button>}
        <button type="button" className={ghost} aria-disabled={wait} onClick={() => { if (!wait) checkForUpdate() }}>
          {wait && <Loader2 className="size-4 animate-spin" />}Check for updates
        </button>
        {(u.state === 'ready' || u.state === 'manual') && (
          <a href={u.page} target="_blank" rel="noreferrer" className="text-xs underline underline-offset-4">{u.state === 'ready' ? 'What’s new' : 'Open the download page'}</a>
        )}
      </div>
      <p role="status" className={cn('text-xs empty:hidden', problem || u.state === 'error' ? 'text-neg' : 'text-muted-foreground')}>{text}</p>
    </section>
  )
}

// Settings only: the data folder, and deleting everything (welcome.py /api/clear, launcher.py clear). After a delete
// the app closes (the window, or the browser app's server); this page clears what it saved in the browser itself.
function YourData({ api, folder, onError, onWiped }: { api: Api; folder: string; onError: (m: string) => void; onWiped: () => void }) {
  const [asking, setAsking] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState(false)
  const wipe = async () => {
    setBusy(true)
    onError('')   // an earlier try's
    try {
      await api('/api/clear', { confirm: typed })
      localStorage.clear()   // labels, expected spending, theme, seen rows
      onWiped()
    } catch (e) { onError((e as Error).message) }
    setBusy(false)
  }
  return (
    <section tabIndex={-1} className="space-y-3 rounded-2xl border p-4" data-od-id="your-data">
      <div>
        <p className="text-sm font-medium">Your data</p>
        <p className="text-xs text-muted-foreground">Statements, ledger and settings stay on this computer, in <span className="num break-all">{shown ? folder : '••••••••••••'}</span></p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={ghost} onClick={() => api('/api/folder', {}).catch((e) => onError(e.message))}>
          <FolderOpen className="size-4" />Open data folder
        </button>
        {!asking && (
          <button type="button" className={cn(ghost, 'text-neg')} onClick={() => setAsking(true)}>
            <Trash2 className="size-4" />Delete all my data…
          </button>
        )}
        <Reveal what="the folder path" shown={shown} onShown={setShown} />
      </div>
      {asking && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (typed === 'DELETE') wipe() }}>
          <p className="text-xs text-neg">
            Deletes your statement PDFs, the ledger, expected spending, labels, saved passwords and the Gmail login. This
            cannot be undone. Type DELETE to confirm.
          </p>
          <div className="flex gap-2">
            <Input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Type DELETE to confirm" autoComplete="off"
              className="h-10 min-w-0 flex-1 rounded-xl" />
            <button type="submit" className={cn(primary, 'bg-neg! shadow-none!')} disabled={typed !== 'DELETE' || busy}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : 'Delete'}
            </button>
            <button type="button" className={ghost} onClick={(e) => { park(e); setAsking(false); setTyped('') }}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  )
}

// What the build is doing, in a word or two. `at` = how full the ring is (reading fills it from 6% to 76% by file).
const STAGES: Record<string, { label: string; icon: LucideIcon; at: number }> = {
  start: { label: 'Starting', icon: Sparkles, at: 0.04 },
  read: { label: 'Reading statements', icon: FileText, at: 0.06 },
  merge: { label: 'Merging', icon: GitMerge, at: 0.84 },
  build: { label: 'Building dashboard', icon: LayoutDashboard, at: 0.94 },
  done: { label: 'Done', icon: Check, at: 1 },
}

// The build's loader: a ring that fills as statements are read, the stage's icon, a short label.
// The ring and the spinner are progress feedback: they move even when the OS asks for reduced motion.
function Loader({ p }: { p: Progress }) {
  const s = STAGES[p.stage] ?? STAGES.start
  const fill = p.stage === 'read' && p.total ? s.at + 0.7 * (p.done / p.total) : s.at
  const done = p.stage === 'done'
  const Icon = s.icon
  return (
    <div className="flex flex-col items-center gap-5 py-6" role="status" aria-live="polite">
      <div className="relative size-32">
        <svg viewBox="0 0 120 120" className="absolute inset-0 size-full -rotate-90" aria-hidden>
          <circle cx="60" cy="60" r="52" fill="none" stroke="var(--muted)" strokeWidth="6" />
          {/* pathLength 1: the dash is the whole ring, pulled back by what isn't done yet */}
          <circle cx="60" cy="60" r="52" fill="none" strokeWidth="6" strokeLinecap="round" pathLength={1} strokeDasharray="1 1.5" strokeDashoffset={1 - fill}
            className={cn('transition-[stroke,stroke-dashoffset] duration-600 ease-settle', done ? 'stroke-pos' : 'stroke-brand')} />
        </svg>
        {!done && (
          <span className="absolute -inset-2 animate-spin rounded-full border-2 border-transparent border-t-brand/50 [animation-duration:1.4s]" aria-hidden />
        )}
        <span key={p.stage} className="enter absolute inset-0 grid place-items-center [--dy:0px] [--zoom:0.6] [animation-duration:300ms]" aria-hidden>
          <Icon className={cn('size-9', done ? 'text-pos' : 'text-brand')} />
        </span>
      </div>
      <div className="h-12 text-center">
        <div key={s.label} className="enter [--dy:6px] [animation-duration:200ms]">
          <p className="text-lg font-medium">{s.label}</p>
          {p.stage === 'read' && p.total > 0 && <p className="num text-xs text-muted-foreground">{p.done} / {p.total}</p>}
        </div>
      </div>
    </div>
  )
}
