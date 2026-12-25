import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { FIRST, LAST, baht, idx, monthLabel, monthName, monthStory, monthsBack, payeeKey, payeeName, pctOf, rateTable, signed, useLedger, type Change, type RateRow, type Tx } from '@/lib/ledger'
import { goTo } from '@/lib/nav'
import { TxDrawer } from '@/components/ledger/tx-drawer'
import { InfoTip } from '@/components/ledger/info'
import { cn } from '@/lib/utils'

export function Index({ r, usual }: { r: number; usual: number | null }) {
  const v = idx(r, usual)
  if (v == null) return <>—</>
  return <span className={cn(v > 1.15 ? 'text-neg' : v < 0.85 && 'text-pos')}>{v.toFixed(2)}×</span>
}

const PRESETS: [number, string][] = [[3, '3 mo'], [4, '4 mo'], [6, '6 mo'], [12, '12 mo'], [0, 'All']]

// A bank description nobody named yet: the drawer it opens holds the label form.
const Unnamed = ({ tx }: { tx: Tx }) => (payeeName(tx) !== payeeKey(tx) ? <span className="hidden shrink-0 text-xs text-brand sm:inline">Add a label</span> : null)

// Under a month's row: what made it differ from usual, its biggest payments, and the way to all of them.
function MonthStory({ k, story: s, onTx, onShow }: {
  k: string; story: ReturnType<typeof monthStory>; onTx: (t: Tx) => void; onShow: (month: string) => void
}) {
  const name = monthLabel(k)
  if (!s.n) return <p className="p-4 text-sm"><b>{name}: </b>no records at all. A statement is probably missing, so this isn't a month without spending. Add it with Add statements.</p>
  const movers = s.diff == null ? [] : (s.diff > 0 ? s.up : s.down).slice(0, 2)
  const most = Math.abs(movers.reduce((a, c) => a + c.diff, 0)) >= Math.abs(s.diff ?? 0) / 2   // else many small ones did it
  const row = 'flex w-full items-center gap-3 px-3 py-2 text-left text-sm'
  const change = (c: Change) => (
    <li key={c.key}>
      <button type="button" onClick={() => onTx(c.tx)} className={cn(row, 'transition hover:bg-muted')}>
        <span className="min-w-0 truncate" title={c.name}>{c.name}</span>
        {c.isNew && <span className="shrink-0 rounded-full border px-1.5 text-xs text-muted-foreground">new</span>}
        <Unnamed tx={c.tx} />
        <span className={cn('num ml-auto shrink-0', c.diff > 0 ? 'text-neg' : 'text-pos')}>{signed(c.diff)}</span>
      </button>
    </li>
  )
  return (
    <div className="space-y-4 p-4">
      <p className="text-sm">
        <b>{name}: </b>
        {s.diff == null ? 'no other month to compare with yet.'
          : Math.abs(s.diff) < 1 ? 'the same as usual.'
          : <><b className="num">{baht(s.diff)}</b> {s.diff > 0 ? 'more' : 'less'} than usual.
            {movers.length > 0 && <> {most ? 'Mostly' : 'Biggest changes:'} {movers.map((c, i) => <Fragment key={c.key}>{i > 0 && ' and '}{c.name} (<span className="num">{signed(c.diff)}</span>)</Fragment>)}.</>}</>}
        {s.inc && <> Income was <b className="num">{baht(s.inc.got)}</b>, <span className="num">{baht(s.inc.diff)}</span> {s.inc.diff > 0 ? 'above' : 'below'} usual.</>}
      </p>
      <div className={cn('grid gap-4', s.diff != null && 'md:grid-cols-2')}>
        {s.diff != null && (
          <div className="min-w-0">
            <p className="eyebrow mb-2">What changed</p>
            <ul className="divide-y overflow-hidden rounded-xl border bg-card">
              {[...s.up, ...s.down].map(change)}
              <li className={cn(row, 'text-muted-foreground')}>Everything else<span className="num ml-auto">{signed(s.rest)}</span></li>
            </ul>
          </div>
        )}
        <div className="min-w-0">
          <p className="eyebrow mb-2">Biggest payments</p>
          <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {!s.top.length && <li className={cn(row, 'text-muted-foreground')}>No spending.</li>}
            {s.top.map((t, i) => (
              <li key={i}>
                <button type="button" onClick={() => onTx(t)} className={cn(row, 'transition hover:bg-muted')}>
                  <span className="num w-12 shrink-0 text-xs text-muted-foreground">{+t.date.slice(8, 10)} {monthName(t.date)}</span>
                  <span className="min-w-0 truncate" title={payeeName(t)}>{payeeName(t)}</span>
                  <Unnamed tx={t} />
                  <span className="num ml-auto shrink-0">{baht(t.amt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <button type="button" onClick={() => { onShow(k); goTo('transactions') }}
        className="inline-flex items-center gap-1.5 rounded-full border bg-card px-4 py-2 text-sm transition hover:bg-muted active:scale-95">
        See all {s.n} transaction{s.n === 1 ? '' : 's'} in {name}<ArrowRight className="size-4" /></button>
    </div>
  )
}

export function SpendRate({ onShow }: { onShow: (month: string) => void }) {
  const [from, setFrom] = useState(monthsBack(4))
  const [to, setTo] = useState(LAST)
  const [cash, setCash] = useState(false)
  // New data: a range that ended at the newest record follows it to the new newest record.
  const v = useLedger()
  const last = useRef(LAST)
  useEffect(() => { setTo((t) => (t === last.current ? LAST : t)); last.current = LAST }, [v])
  const bad = !from || !to || from > to
  const none = !bad && (to < FIRST || from > LAST)   // nothing recorded then: no days to count
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- v: the data the helper reads changed (live swap)
  const t = useMemo(() => (bad || none ? null : rateTable(from, to, cash)), [bad, none, from, to, cash, v])

  const [open, setOpen] = useState('')   // the month whose story is shown
  const [tx, setTx] = useState<Tx | null>(null)
  const story = useMemo(() => {
    const m = t?.months.find((x) => x.k === open)
    return t && m ? monthStory(m, t.base, t.usual, cash) : null
  }, [t, open, cash])

  const line = (k: string, label: React.ReactNode, r: RateRow, usual: number | null, total?: boolean) => (
    <TableRow key={k} className={cn(total ? 'border-t-2 font-semibold' : 'cursor-pointer')}
      onClick={total ? undefined : () => setOpen(open === k ? '' : k)}>
      <TableCell>{label}</TableCell>
      <TableCell className="num text-right">{r.days}</TableCell>
      <TableCell className="num text-right">{baht(r.spend)}</TableCell>
      <TableCell className="num text-right">{baht(r.rate)}</TableCell>
      <TableCell className="num text-right"><Index r={r.rate} usual={usual} /></TableCell>
      <TableCell className="num text-right">{baht(r.inc)}</TableCell>
      <TableCell className="num text-right">{pctOf(r.out, r.inc)}</TableCell>
    </TableRow>
  )

  return (
    <section id="spend-rate" className="scroll-mt-20 space-y-4">
      <div>
        <h2 className="flex items-center gap-1.5 text-2xl tracking-tight sm:text-3xl">Spend rate by period
          <InfoTip>
            ฿/day = spending ÷ calendar days{t?.clipped ? ` (counted up to the last record, ${LAST})` : ''}. "vs usual" = that ÷ your usual rate:
            above 1× is faster than usual. Payments you marked “not spending” are never counted. Out ÷ in = all money out ÷ income.
          </InfoTip>
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t && (t.usual == null ? 'No data in this range.'
            : <>Your usual rate is <b className="num text-foreground">{baht(t.usual)}/day</b> (the median of {t.nPrior}{t.own ? ' months in this range' : ' earlier months'}). Tap a month to see what happened.</>)}
        </p>
      </div>
      <Card data-od-id="spend-rate">
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            <label className="flex items-center gap-2">From
              <Input type="date" className="w-40!" min={FIRST} max={LAST} value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="flex items-center gap-2">To
              <Input type="date" className="w-40!" min={FIRST} max={LAST} value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
            <div className="flex flex-wrap gap-1">
              {PRESETS.map(([n, l]) => (
                <Button key={l} size="sm" variant="outline"
                  onClick={() => { setFrom(n ? monthsBack(n) : FIRST); setTo(LAST) }}>{l}</Button>
              ))}
            </div>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={cash} onChange={(e) => setCash(e.target.checked)} />
              Count cash, lending &amp; stock as spending
            </label>
          </div>
          <div className="@container overflow-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em]">
                  <TableHead>Period</TableHead>
                  {['Days', 'Spending', '฿ / day', 'vs usual', 'Income', 'Out ÷ in'].map((h) => (
                    <TableHead key={h} className="text-right">{h}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {!t && <TableRow><TableCell colSpan={7} className="py-10 text-center text-muted-foreground">{none ? `No records in these dates. Yours run from ${FIRST} to ${LAST}.` : 'Pick a start date on or before the end date.'}</TableCell></TableRow>}
                {t?.months.map((m) => (
                  <Fragment key={m.k}>
                    {/* the whole row is clickable; the button (its click bubbles up to the row) is for the keyboard */}
                    {line(m.k, <button type="button" aria-expanded={open === m.k} aria-label={`What happened in ${monthLabel(m.k)}`} className="inline-flex cursor-pointer items-center gap-1.5">
                      <ChevronDown className={cn('size-4 text-muted-foreground transition-transform', open !== m.k && '-rotate-90')} />
                      {monthLabel(m.k)}{(m.empty || m.partial) && <small className="text-muted-foreground">{m.empty ? 'no records' : 'partial'}</small>}
                    </button>, m, m.empty ? null : t.usual)}
                    {open === m.k && story && (
                      <TableRow className="bg-muted/40 hover:bg-muted/40!" data-od-id="month-story">
                        <TableCell colSpan={7} className="p-0! whitespace-normal!">
                          {/* as wide as the card, not the table: on a phone the table scrolls sideways, this stays put */}
                          <div className="sticky left-0 w-[100cqw]"><MonthStory k={m.k} story={story} onTx={setTx} onShow={onShow} /></div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                ))}
                {t && line('total', 'Whole range', t.total, t.usual, true)}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
      <TxDrawer tx={tx} onClose={() => setTx(null)} />
    </section>
  )
}
