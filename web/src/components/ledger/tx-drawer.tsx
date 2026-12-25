import { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Sheet, SheetClose, SheetContent } from '@/components/ui/sheet'
import { LATE_NOTE, RULES, TX, bankName, baht, lateNight, merchant, noShop, onData, payeeName, ruleFor, rowsFor, saveRules, signed, skipAlone, skippedAlone, txKey, useLedger, type Rule, type Tx } from '@/lib/ledger'
import { cn } from '@/lib/utils'

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4 py-3">
    <span className="eyebrow">{label}</span>
    <span className="num text-right text-sm">{children}</span>
  </div>
)

export const NOT_SPENDING = 'Left out of your spend rate, “Spent this month” and how long your money lasts. It stays in Expenses, because it did leave the bank.'
// Marks a row or payee whose money out isn't counted as spending.
export const NotSpending = () => <Badge variant="outline" className="shrink-0" title={NOT_SPENDING}>not spending</Badge>

const cats = () => [...new Set(TX.map((t) => t.cat))].sort()
let CATS = cats()
onData(() => { CATS = cats() })

// Label editor: key it by tx (and rule) so the fields reset when another one is opened. Edits the label that wins
// for this transaction, or `rule` when the caller picked a specific one (e.g. a label hidden by a broader one).
// Saving applies at once and the form stays, with a line saying so. onSaved: the rule list changed.
export function LabelForm({ tx, rule: asked, onSaved }: { tx: Tx; rule?: Rule; onSaved?: () => void }) {
  useLedger()
  const picked = asked && RULES.includes(asked) ? asked : undefined   // saved over or removed meanwhile: the winning one
  const rule = picked ?? ruleFor(tx)
  const first = useRef<HTMLInputElement>(null)
  const [done, setDone] = useState('')
  const shopless = noShop(merchant(tx.desc))   // the bank's text covers many shops: name one payment at a time
  const [only, setOnly] = useState(picked ? !!picked.only : !!rule?.only || shopless)
  const [match, setMatch] = useState(rule?.match ?? merchant(tx.desc))
  const [label, setLabel] = useState(rule?.label ?? '')
  const [cat, setCat] = useState(rule?.cat ?? '')
  const [skip, setSkip] = useState(rule?.skip === true)
  const name = label.trim() || (skip ? payeeName(tx) : '')   // ticking the box alone is enough to save
  const m = match.trim().toLowerCase()
  // a name for just this payment goes beside the wider label it had, not in its place
  const others = only && rule && !rule.only ? RULES : RULES.filter((r) => r !== rule)
  const rows = useMemo(() => (m ? rowsFor({ match: m, label: '' }) : []), [m])
  // rows a narrower label (its text in fewer rows) would keep, since the narrowest label wins (ledger.ts ruleFor)
  const narrower = others.filter((r) => r !== rule && (r.only || (r.match && rowsFor(r).length < rows.length)))
  const kept = new Set(narrower.flatMap(rowsFor))
  const taken = rows.filter((t) => kept.has(t)).length
  const hits = rows.length - taken
  const field = 'w-full rounded-xl border bg-transparent px-3 py-2 text-sm outline-none transition-shadow focus:ring-2 focus:ring-ring/40'
  return (
    <form className="mt-4 space-y-2" onSubmit={(e) => {
      e.preventDefault()
      if (!(only || m) || !name || !saveRules([...others, { match: only ? merchant(tx.desc) : match.trim(), ...(only && { only: txKey(tx) }), label: name, ...(cat.trim() && { cat: cat.trim() }), ...(skip && { skip }) }])) return
      setLabel(name)
      setDone(`Saved. ${only ? 'This payment now shows' : `${hits} transaction${hits === 1 ? ' now shows' : 's now show'}`} as “${name}”.`)
      onSaved?.()
    }} onChange={() => setDone('')}>
      <p className="eyebrow">Your label</p>
      <label className="block text-xs text-muted-foreground">Name
        <input ref={first} required={!skip} pattern=".*\S.*" title="Type a name" className={cn(field, 'mt-1 text-foreground')} placeholder="e.g. Auntie Kaek – Thai food" value={label} onChange={(e) => setLabel(e.target.value)} />
      </label>
      <label className="block text-xs text-muted-foreground">Category (optional)
        <input className={cn(field, 'mt-1 text-foreground')} list="ledger-cats" value={cat} onChange={(e) => setCat(e.target.value)} />
      </label>
      <datalist id="ledger-cats">{CATS.map((c) => <option key={c} value={c} />)}</datalist>
      {(tx.amt < 0 || skip) && (
        <label className="flex items-start gap-2 py-1 text-sm">
          <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]" />
          <span>Don't count as spending
            <span className="block text-xs text-muted-foreground">{only ? 'This payment.' : 'Every matching payment.'} {NOT_SPENDING}</span></span>
        </label>
      )}
      <label className="flex items-start gap-2 py-1 text-sm">
        <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]" />
        <span>Only this payment <span className="num text-xs text-muted-foreground">({tx.date} · {signed(tx.amt)})</span>
          {shopless && <span className="block text-xs text-muted-foreground">The bank prints the same text for every shop that uses this bank, so it can't tell them apart. Untick only to give them all one name.</span>}</span>
      </label>
      {!only && <label className="block text-xs text-muted-foreground">Apply to every description containing
        <input required pattern=".*\S.*" title="Type the text to look for" className={cn(field, 'mt-1 text-foreground')} value={match} onChange={(e) => setMatch(e.target.value)} />
      </label>}
      {only ? <p className="text-xs text-muted-foreground">Names one payment. Saved in this browser.</p> : <p className="text-xs text-muted-foreground">Matches {hits} transaction{hits === 1 ? '' : 's'} now{taken ? ` (${taken} more keep a more specific label)` : ''}, and new ones as they arrive. Saved in this browser.</p>}
      <div className="flex gap-2">
        <button type="submit" className="pointer-coarse:min-h-11 rounded-full bg-brand px-4 py-2 text-sm font-medium text-white shadow-[0_8px_20px_-8px_var(--brand)] transition hover:brightness-110 active:scale-95">Save label</button>
        {rule && <button type="button" onClick={() => {
          if (!confirm(`Remove the label "${rule.label}"?`) || !saveRules(RULES.filter((r) => r !== rule))) return
          setLabel(''); setCat(''); setSkip(false); setOnly(shopless); setMatch(merchant(tx.desc))
          setDone('Label removed.')
          first.current?.focus()   // this button may be gone now
          onSaved?.()
        }} className="rounded-full border px-4 py-2 text-sm text-neg transition hover:bg-muted active:scale-95">Remove</button>}
      </div>
      <p role="status" className="text-xs text-pos">{done}</p>
    </form>
  )
}

export function TxDrawer({ tx, onClose }: { tx: Tx | null; onClose: () => void }) {
  useLedger()   // a saved label or “not spending” shows here at once
  const [toast, setToast] = useState('')
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 2200)
    return () => clearTimeout(t)
  }, [toast])
  const copy = async () => {
    try { await navigator.clipboard.writeText(tx!.desc); setToast('Description copied') }
    catch { setToast('Copy not available here') }
  }
  return (
    <Sheet open={!!tx} onOpenChange={(open) => { if (!open) onClose() }}>
      <SheetContent showCloseButton={false} aria-label="Transaction details"
        className="gap-0! overflow-y-auto bg-card! text-foreground! data-[side=right]:w-[min(420px,100vw)]! data-[side=right]:sm:max-w-none!">
        {tx && (
          <div className="flex min-h-full flex-col p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="eyebrow">Transaction</p>
                <h2 className="display text-3xl">{tx.date.slice(0, 10)}</h2>
                <p className="num text-xs text-muted-foreground">{tx.date.slice(11)}</p>
              </div>
              <SheetClose aria-label="Close details"
                className="grid size-10 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground"><X className="size-4" /></SheetClose>
            </div>

            <div className={cn('display mt-6 text-5xl', tx.amt >= 0 ? 'text-pos' : 'text-neg')}>{signed(tx.amt)}</div>
            <div className="mt-2">
              <Badge variant="outline">{tx.cat}</Badge>{tx.skip && <> <NotSpending /></>}
            </div>
            {/* one payment of a payee whose others are spending; all of them = the box in the label form below */}
            {tx.amt < 0 && !ruleFor(tx)?.skip && (
              <div className="mt-4 space-y-1.5">
                <button type="button" onClick={() => { if (skipAlone(tx, !skippedAlone(tx))) setToast(skippedAlone(tx) ? 'Not counted as spending' : 'Counted as spending again') }} className="rounded-full border px-4 py-2 text-sm transition hover:bg-muted active:scale-95">
                  {skippedAlone(tx) ? 'Count this one as spending again' : "Don't count this one as spending"}</button>
                {!tx.skip && <p className="text-xs text-muted-foreground">Only this transaction. {NOT_SPENDING}</p>}
              </div>
            )}

            <hr className="my-6" />
            <Row label="Account">{bankName(tx.bank)}</Row>
            <Row label="Type">{tx.amt >= 0 ? 'Money in' : 'Money out'}</Row>
            <Row label="Balance after">{tx.bal == null ? '— (manual entry)' : baht(tx.bal)}</Row>
            <hr />

            {tx.label && <p className="mt-4 text-lg font-medium">{tx.label}</p>}
            <p className="eyebrow mt-4">Description</p>
            <p className="mt-2 break-words text-sm leading-relaxed">{tx.desc}</p>
            {lateNight(tx) && <p className="mt-2 rounded-xl bg-muted/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground">{LATE_NOTE}</p>}
            <button type="button" onClick={copy}
              className="mt-4 inline-flex w-fit items-center gap-2 rounded-lg border px-3 py-1.5 text-sm hover:bg-muted">
              <Copy className="size-4" />Copy description
            </button>
            <hr className="mt-6" />
            <LabelForm key={tx.date + tx.desc + tx.amt} tx={tx} />
          </div>
        )}
        {/* inside the sheet: a modal sheet hides the rest of the page from screen readers */}
        {toast && <div role="status" className="fixed bottom-6 left-1/2 z-[60] -translate-x-1/2 rounded-lg bg-foreground px-4 py-3 text-sm text-background shadow-lg">{toast}</div>}
      </SheetContent>
    </Sheet>
  )
}
