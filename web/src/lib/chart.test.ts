import { describe, expect, it } from 'vitest'
import { nearest, niceTicks, smoothPath, type Pt } from './chart'

describe('niceTicks', () => {
  it.each([[0, 32340], [0, 181000], [0, 0], [0, 7], [0, 0.4], [-2500, 9000], [0, 1000]])('%d..%d: round, even, covers the range, has 0', (lo, hi) => {
    const t = niceTicks(lo, hi)
    expect(t[0]).toBeLessThanOrEqual(lo)
    expect(t.at(-1)).toBeGreaterThanOrEqual(hi)
    expect(t.at(-1)).toBeGreaterThan(t[0])
    expect(t).toContain(0)
    expect(t.length).toBeLessThanOrEqual(7)
  })
  it('steps are round numbers', () => expect(niceTicks(0, 32340)).toEqual([0, 10000, 20000, 30000, 40000]))
})

describe('smoothPath', () => {
  const nums = (d: string) => d.match(/-?[\d.]+/g)!.map(Number)
  it('none, one and two points', () => {
    expect(smoothPath([])).toBe('')
    expect(smoothPath([[5, 6]])).toBe('M5,6')
    expect(smoothPath([[0, 0], [30, 30]])).toBe('M0,0C10,10,20,20,30,30')
  })
  it('passes through every point and never swings past its neighbours', () => {
    const p: Pt[] = [[0, 10], [10, 80], [20, 80], [30, 0], [40, 5], [50, 90]]
    const n = nums(smoothPath(p))
    for (let i = 1; i < p.length; i++) {
      const [, y1, , y2, x, y] = n.slice(2 + (i - 1) * 6, 8 + (i - 1) * 6)
      expect([x, y]).toEqual(p[i])
      const lo = Math.min(p[i - 1][1], p[i][1]), hi = Math.max(p[i - 1][1], p[i][1])
      for (const c of [y1, y2]) { expect(c).toBeGreaterThanOrEqual(lo - 0.01); expect(c).toBeLessThanOrEqual(hi + 0.01) }
    }
  })
})

it('nearest', () => {
  const xs = [0, 10, 40]
  expect([-5, 4, 6, 24, 26, 99].map((x) => nearest(xs, x))).toEqual([0, 0, 1, 1, 2, 2])
  expect(nearest([7], 100)).toBe(0)
})
