import { useSyncExternalStore } from 'react'
import { bankName } from '@/lib/banks'
import type { PlanItem } from '@/lib/plan'
export type Tx = { date: string; desc: string; cat: string; amt: number; bal: number | null; bank: string; label?: string; skip?: boolean }   // skip: money out you don't count as spending
export type Gaps = { months: string[]; breaks: { after: string; before: string; missing: number; bank?: string }[] }
// theme / plan: picked in the setup wizard (THEME setting, workspace/expected.json); absent in older ledgers.
// page: id of the app build the data was written for (build_dashboard.py); a different one means reload for new code.
// build: the stamp of the build that wrote this data (= version.js __BUILD); live updates compare against it (main.tsx).
export type Meta = { account: string; name: string; from: string; to: string; n: number; gaps: Gaps; theme?: string; plan?: PlanItem[]; page?: string; build?: number }

// The ledger is not part of the build: build_dashboard.py writes it into the page's <script id="ledger-data"> tag
// (the vite dev server does the same from src/data/ledger.json). So the committed prebuilt page holds no data, and
// users need no Node: null (the untouched placeholder) = no data yet, and the app shows its empty state.
// A rebuild while the page is open swaps in new data without a reload (setData below, called from main.tsx). These are
// `let` on purpose: an ES module import is a live binding, so every importer reads the new values after a swap.
type Data = { meta: Meta; tx: Tx[] }
const EMPTY: Data = { meta: { account: '', name: '', from: '', to: '', n: 0, gaps: { months: [], breaks: [] } }, tx: [] }
export let DATA: Data = JSON.parse(document.getElementById('ledger-data')?.textContent || 'null') ?? EMPTY
export let TX = DATA.tx

/* ---------- your own labels: "description contains X" -> label (+ optional category), kept in this browser ---------- */
export type Rule = { match: string; label: string; cat?: string; skip?: boolean; only?: string }   // skip: its money out isn't spending; only: just the row with this txKey, not every match
const RULES_KEY = 'ledger-label-rules'
// Anything saved that isn't a list of {match, label} (hand-edited, an older shape) is dropped: a bad value here would
// throw while the page loads, and the Custom tab where it could be fixed would never open.
export let RULES: Rule[] = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(RULES_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((r): r is Rule => !!r && typeof r.match === 'string' && typeof r.label === 'string') : []
  } catch { return [] }
})()
// Krungthai prints a shop's QR payment as "004-BILLERID": the shop's bank, the same for every shop of that bank. Where a
// payment email named the shop, update_statement.py added it; the rest can only be named one payment at a time.
const NO_SHOP = /(\d{3})-BILLERID$/
const QR_BANKS: Record<string, string> = { '002': 'Bangkok Bank', '004': 'KBank', '006': 'Krungthai', '011': 'ttb', '014': 'SCB', '025': 'Krungsri', '030': 'GSB', '034': 'BAAC' }
export const noShop = (text: string) => NO_SHOP.test(text.trim())
// Single transactions you don't count as spending (the drawer's button), for a payee whose other payments are.
// ponytail: bank + minute + amount, so same-minute twins go together, and a payment email's row counts again if its
// statement posts it at another minute; store the ledger's transaction ID instead if that bites (it isn't in the page yet)
const SKIP_KEY = 'ledger-not-spending'
export const txKey = (t: Tx) => `${t.bank}|${t.date}|${t.amt}`
let SKIPPED = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(SKIP_KEY) ?? '[]')
    return new Set<string>(Array.isArray(v) ? v.filter((k) => typeof k === 'string') : [])
  } catch { return new Set<string>() }
})()
export const skippedAlone = (t: Tx) => SKIPPED.has(txKey(t))
// When several labels match one description the narrowest wins: the one whose text appears in the fewest rows (newest
// on a tie), so a label for one wallet ("คนละครึ่ง") is not hidden by one for every wallet ("True Money"). Not the
// longest text: there the Thai name is the shorter one.
// All of it is worked out once per dataset (applyRules) and looked up afterwards: rows × labels is too slow to redo for
// every row on screen or key typed.
let facts = new Map<Tx, { d: string; shopless: boolean; cat: string }>()   // what a label is matched against; cat: the bank's own, before any label's
let hits = new Map<Rule, Tx[]>()   // rows each label's text appears in
let winner = new Map<Tx, Rule>()
const factOf = (t: Tx) => facts.get(t) ?? { d: t.desc.toLowerCase(), shopless: noShop(merchant(t.desc)), cat: t.cat }
// A label for one payment beats them all. A label on the "004-BILLERID" text leaves out the shops whose name is known.
const matcher = (r: Rule) => {
  if (r.only) return (t: Tx) => txKey(t) === r.only
  const m = r.match.toLowerCase(), wide = noShop(r.match)
  return (t: Tx) => { const f = factOf(t); return !!m && f.d.includes(m) && (!wide || f.shopless) }
}
const beats = (r: Rule, best?: Rule) => !best || (!!r.only === !!best.only ? hits.get(r)!.length <= hits.get(best)!.length : !!r.only)
// A row from before a live swap (an open drawer) isn't in the lookup: matched on the spot.
export const ruleFor = (t: Tx) => facts.has(t) ? winner.get(t)
  : RULES.reduce<Rule | undefined>((best, r) => (matcher(r)(t) && beats(r, best) ? r : best), undefined)
// Rows a rule's text appears in, whether or not it is the one that wins there.
export const rowsFor = (r: Rule) => hits.get(r) ?? TX.filter(matcher(r))
const applyRules = () => {  // applied once per dataset and label change, so every total, chart and search sees it
  facts = new Map(TX.map((t) => [t, factOf(t)]))   // a row already known keeps its facts: its cat may be a label's by now
  hits = new Map(RULES.map((r) => [r, TX.filter(matcher(r))]))
  winner = new Map()
  for (const [r, rows] of hits) for (const t of rows) if (beats(r, winner.get(t))) winner.set(t, r)
  for (const t of TX) {
    const r = ruleFor(t)
    t.label = r?.label
    t.cat = r?.cat || facts.get(t)!.cat
    t.skip = (t.amt < 0 && (r?.skip === true || skippedAlone(t))) || undefined
  }
}
// Saved labels apply in place, like a live data swap: the year, the search, the page and an open drawer all stay. The
// rows are the same objects in a new array, so whatever depends on TX recomputes. False: the browser refused to save.
const store = (key: string, v: unknown) => {
  try { localStorage.setItem(key, JSON.stringify(v)); return true } catch { alert('This browser blocks saving labels.'); return false }
}
const relabel = () => { TX = [...TX]; applyRules(); changed() }
export const saveRules = (rules: Rule[]) => {
  if (!store(RULES_KEY, rules)) return false
  RULES = rules
  relabel()
  return true
}
export const skipAlone = (t: Tx, on: boolean) => {
  const next = new Set(SKIPPED)
  if (on) next.add(txKey(t)); else next.delete(txKey(t))
  if (!store(SKIP_KEY, [...next])) return false
  SKIPPED = next
  relabel()
  return true
}
// KTB marks a payment made after its nightly cut-off (~23:00) with "~ Future Amount: 65 ~ Tran: MORPSW": the
// statement shows it posted ~01:30-02:30 the next day (unless a payment email supplied the real time, see
// update_statement.py). descOf hides that bank code for display; matching still uses the full desc.
const FUTURE = /\s*~?\s*Future\s+Amount:\s*[\d.,]*\s*~\s*Tran:\s*\S+\s*$/
export const lateNight = (t: Tx) => FUTURE.test(t.desc)
export const descOf = (t: Tx) => t.desc.replace(FUTURE, '')
export const LATE_NOTE = 'Paid after the bank’s nightly cut-off (about 23:00). The statement posts it early the next morning; the time shown is the payment email’s when there is one.'
// Default text to match on: the merchant/recipient part of a payment-email row, else the whole description.
// Without KTB's "~ Future Amount: 65 ~ Tran: X" tail: it holds the amount, so late-night payments to one payee would be one payee each.
export const merchant = (desc: string) => (desc.split(' (email) ')[1] ?? desc).replace(FUTURE, '')
applyRules()   // here, not above: it needs merchant
export let META = DATA.meta
export let YEARS = [...new Set(TX.map((r) => r.date.slice(0, 4)))].sort()
export let FIRST = META.from.slice(0, 10)
export let LAST = META.to.slice(0, 10)

// Live data swap. Module-level caches derived from TX re-derive in onData; components that read the data call
// useLedger(), which re-renders them on a swap (memo'd ones too). It returns TX (a new array per swap): the dependency
// their useMemos recompute on.
let version = 0
const listeners = new Set<() => void>()
const derived: (() => void)[] = []
export const onData = (fn: () => void) => { derived.push(fn) }
export function setData(d: Data | null) {
  DATA = d ?? EMPTY
  TX = DATA.tx
  META = DATA.meta
  YEARS = [...new Set(TX.map((r) => r.date.slice(0, 4)))].sort()
  FIRST = META.from.slice(0, 10)
  LAST = META.to.slice(0, 10)
  applyRules()
  changed()
}
function changed() {
  for (const fn of derived) fn()
  version++
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
export const useLedger = () => { useSyncExternalStore(subscribe, () => version); return TX }

export { bankName }
// Money moved between your own accounts: left out of income, expenses and spend rate (it nets to zero).
export const OWN = 'Own transfer'

// Money in each account after `rows`: per bank, the last printed balance plus later rows that carry none
// (payment-notice emails). Manual entries are cash, not in any account.
export function balanceNow(rows: Tx[]) {
  const last = new Map<string, { bank: string; bal: number; at: string; est: boolean }>()
  for (const r of rows) {
    if (r.bank === 'Manual') continue
    const b = last.get(r.bank)
    if (r.bal != null) last.set(r.bank, { bank: r.bank, bal: r.bal, at: r.date.slice(0, 10), est: false })
    else if (b) { b.bal += r.amt; b.est = true }
  }
  const parts = [...last.values()].map((p) => ({ ...p, bal: round2(p.bal) }))
  return { total: round2(parts.reduce((a, p) => a + p.bal, 0)), parts }
}

export const round2 = (n: number) => Math.round(n * 100) / 100
// One formatter for every amount: toLocaleString with options builds a new one per call (it showed up in profiles).
const TWO_DP = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const baht = (n: number) => '฿' + TWO_DP.format(Math.abs(n))
export const signed = (n: number) => (n < 0 ? '−' : '+') + baht(n)

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const monthName = (m: string) => MONTHS[+m.slice(5, 7) - 1]
export const monthLabel = (m: string) => `${monthName(m)} '${m.slice(2, 4)}`

type Cat = { cat: string; amt: number; n: number }
type Flow = { out: number; nOut: number; in: number; nIn: number }

export function summarize(rows: Tx[]) {
  let inc = 0, exp = 0, nIn = 0, nOut = 0
  const months = new Map<string, { m: string; inc: number; exp: number }>()
  const ecat = new Map<string, [number, number]>()
  const icat = new Map<string, [number, number]>()
  const csum = new Map<string, [number, number]>()
  const banks = new Map<string, { bank: string; in: number; out: number; nIn: number }>()
  const bump = (m: Map<string, [number, number]>, k: string, v: number) => {
    const a = m.get(k) ?? [0, 0]
    a[0] += v
    a[1]++
    m.set(k, a)
  }
  for (const r of rows) {
    if (r.cat === OWN) continue
    const mo = r.date.slice(0, 7)
    const m = months.get(mo) ?? { m: mo, inc: 0, exp: 0 }
    months.set(mo, m)
    bump(csum, r.cat, r.amt)
    const b = banks.get(r.bank) ?? { bank: r.bank, in: 0, out: 0, nIn: 0 }
    banks.set(r.bank, b)
    if (r.amt >= 0) { b.in += r.amt; b.nIn++ } else b.out -= r.amt
    if (r.amt >= 0) { inc += r.amt; nIn++; m.inc += r.amt; bump(icat, r.cat, r.amt) }
    else { exp -= r.amt; nOut++; m.exp -= r.amt; bump(ecat, r.cat, -r.amt) }
  }
  const catlist = (d: Map<string, [number, number]>): Cat[] =>
    [...d].map(([cat, v]) => ({ cat, amt: round2(v[0]), n: v[1] }))
  const flow = (o: string, i: string): Flow => {
    const a = csum.get(o) ?? [0, 0], b = csum.get(i) ?? [0, 0]
    return { out: round2(-a[0]), nOut: a[1], in: round2(b[0]), nIn: b[1] }
  }
  // Opening = each account's balance before its first row; balance series = sum of every account's latest balance.
  const first = new Map<string, number>(), latest = new Map<string, number>()
  const balance: { t: number; date: string; b: number }[] = []
  for (const r of rows) if (r.bal != null && !first.has(r.bank)) first.set(r.bank, r.bal - r.amt)
  // A bank whose first row comes later is already worth its opening balance before it: the series must not step up then.
  for (const [bank, b] of first) latest.set(bank, b)
  for (const r of rows) {
    if (r.bal == null) continue   // manual / payment-email rows carry no balance
    latest.set(r.bank, r.bal)
    balance.push({ t: new Date(r.date.replace(' ', 'T')).getTime(), date: r.date, b: round2([...latest.values()].reduce((a, v) => a + v, 0)) })
  }
  const now = balanceNow(rows)
  return {
    n: rows.length, inc: round2(inc), exp: round2(exp), net: round2(inc - exp), nIn, nOut,
    open: round2([...first.values()].reduce((a, v) => a + v, 0)),
    close: now.total,
    to: rows.at(-1)?.date.slice(0, 10),   // the day `close` is as of
    closeParts: now.parts,
    // money in / out per bank, biggest source of income first
    banks: [...banks.values()].map((b) => ({ ...b, in: round2(b.in), out: round2(b.out) })).sort((a, b) => b.in - a.in),
    months: [...months.values()].sort((a, b) => (a.m < b.m ? -1 : 1))
      .map((m) => ({ m: m.m, inc: round2(m.inc), exp: round2(m.exp), net: round2(m.inc - m.exp) })),
    ecat: catlist(ecat), icat: catlist(icat),
    cash: flow('Cash withdrawal', 'Cash deposit'),
    lend: flow('Lent out', 'Loan repaid to me'),
    stock: flow('Stock investment', 'Stock return'),
    balance,
  }
}
export type Summary = ReturnType<typeof summarize>

/* ---------- spend rate (฿/day per month inside a date range) ---------- */
const NOT_SPEND = new Set(['Cash withdrawal', 'Lent out', 'Stock investment'])  // own money moving, not consumed
const NOT_EARNED = new Set(['Cash deposit', 'Loan repaid to me', 'Stock return'])  // the same money coming back: not income
// "Spending" everywhere (spend rate, this month, how long money lasts): money out, less own transfers, what you marked
// as not spending (never, whatever `cash` says) and, unless `cash`, own money moving. "Expenses" is all money out.
const isSpend = (t: Tx, cash: boolean) => t.amt < 0 && t.cat !== OWN && !t.skip && (cash || !NOT_SPEND.has(t.cat))
const utcDay = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5
export const daysBetween = (a: string, b: string) => utcDay(b) - utcDay(a)
export const addDays = (d: string, n: number) => new Date((utcDay(d) + n) * 864e5).toISOString().slice(0, 10)
const mEnd = (k: string) => new Date(Date.UTC(+k.slice(0, 4), +k.slice(5), 0)).toISOString().slice(0, 10)
const median = (a: number[]) => {
  const s = [...a].sort((x, y) => x - y), h = s.length >> 1
  return s.length ? (s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2) : null
}

export function monthsBack(n: number) {
  let y = +LAST.slice(0, 4), m = +LAST.slice(5, 7) - (n - 1)
  while (m < 1) { m += 12; y-- }
  return `${y}-${String(m).padStart(2, '0')}-01`
}

// earn: income without the money coming back (cash deposited, a loan repaid, a stock sold) unless cash counts as spending.
export type RateRow = { days: number; spend: number; inc: number; earn: number; out: number; rate: number }

export function rateRow(a: string, b: string, cash: boolean): RateRow {
  let spend = 0, inc = 0, earn = 0, out = 0
  for (const t of TX) {
    const d = t.date.slice(0, 10)
    if (d < a || d > b || t.cat === OWN) continue
    if (t.amt > 0) { inc += t.amt; if (cash || !NOT_EARNED.has(t.cat)) earn += t.amt }
    else { out -= t.amt; if (isSpend(t, cash)) spend -= t.amt }
  }
  const days = utcDay(b) - utcDay(a) + 1
  return { days, spend, inc, earn, out, rate: spend / days }
}

export type Span = { k: string; a: string; b: string }   // a month, and the days of it that count
export function rateTable(from: string, to: string, cash: boolean) {
  if (from < FIRST) from = FIRST  // nor the days before the first record
  const end = to < LAST ? to : LAST  // never count days after the last record as zero spending
  // "Usual" = median ฿/day of the calendar months before the range
  const before = new Set(TX.filter((t) => t.date < from.slice(0, 8) + '01').map((t) => t.date.slice(0, 7)))  // not From's own month
  const earlier: Span[] = [...before].map((k) => ({ k, a: k + '-01' > FIRST ? k + '-01' : FIRST, b: mEnd(k) }))
  const prior = earlier.map((m) => rateRow(m.a, m.b, cash).rate)
  // empty: no record at all that month (a missing statement, most likely), so it says nothing about spending
  const seen = new Set(TX.map((t) => t.date.slice(0, 7)))
  const months: (RateRow & Span & { partial: boolean; empty: boolean })[] = []
  for (let k = from.slice(0, 7); k <= end.slice(0, 7);) {
    const a = k + '-01' > from ? k + '-01' : from
    const b = mEnd(k) < end ? mEnd(k) : end
    months.push({ k, a, b, empty: !seen.has(k), partial: a > k + '-01' || b < mEnd(k), ...rateRow(a, b, cash) })
    let y = +k.slice(0, 4), m = +k.slice(5) + 1
    if (m > 12) { m = 1; y++ }
    k = `${y}-${String(m).padStart(2, '0')}`
  }
  const own = !prior.length  // no earlier months: compare against the range's own months
  const kept = months.filter((m) => !m.empty)
  const usual = median(own ? kept.map((m) => m.rate) : prior)
  return { months, base: own ? kept : earlier, total: rateRow(from, end, cash), usual, nPrior: own ? kept.length : prior.length, own, clipped: to > LAST }
}

// "What happened in that month" (Spend rate): the month against the same baseline months and usual rate as its row.
// A payee's usual = the median over the baseline months of what they got per day × this month's days (not paid = 0), so
// someone you rarely pay counts in full. `rest` is everything not listed: diff = the changes + rest, always.
// diff is null when no other month is there to compare with, or this one has no records at all (n = 0). inc: a whole month's income against the median month's,
// only when it is over 15% off.
export type Change = { key: string; name: string; diff: number; isNew: boolean; tx: Tx }
export function monthStory(m: Span & { partial: boolean }, base: Span[], usual: number | null, cash: boolean) {
  const spentIn = (s: Span) => TX.filter((t) => isSpend(t, cash)
    && t.date.slice(0, 10) >= s.a && t.date.slice(0, 10) <= s.b)
  const byPayee = (rows: Tx[]) => {
    const sums = new Map<string, { amt: number; tx: Tx }>()
    for (const t of rows) sums.set(payeeKey(t), { amt: (sums.get(payeeKey(t))?.amt ?? 0) - t.amt, tx: t })
    return sums
  }
  const len = (s: Span) => daysBetween(s.a, s.b) + 1
  const rows = spentIn(m)
  const top = [...rows].sort((a, b) => a.amt - b.amt).slice(0, 5)
  const n = TX.filter((t) => t.date.startsWith(m.k)).length
  const others = base.filter((s) => s.k !== m.k)
  if (!n || !others.length || usual == null) return { diff: null, up: [], down: [], rest: 0, inc: null, top, n }

  const now = byPayee(rows)
  const past = base.map((s) => ({ k: s.k, len: len(s), sums: byPayee(spentIn(s)) }))
  const lastTx = new Map([...past.flatMap((p) => [...p.sums]), ...now].map(([k, v]) => [k, v.tx]))
  const changes: Change[] = [...lastTx].map(([key, tx]) => ({
    key, tx, name: payeeName(tx),
    diff: round2((now.get(key)?.amt ?? 0) - median(past.map((p) => (p.sums.get(key)?.amt ?? 0) / p.len))! * len(m)),
    isNew: !past.some((p) => p.k !== m.k && p.sums.has(key)),
  }))
  const up = changes.filter((c) => c.diff >= 1).sort((a, b) => b.diff - a.diff).slice(0, 3)
  const down = changes.filter((c) => c.diff <= -1).sort((a, b) => a.diff - b.diff).slice(0, 2)
  const diff = round2(rows.reduce((a, t) => a - t.amt, 0) - usual * len(m))
  const rest = round2(diff - [...up, ...down].reduce((a, c) => a + c.diff, 0))

  const whole = others.filter((s) => s.a === s.k + '-01' && s.b === mEnd(s.k))
  const got = rateRow(m.a, m.b, cash).earn
  const usualInc = m.partial ? null : median(whole.map((s) => rateRow(s.a, s.b, cash).earn))
  const inc = usualInc && Math.abs(got / usualInc - 1) > 0.15 ? { got: round2(got), diff: round2(got - usualInc) } : null
  return { diff, up, down, rest, inc, top, n }
}

// "How long will my money last" (Predict): money as of LAST at `rate` ฿/day runs out on LAST + bal/rate; the days
// left count from today, `stale` days after LAST. A rate of 0 or less never runs out (days null, until '—').
// A rate so small it lasts over 100 years counts as never too (it would overflow the date).
export const runway = (bal: number, rate: number, stale: number, last: string) => {
  const d = rate > 0 ? Math.floor(bal / rate) : Infinity
  return bal <= 0 ? { days: 0, until: last }
    : d > 36500 ? { days: null, until: '—' }
    : { days: Math.max(0, d - stale), until: addDays(last, d) }
}

export const pctOf = (o: number, i: number) => (i > 0 ? ((o / i) * 100).toFixed(0) + '%' : '—')
export const idx = (r: number, usual: number | null) => (usual ? r / usual : null)

/* ---------- dashboard widgets ---------- */
// Money in / out per calendar day over the n days ending at the last record (own transfers left out).
export function daily(n: number) {
  const days = new Map<string, { d: string; in: number; out: number }>()
  for (let i = n - 1; i >= 0; i--) { const d = addDays(LAST, -i); days.set(d, { d, in: 0, out: 0 }) }
  for (const t of TX) {
    const r = days.get(t.date.slice(0, 10))
    if (!r || t.cat === OWN) continue
    if (t.amt >= 0) r.in += t.amt
    else r.out -= t.amt
  }
  return [...days.values()].map((r) => ({ ...r, in: round2(r.in), out: round2(r.out) }))
}

// Who you pay most often (or, with `inc`, who pays you). Key = your label, else the description's payee part
// (account numbers repeat per payee), so it also works as a search term for the transaction table.
export type Payee = { key: string; name: string; n: number; amt: number; last: Tx }
export const payeeKey = (t: Tx) => t.label ?? merchant(t.desc)
// What to call them: the key, or for a bare bank description with an account number its category and the last digits.
export const payeeName = (t: Tx) => {
  const key = payeeKey(t), qr = key.match(NO_SHOP)?.[1]
  if (qr && !t.label) return `Unknown shops · ${QR_BANKS[qr] ?? `bank ${qr}`} QR`
  const id = t.desc.match(/(\d{3,})\D*$/)?.[1]
  return t.label ?? (key !== t.desc || !id ? key : `${t.cat} ··${id.slice(-4)}`)
}
// `own`: keep own-account transfers too (the label editor must still list a payee the user filed as one).
export function payees(rows: Tx[], n: number, inc = false, own = false) {
  const m = new Map<string, Payee>()
  for (const t of rows) {
    if ((inc ? t.amt <= 0 : t.amt >= 0) || (t.cat === OWN && !own)) continue
    const key = payeeKey(t)
    const p = m.get(key) ?? { key, name: payeeName(t), n: 0, amt: 0, last: t }
    p.n++
    p.amt = round2(p.amt + Math.abs(t.amt))
    p.last = t
    m.set(key, p)
  }
  return [...m.values()].sort((a, b) => b.n - a.n).slice(0, n)
}

// Spending in the month of the last record so far; `keys` = payees on the expected-spending list, whose share is
// reported apart (the rest is unplanned). Planned counts only what `spent` counts (no cash, lending or stocks), so
// it is always a part of it.
export function thisMonth(keys: Set<string>) {
  const from = LAST.slice(0, 8) + '01', end = mEnd(LAST.slice(0, 7))
  const days = +end.slice(8)
  let planned = 0
  for (const t of TX) {
    if (isSpend(t, false) && t.date.slice(0, 10) >= from && keys.has(payeeKey(t))) planned -= t.amt
  }
  return { from, end, days, spent: rateRow(from, LAST, false).spend, planned: round2(planned), elapsed: +LAST.slice(8) / days }
}

// "MR. SOMCHAI JAIDEE" -> "Somchai" for the greeting; blank when the settings carry no name.
export const firstName = (() => {
  const w = META.name.replace(/^(mr|mrs|ms|miss|นางสาว|นาย|นาง)\.?\s*/i, '').split(/\s+/)[0] ?? ''
  return w && w[0].toUpperCase() + w.slice(1).toLowerCase()
})()

// Text that a spreadsheet would run as a formula (=, +, -, @, tab, CR first) gets a leading ' so it stays text.
// Only for text columns: the Amount / Balance numbers we format ourselves and must stay numbers.
export const csvText = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v)

// Rows as a spreadsheet-friendly CSV (BOM so Excel reads the Thai text).
export function toCsv(rows: Tx[]) {
  const q = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const head = ['Date', 'Description', 'Label', 'Category', 'Amount', 'Balance', 'Bank']
  const body = rows.map((t) => [t.date, csvText(t.desc), csvText(t.label ?? ''), csvText(t.cat), t.amt.toFixed(2),
    t.bal == null ? '' : t.bal.toFixed(2), csvText(bankName(t.bank))].map(q).join(','))
  return '﻿' + [head.join(','), ...body].join('\n')
}

// Page buttons: the first, the last, and `near` pages each side of the current one; a gap becomes '…'.
export function pageItems(page: number, count: number, near: number) {
  const out: (number | '…')[] = []
  for (let p = 1; p <= count; p++) {
    if (p === 1 || p === count || Math.abs(p - page) <= near) out.push(p)
    else if (out.at(-1) !== '…') out.push('…')
  }
  return out
}
