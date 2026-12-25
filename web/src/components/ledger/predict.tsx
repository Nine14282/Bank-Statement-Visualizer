import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { FIRST, LAST, TX, addDays, balanceNow, bankName, baht, daysBetween, onData, rateRow, runway, useLedger } from '@/lib/ledger'
import { InfoTip } from '@/components/ledger/info'
import { cn } from '@/lib/utils'

// Current money = every account's last printed balance + later rows that carry none (payment-notice emails).
const now = () => {
  const { total, parts } = balanceNow(TX)
  return parts.length ? { bal: total, parts } : null
}
let NOW = now()
onData(() => { NOW = now() })

// The real date (local), re-checked every minute so an open tab rolls over at midnight.
const todayStr = () => new Date().toLocaleDateString('en-CA')
function useToday() {
  const [d, setD] = useState(todayStr)
  useEffect(() => { const id = setInterval(() => setD(todayStr()), 60_000); return () => clearInterval(id) }, [])
  return d
}

const WINDOWS: [number, string][] = [[-1, 'This month'], [7, '7 days'], [14, '14 days'], [30, '30 days'], [90, '90 days'], [0, 'All']]
const SCENARIOS = [0.5, 0.75, 1, 1.25, 1.5]
const perDay = (n: number) => (n < 0 ? '−' : '') + baht(n)   // baht() drops the sign; a negative net rate is income

export function Predict() {
  const [days, setDays] = useState(30)
  const [cash, setCash] = useState(false)
  const [net, setNet] = useState(false)
  const real = useToday()
  useLedger()
  const now = NOW            // a local: NOW is reassigned by a live swap, so TypeScript can't narrow it
  if (!now) return null

  // Windows end today, not at the last record: days with no record count as days with no spending
  // (payment emails keep the ledger near-current). -1 = this month so far, 0 = all; never start before the first record.
  const today = real > LAST ? real : LAST
  const start = days < 0 ? today.slice(0, 8) + '01' : days ? addDays(today, 1 - days) : FIRST
  const t = rateRow(start > FIRST ? start : FIRST, today, cash)
  const rate = (net ? t.spend - t.earn : t.spend) / t.days  // ฿/day leaving the account (negative: more comes in than goes out)
  const stale = daysBetween(LAST, today)  // days since the newest record
  const left = (r: number) => runway(now.bal, r, stale, LAST).days   // null = never runs out
  const until = (r: number) => runway(now.bal, r, stale, LAST).until
  const main = left(rate)

  return (
    <section id="predict" className="scroll-mt-20 space-y-4">
      <div>
        <h2 className="flex items-center gap-1.5 text-2xl tracking-tight sm:text-3xl">How long will my money last?
          <InfoTip>
            Current money ÷ spending per day, assuming the rate stays flat. Money: {now.parts.map((p) => `${bankName(p.bank)} ${baht(p.bal)} (statement to ${p.at}${p.est ? ' + payment emails' : ''})`).join(' · ')}.
            {stale > 0 ? ` The newest record is ${stale} day${stale === 1 ? '' : 's'} old; those days are assumed spent at the same rate.` : ''} Transfers between your own accounts don't count.
          </InfoTip>
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">A rough guide, not a forecast · today {today}, newest record {LAST}</p>
      </div>
      <Card data-od-id="predict">
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            <span>Rate from the last</span>
            <div className="flex flex-wrap gap-1">
              {WINDOWS.map(([n, l]) => (
                <Button key={l} size="sm" variant={days === n ? 'default' : 'outline'} onClick={() => setDays(n)}>{l}</Button>
              ))}
            </div>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={cash} onChange={(e) => setCash(e.target.checked)} />
              Count cash, lending &amp; stock as spending
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={net} onChange={(e) => setNet(e.target.checked)} />
              Subtract income (net rate)
            </label>
          </div>

          <div className="grid gap-4 border-y py-4 sm:grid-cols-3">
            <div>
              <div className="eyebrow">Current money</div>
              <div className="display mt-1 text-3xl">{baht(now.bal)}</div>
            </div>
            <div>
              <div className="eyebrow">{net ? 'Net burn' : 'Spending'} / day</div>
              <div className="display mt-1 text-3xl">{perDay(rate)}</div>
              <div className="text-xs text-muted-foreground">over {t.days} day{t.days === 1 ? '' : 's'} up to {today}</div>
            </div>
            <div>
              <div className="eyebrow">Will last</div>
              <div className={cn('display mt-1 text-3xl', main != null && main < 14 && 'text-neg')}>
                {main == null ? 'Not running out' : `${main} day${main === 1 ? '' : 's'}`}
              </div>
              <div className="text-xs text-muted-foreground">
                {main == null ? (rate > 0 ? 'over 100 years at this rate' : net ? 'income is at least what you spend' : 'no spending in these days') : now.bal <= 0 ? 'balance is already empty' : `until about ${until(rate)}`}
              </div>
            </div>
          </div>

          <div className="overflow-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em]">
                  <TableHead>If spending is…</TableHead>
                  {['฿ / day', 'Lasts', 'Until'].map((h) => <TableHead key={h} className="text-right">{h}</TableHead>)}
                </TableRow>
              </TableHeader>
              <TableBody>
                {SCENARIOS.map((m) => {
                  const d = left(rate * m)
                  return (
                    <TableRow key={m} className={cn(m === 1 && 'font-semibold')}>
                      <TableCell>{m === 1 ? 'Same as now' : m < 1 ? `${Math.round((1 - m) * 100)}% less` : `${Math.round((m - 1) * 100)}% more`}</TableCell>
                      <TableCell className="num text-right">{perDay(rate * m)}</TableCell>
                      <TableCell className="num text-right">{d == null ? '∞' : `${d} day${d === 1 ? '' : 's'}`}</TableCell>
                      <TableCell className="num text-right">{until(rate * m)}</TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </section>
  )
}
