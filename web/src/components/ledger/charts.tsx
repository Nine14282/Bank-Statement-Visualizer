import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { linePath, nearest, niceTicks, smoothPath, type Pt } from '@/lib/chart'
import { baht, daily, monthLabel, type Summary } from '@/lib/ledger'

// Plain SVG, drawn at the size the chart has on screen (useSize), so text and strokes never stretch.

// Axis money: ฿0, ฿500, ฿5.5k, ฿22k
const k = (v: number) => (Math.abs(v) >= 1000 ? `฿${+(v / 1000).toFixed(1)}k` : `฿${v}`)
const day = (d: string) => `${+d.slice(8)} ${monthLabel(d).split(' ')[0]}`
const tick = { fontFamily: 'var(--font-mono)', fontSize: 11 }
const LABEL = 64   // width an x label needs, gap included: "Jan ’24" in mono 11px

function useSize() {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current!
    const read = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }))
    read()   // before the first paint
    const o = new ResizeObserver(read)
    o.observe(el)
    return () => o.disconnect()
  }, [])
  return { ref, ...size }
}

// The point being looked at: under the mouse or a finger (it stays after a tap, until you tap elsewhere), or picked with
// the arrow keys. xs = each point's x on screen.
function useHover(xs: number[]) {
  const [at, setAt] = useState<number | null>(null)
  const move = (e: PointerEvent) => { if (xs.length) setAt(nearest(xs, e.clientX - e.currentTarget.getBoundingClientRect().left)) }
  const clear = () => setAt(null)
  const on = at != null && at < xs.length ? at : null   // the data can shrink under it (another range or year)
  return [on, {
    tabIndex: 0,
    onPointerMove: move, onPointerDown: move,
    onPointerLeave: (e: PointerEvent) => { if (e.pointerType === 'mouse') clear() },
    onBlur: clear,
    onKeyDown: (e: KeyboardEvent) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
      if (!step || !xs.length) return
      e.preventDefault()
      setAt(on == null ? (step > 0 ? 0 : xs.length - 1) : Math.min(xs.length - 1, Math.max(0, on + step)))
    },
  }] as const
}

type Series = { id: string; color: string; ys: number[]; width: number; dash?: string }
const M = { top: 8, left: 54, bottom: 30 }   // room for the axis labels

// Lines over a shared x, each with a soft gradient under it, money on the y axis, and a card for the point looked at.
// at: each point's place along the axis, 0..1. labels: x labels, by the same place.
function Lines({ label, at, series, labels, tip, smooth, pad }: {
  label: string; at: number[]; series: Series[]; labels: (width: number) => { at: number; text: string }[]
  tip: (i: number) => ReactNode; smooth?: boolean; pad: [left: number, right: number]
}) {
  const { ref, w, h } = useSize()
  const x0 = M.left + pad[0], pw = Math.max(0, w - x0 - pad[1]), bottom = h - M.bottom
  const xs = useMemo(() => at.map((a) => x0 + a * pw), [at, x0, pw])
  const [on, hover] = useHover(xs)
  const { ticks, y, paths } = useMemo(() => {
    let lo = 0, hi = 0
    for (const s of series) for (const v of s.ys) { lo = Math.min(lo, v); hi = Math.max(hi, v) }
    const ticks = niceTicks(lo, hi), min = ticks[0], max = ticks[ticks.length - 1]
    const y = (v: number) => bottom - ((v - min) / (max - min)) * (bottom - M.top)
    const paths = series.map((s) => {
      const p: Pt[] = s.ys.map((v, i) => [xs[i], y(v)])
      const line = (smooth ? smoothPath : linePath)(p)
      return { line, area: p.length > 1 ? `${line}L${p[p.length - 1][0]},${y(0)}L${p[0][0]},${y(0)}Z` : '' }
    })
    return { ticks, y, paths }
  }, [series, xs, bottom, smooth])
  const dot = on ?? (at.length === 1 ? 0 : null)   // one point alone makes no line
  return (
    <div ref={ref} role="img" aria-label={label} className="relative h-72 w-full touch-pan-y lg:h-80" {...hover}>
      {w > 0 && (
        <svg width={w} height={h} className="absolute inset-0 overflow-visible" aria-hidden>
          <defs>
            {series.map((s) => (
              <linearGradient key={s.id} id={`fill-${s.id}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={s.color} stopOpacity={0.17} />
                <stop offset="100%" stopColor={s.color} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          <g className="fill-muted-foreground" style={tick}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={M.left} x2={w - 8} y1={y(t)} y2={y(t)} className="stroke-border/50" strokeDasharray="3 6" />
                <text x={M.left - 8} y={y(t) + 4} textAnchor="end">{k(t)}</text>
              </g>
            ))}
            {labels(pw).map((l) => <text key={l.text} x={x0 + l.at * pw} y={bottom + 17} textAnchor="middle">{l.text}</text>)}
          </g>
          {on != null && <line x1={xs[on]} x2={xs[on]} y1={M.top} y2={bottom} className="stroke-border" strokeDasharray="4 4" />}
          {series.map((s, i) => (
            <g key={s.id}>
              <path d={paths[i].area} fill={`url(#fill-${s.id})`} />
              <path d={paths[i].line} fill="none" stroke={s.color} strokeWidth={s.width} strokeDasharray={s.dash} />
            </g>
          ))}
          {dot != null && series.map((s) => <circle key={s.id} cx={xs[dot]} cy={y(s.ys[dot])} r={6} fill={s.color} stroke="var(--card)" strokeWidth={3} />)}
        </svg>
      )}
      {on != null && (   // beside the point, on the side with more room; low, where it rarely covers a line
        <div className="pointer-events-none absolute bottom-10 z-10 rounded-2xl border bg-popover/95 px-3.5 py-2.5 text-xs whitespace-nowrap text-popover-foreground shadow-xl backdrop-blur"
          style={xs[on] > w / 2 ? { right: w - xs[on] + 14 } : { left: xs[on] + 14 }}>{tip(on)}</div>
      )}
    </div>
  )
}

// Smooth income / expense curves per month, soft gradient underneath (the "Overview" chart).
export function FlowLines({ months }: { months: Summary['months'] }) {
  const last = months.length - 1
  const at = useMemo(() => months.map((_, i) => (last ? i / last : 0.5)), [months, last])
  const series = useMemo<Series[]>(() => [
    { id: 'inc', color: 'var(--income)', ys: months.map((m) => m.inc), width: 2.5 },
    { id: 'exp', color: 'var(--expense)', ys: months.map((m) => m.exp), width: 2.5, dash: '7 5' },
  ], [months])
  return (
    <Lines smooth at={at} series={series} pad={[10, 32]}
      label={`Monthly income (solid line) and expenses (dashed line), ${months.length} months from ${months[0] ? monthLabel(months[0].m) : '—'}`}
      labels={(w) => {   // every month that fits, counted back from the newest
        const every = Math.max(1, Math.ceil(LABEL / (w / Math.max(1, last))))
        return months.flatMap((m, i) => ((last - i) % every ? [] : [{ at: at[i], text: monthLabel(m.m) }]))
      }}
      tip={(i) => {
        const m = months[i]
        return <>
          <p className="eyebrow mb-1.5">{monthLabel(m.m)}</p>
          <div className="flex gap-5">
            {([['Income', m.inc, 'var(--income)'], ['Expense', m.exp, 'var(--expense)']] as const).map(([l, v, c]) => (
              <div key={l}>
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className="size-2 rounded-full" style={{ background: c }} />{l}</div>
                <div className="num text-sm font-semibold">{baht(v)}</div>
              </div>
            ))}
          </div>
          <p className={`num mt-1.5 border-t pt-1.5 text-xs ${m.net >= 0 ? 'text-pos' : 'text-neg'}`}>net {m.net >= 0 ? '+' : '−'}{baht(m.net)}</p>
        </>
      }} />
  )
}

export function BalanceArea({ balance: all }: { balance: Summary['balance'] }) {
  // one point per day (that day's last balance): same line, a fraction of the points
  const { balance, at, series, starts } = useMemo(() => {
    const balance = [...new Map(all.map((p) => [p.date.slice(0, 10), p])).values()]
    const t0 = balance[0]?.t ?? 0, t1 = balance[balance.length - 1]?.t ?? 0
    const place = (t: number) => (t1 > t0 ? (t - t0) / (t1 - t0) : 0.5)
    // a label per month start inside the data range
    const starts: { at: number; text: string }[] = []
    for (let d = new Date(t0); d.setMonth(d.getMonth() + 1, 1), d.setHours(0, 0, 0, 0), d.getTime() <= t1;)
      starts.push({ at: place(d.getTime()), text: monthLabel(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`) })
    const series: Series[] = [{ id: 'bal', color: 'var(--income)', ys: balance.map((p) => p.b), width: 1.75 }]
    return { balance, at: balance.map((p) => place(p.t)), series, starts }
  }, [all])
  return (
    <Lines at={at} series={series} pad={[0, 24]}
      label={`Account balance per day, ${balance.length} days, ending at ${baht(balance[balance.length - 1]?.b ?? 0)}`}
      labels={(w) => {   // thinned to what fits, 8 at most
        const every = Math.ceil(starts.length / Math.max(1, Math.min(8, Math.floor(w / LABEL))))
        return starts.filter((_, i) => i % every === 0)
      }}
      tip={(i) => <>
        <p className="eyebrow mb-1">{balance[i].date.slice(0, 16)}</p>
        <p className="num text-sm font-semibold">{baht(balance[i].b)}</p>
      </>} />
  )
}

// Money out per day, dashed line at the daily average; the hovered day (else the biggest) is lit and carries a
// date pill. Pills on edge days align to the bar's outer side so they never leave the card.
export function DailyBars({ days, avg }: { days: ReturnType<typeof daily>; avg: number }) {
  const { ref, w, h } = useSize()
  const TOP = 30   // room for the pill
  const band = w / days.length, bw = band * 0.82
  const [hot, hover] = useHover(useMemo(() => days.map((_, i) => (i + 0.5) * band), [days, band]))
  const peak = days.reduce((m, d, i) => (d.out > days[m].out ? i : m), 0)
  const on = hot ?? peak
  const max = days[peak]?.out || 1
  const tall = (v: number) => (v / max) * Math.max(0, h - TOP)
  const bar = (i: number) => { const bh = Math.max(4, tall(days[i].out)); return { x: (i + 0.5) * band - bw / 2, y: h - bh, bh } }   // 4: a day with nothing still shows
  const text = days[on] ? `${day(days[on].d)} · ${baht(days[on].out)}` : ''
  const tw = text.length * 6.8 + 18, edge = days.length > 1 ? on / (days.length - 1) : 0.5
  return (
    <div ref={ref} role="img" className="relative min-h-36 w-full flex-1 touch-pan-y" {...hover}
      aria-label={`Money out per day for ${days.length} days; biggest day ${day(days[peak]?.d ?? '')} at ${baht(days[peak]?.out ?? 0)}`}>
      {w > 0 && days[on] && (
        <svg width={w} height={h} className="absolute inset-0" aria-hidden>
          <defs>
            <linearGradient id="barhot" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--expense)" />
              <stop offset="100%" stopColor="var(--expense)" stopOpacity={0.45} />
            </linearGradient>
          </defs>
          {days.map((d, i) => {
            const { x, y, bh } = bar(i)
            return <rect key={d.d} x={x} y={y} width={bw} height={bh} rx={Math.min(6, bw / 2, bh / 2)}
              fill={i === on ? 'url(#barhot)' : 'color-mix(in oklab, var(--expense) 24%, transparent)'} />
          })}
          <line x1={0} x2={w} y1={h - tall(avg)} y2={h - tall(avg)} stroke="var(--muted-foreground)" strokeDasharray="4 4" strokeOpacity={0.7} />
          <g transform={`translate(${edge < 0.25 ? bar(on).x : edge > 0.75 ? bar(on).x + bw - tw : bar(on).x + bw / 2 - tw / 2},${bar(on).y - 28})`}>
            <rect width={tw} height={22} rx={11} fill="var(--card)" stroke="var(--border)" />
            <text x={tw / 2} y={15} textAnchor="middle" className="fill-foreground" style={tick}>{text}</text>
          </g>
        </svg>
      )}
    </div>
  )
}
