import { useMemo, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { Check, Plus, Search, Trash2 } from 'lucide-react'
import { InfoTip } from '@/components/ledger/info'
import { Reveal } from '@/components/ledger/motion'
import { PayeeAvatar, Segmented } from '@/components/ledger/widgets'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { FIRST, LAST, addDays, baht, daysBetween, monthLabel, payees, useLedger } from '@/lib/ledger'
import { expectedFor, newId, perMonth, type PlanItem } from '@/lib/plan'
import { EASE, park } from '@/lib/utils'

type Every = PlanItem['every']
const LOOKBACK = 90  // days of history behind the suggested amounts
const EVERY: { value: Every; label: string }[] = [{ value: 'day', label: 'Daily' }, { value: 'month', label: 'Monthly' }]
const money = (s: string) => Math.max(0, Math.round((parseFloat(s) || 0) * 100) / 100)

// Removing an item is one press, so it can be taken back: [remove, the “Removed … Undo” line]. The line takes the focus
// from the button that went. Shared with the setup's Spending step.
// oxlint-disable-next-line react/only-export-components -- one hook, not worth a file
export function useRemoval(plan: PlanItem[], onPlan: (p: PlanItem[]) => void) {
  const [gone, setGone] = useState<{ item: PlanItem; at: number } | null>(null)
  const remove = (item: PlanItem) => {
    setGone({ item, at: plan.indexOf(item) })
    onPlan(plan.filter((x) => x.id !== item.id))
  }
  const line = gone && !plan.some((x) => x.key && x.key === gone.item.key) && (   // not once it was added again
    <p key={gone.item.id} className="text-xs text-muted-foreground">Removed “{gone.item.name}”.{' '}
      <button type="button" autoFocus aria-label={`Removed ${gone.item.name}. Undo`} className="font-medium text-foreground underline underline-offset-4 pointer-coarse:min-h-11"
        onClick={(e) => { park(e); onPlan([...plan.slice(0, gone.at), gone.item, ...plan.slice(gone.at)]); setGone(null) }}>Undo</button>
    </p>
  )
  return [remove, line] as const
}

// An item's amount: what you type stays as typed; only an amount above 0 is saved, and leaving the field shows the saved one.
function AmountInput({ item, onAmount }: { item: PlanItem; onAmount: (n: number) => void }) {
  const [text, setText] = useState<string | null>(null)
  return (
    <Input type="number" inputMode="decimal" min={0.01} step="any" aria-label={`Amount for ${item.name}`} className="num h-9 w-28 rounded-full text-right pointer-coarse:h-11"
      value={text ?? item.amount} aria-invalid={text != null && !money(text)} onBlur={() => setText(null)}
      onChange={(e) => { setText(e.target.value); if (money(e.target.value)) onAmount(money(e.target.value)) }} />
  )
}

// "Expected Spending" tab: the list of daily / monthly spending that sets the full bar of "Spent this month".
// Items come from the user's real payees (amount suggested from the last 90 days) or are typed in by hand.
export function PlanTab({ plan, onPlan }: { plan: PlanItem[]; onPlan: (p: PlanItem[]) => void }) {
  const monthDays = new Date(Date.UTC(+LAST.slice(0, 4), +LAST.slice(5, 7), 0)).getUTCDate()
  const total = expectedFor(plan, monthDays)
  const daily = plan.filter((i) => i.every === 'day').reduce((a, i) => a + i.amount, 0)
  const monthly = plan.filter((i) => i.every === 'month').reduce((a, i) => a + i.amount, 0)
  // Suggestions: the 30 most frequent payees of the last 90 days; a search looks through every payee ever (labels
  // included), so one with few or older payments can still be added.
  const tx = useLedger()
  const recent = useMemo(() => new Map(payees(tx.filter((t) => t.date.slice(0, 10) > addDays(LAST, -LOOKBACK)), Infinity).map((p) => [p.key, p])), [tx])
  const everyone = useMemo(() => payees(tx, Infinity), [tx])
  const [q, setQ] = useState('')
  const ql = q.trim().toLowerCase()
  const suggest = ql
    ? everyone.filter((p) => `${p.name} ${p.key} ${p.last.desc} ${p.last.cat}`.toLowerCase().includes(ql)).slice(0, 50)
    : [...recent.values()].slice(0, 30)
  const span = daysBetween(FIRST, LAST) + 1
  const listed = new Set(plan.flatMap((i) => (i.key ? [i.key] : [])))

  const [name, setName] = useState('')
  const [amount, setAmount] = useState('')
  const [every, setEvery] = useState<Every>('day')
  const add = (i: Omit<PlanItem, 'id'>) => onPlan([...plan, { ...i, id: newId() }])
  const edit = (id: string, patch: Partial<PlanItem>) => onPlan(plan.map((i) => (i.id === id ? { ...i, ...patch } : i)))
  const first = useRef<HTMLInputElement>(null)
  const [remove, undo] = useRemoval(plan, onPlan)

  return (
    <div className="space-y-6 pt-4">
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45, ease: EASE }}>
        <h1 className="text-3xl font-normal tracking-tight sm:text-4xl">Expected spending</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          Mark what you spend every day or every month. Together they become the full bar of “Spent this month” on the dashboard. Saved in this browser only.
        </p>
      </motion.div>

      <Reveal now>
        <Card data-od-id="plan-total" className="ring-2 ring-brand/20 shadow-[0_28px_64px_-30px_var(--brand)]">
          <CardContent className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">Expected for {monthLabel(LAST)} ({monthDays} days)
                <InfoTip>Daily items × days in the month, plus every monthly item once. This is the 100% mark of the “Spent this month” bar.</InfoTip>
              </p>
              <span className="display mt-1 block text-5xl">{baht(total)}</span>
            </div>
            <dl className="grid grid-cols-2 gap-x-8 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Daily items</dt><dd className="num text-right">{baht(daily)} × {monthDays}</dd>
              <dt className="text-muted-foreground">Monthly items</dt><dd className="num text-right">{baht(monthly)}</dd>
              <dt className="text-muted-foreground">About per day</dt><dd className="num text-right font-semibold">{baht(total / monthDays)}</dd>
            </dl>
          </CardContent>
        </Card>
      </Reveal>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <Reveal>
          <Card data-od-id="plan-list">
            <CardHeader>
              <CardTitle>Your list</CardTitle>
              <CardDescription>{plan.length ? `${plan.length} item${plan.length === 1 ? '' : 's'} · change the amount or how often any time` : 'Nothing yet: add your own, or pick from your payments.'}</CardDescription>
            </CardHeader>
            <CardContent tabIndex={-1} className="space-y-5 outline-none">
              {plan.length > 0 && (
                <ul className="divide-y rounded-2xl border">
                  {plan.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium" title={i.name}>{i.name}</span>
                        <span className="num block text-xs text-muted-foreground">= {baht(perMonth(i, monthDays))} this month{i.key ? ' · from your payments' : ''}</span>
                      </span>
                      <Segmented label={`How often for ${i.name}`} value={i.every} onChange={(v) => edit(i.id, { every: v })} options={EVERY} />
                      <label className="flex items-center gap-1 text-sm text-muted-foreground">฿
                        <AmountInput item={i} onAmount={(n) => edit(i.id, { amount: n })} />
                      </label>
                      <button type="button" aria-label={`Remove ${i.name}`} onClick={() => remove(i)}
                        className="grid size-10 pointer-coarse:size-11 place-items-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-neg">
                        <Trash2 className="size-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {undo}

              <form className="space-y-3 rounded-2xl bg-muted/50 p-4" onSubmit={(e) => {
                e.preventDefault()
                if (!name.trim() || !money(amount)) return
                add({ name: name.trim(), amount: money(amount), every })
                setName(''); setAmount('')
                first.current?.focus()
              }}>
                <p className="text-sm font-medium">Add your own</p>
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
                  <label className="space-y-1 text-xs text-muted-foreground">What
                    <Input ref={first} required pattern=".*\S.*" title="Say what it is" className="rounded-full" placeholder="e.g. Lunch, rent, phone bill" value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label className="space-y-1 text-xs text-muted-foreground">Amount (฿)
                    <Input required type="number" inputMode="decimal" min={0.01} step="any" className="num rounded-full text-right" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value)} />
                  </label>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Segmented label="How often" value={every} onChange={setEvery} options={EVERY} />
                  <button type="submit"
                    className="inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-sm font-medium text-white shadow-[0_8px_20px_-8px_var(--brand)] transition hover:brightness-110 active:scale-95 pointer-coarse:min-h-11">
                    <Plus className="size-4" />Add</button>
                </div>
                <p className="text-xs text-muted-foreground">Hand-added items count toward expected spending; use them for cash or anything not in your statements.</p>
              </form>
            </CardContent>
          </Card>
        </Reveal>

        <Reveal delay={0.08}>
          <Card data-od-id="plan-suggest">
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5">From your payments
                <InfoTip>Your most frequent payees in the last {LOOKBACK} days. “Daily” suggests their total ÷ {LOOKBACK} days; “Monthly” suggests their total ÷ {LOOKBACK / 30} months. Search finds any payee, including ones you labelled; a payee with no recent payments gets its all-time average. You can change the amount after adding.</InfoTip>
              </CardTitle>
              <CardDescription>{ql ? 'Every payee matching your search' : `Last ${LOOKBACK} days, most frequent first`}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input className="rounded-full pl-9" placeholder="Search payee, your label, description…" aria-label="Search payees"
                  value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
              <ul className="max-h-[36rem] divide-y overflow-y-auto rounded-2xl border">
                {suggest.length === 0 && <li className="py-8 text-center text-sm text-muted-foreground">No payee matches. Add it by hand under “Your list”.</li>}
                {suggest.map((p) => {
                  // last-90-day total when there is one, else this payee's average over the whole ledger
                  const r = recent.get(p.key)
                  // a ledger shorter than the look-back divides by the days it has, not by 90
                  const perDay = Math.round((r ? r.amt / Math.min(LOOKBACK, span) : p.amt / span) * 100) / 100
                  const perMo = Math.round((r ? (r.amt / Math.min(LOOKBACK, span)) * 30 : (p.amt / span) * 30) * 100) / 100
                  const on = listed.has(p.key)
                  return (
                    <li key={p.key} tabIndex={-1} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                      <PayeeAvatar p={p} size={38} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium" title={p.name}>{p.name}</span>
                        <span className="num block text-xs text-muted-foreground">{p.n} payments · {baht(p.amt)}{ql && (r ? ` · ${r.n} in last ${LOOKBACK} days` : ' · none lately, all-time average')}</span>
                      </span>
                      {on ? <span className="inline-flex items-center gap-1 text-xs text-pos"><Check className="size-4" />On your list</span> : (
                        <span className="flex gap-1.5">
                          <button type="button" aria-label={`Add ${p.name}, daily ${baht(perDay)}`} onClick={(e) => { park(e); add({ name: p.name, amount: perDay, every: 'day', key: p.key }) }}
                            className="rounded-full border px-3 py-1.5 text-xs transition hover:bg-muted active:scale-95 pointer-coarse:min-h-11">
                            Daily <span className="num text-muted-foreground">{baht(perDay)}</span></button>
                          <button type="button" aria-label={`Add ${p.name}, monthly ${baht(perMo)}`} onClick={(e) => { park(e); add({ name: p.name, amount: perMo, every: 'month', key: p.key }) }}
                            className="rounded-full border px-3 py-1.5 text-xs transition hover:bg-muted active:scale-95 pointer-coarse:min-h-11">
                            Monthly <span className="num text-muted-foreground">{baht(perMo)}</span></button>
                        </span>
                      )}
                    </li>
                  )
                })}
              </ul>
            </CardContent>
          </Card>
        </Reveal>
      </div>
    </div>
  )
}
