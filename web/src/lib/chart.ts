// The maths behind charts.tsx: axis ticks and the smooth line. No drawing here (chart.test.ts).

// Round axis ticks (steps of 1, 2, 2.5 or 5 × a power of ten) that cover lo..hi in about four steps; 0 is always one.
export function niceTicks(lo: number, hi: number) {
  const span = hi - lo || 1
  const pow = 10 ** Math.floor(Math.log10(span / 4))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= span / 4)!
  const first = Math.floor(lo / step), last = Math.max(first + 1, Math.ceil(hi / step))
  return Array.from({ length: last - first + 1 }, (_, i) => +((first + i) * step).toPrecision(12))
}

export type Pt = readonly [x: number, y: number]

// An SVG path through every point (x ascending) that never swings past them, so a curve can't show an amount that
// wasn't there: monotone cubic (Fritsch–Carlson, with Steffen's slopes: what d3's curveMonotoneX draws).
export function smoothPath(p: Pt[]) {
  if (!p.length) return ''
  const n = p.length - 1
  const w = (i: number) => p[i + 1][0] - p[i][0]
  const slope = (i: number) => (p[i + 1][1] - p[i][1]) / w(i)
  const tangent = (i: number) => {
    const a = slope(i - 1), b = slope(i)
    if (a * b <= 0) return 0   // a peak, a dip or flat
    return Math.sign(a) * Math.min(Math.abs(a), Math.abs(b), Math.abs(a * w(i) + b * w(i - 1)) / (w(i - 1) + w(i)) / 2) * 2
  }
  const t = p.map((_, i) => (i > 0 && i < n ? tangent(i) : 0))
  if (n > 0) {   // the ends follow their neighbour
    t[0] = n > 1 ? (3 * slope(0) - t[1]) / 2 : slope(0)
    t[n] = n > 1 ? (3 * slope(n - 1) - t[n - 1]) / 2 : slope(0)
  }
  const f = (v: number) => +v.toFixed(2)
  return `M${f(p[0][0])},${f(p[0][1])}` + p.slice(1).map(([x, y], i) => {
    const [x0, y0] = p[i], d = (x - x0) / 3
    return `C${f(x0 + d)},${f(y0 + d * t[i])},${f(x - d)},${f(y - d * t[i + 1])},${f(x)},${f(y)}`
  }).join('')
}
export const linePath = (p: Pt[]) => p.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`).join('')

// Index of the value nearest to x (xs ascending).
export function nearest(xs: number[], x: number) {
  let lo = 0, hi = xs.length - 1
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (xs[mid] < x) lo = mid; else hi = mid }
  return hi > lo && xs[hi] - x < x - xs[lo] ? hi : lo
}
