import { describe, expect, it } from 'vitest'
import { applyEdits } from './detectEdits'
import type { Detection, Staff } from './tabDetect'

/** A 6-line TAB (spacing 10, lines at y 100–150) with columns at x 60 and 120, bar lines at 20, 200, 380. */
function detection(): Detection {
  const lines = [100, 110, 120, 130, 140, 150]
  const box = (x: number, string: number) => ({ x0: x - 3, y0: lines[string - 1] - 4, x1: x + 3, y1: lines[string - 1] + 4 })
  const staff: Staff = {
    kind: 'tab', lines, spacing: 10, x0: 20, x1: 380, barLines: [20, 200, 380], columns: [60, 120],
    numbers: [
      { box: box(60, 3), string: 3, column: 0, measure: 1, offLine: 0 },
      { box: box(120, 2), string: 2, column: 1, measure: 1, offLine: 0, link: 'arc', linkTo: 0 },
    ],
    rhythm: [{ duration: 8, dotted: false, triplet: false }, { duration: 8, dotted: false, triplet: false }],
  }
  return { width: 400, height: 250, staves: [staff] }
}

describe('adding to the detection on the preview', () => {
  it('adds a missed number on the nearest string, in a new column, keeping the others in order', () => {
    const d = applyEdits(detection(), [{ kind: 'number', x: 40, y: 131 }])
    const s = d.staves[0]
    expect(s.columns).toEqual([40, 60, 120])
    expect(s.numbers.map((n) => [n.column, n.string, !!n.added])).toEqual([[0, 4, true], [1, 3, false], [2, 2, false]])
    expect(s.numbers[2].linkTo).toBe(1) // the link still points at the same number
    expect(s.rhythm).toEqual([null, { duration: 8, dotted: false, triplet: false }, { duration: 8, dotted: false, triplet: false }])
    expect(detection().staves[0].columns).toEqual([60, 120]) // the detection given is not changed
  })

  it('joins a column already there, and does not add a number twice', () => {
    const d = applyEdits(detection(), [{ kind: 'number', x: 62, y: 101 }, { kind: 'number', x: 61, y: 119 }])
    expect(d.staves[0].columns).toEqual([60, 120])
    expect(d.staves[0].numbers.filter((n) => n.column === 0).map((n) => n.string)).toEqual([1, 3])
  })

  it('adds rests and bar lines, and takes away the nearest mark', () => {
    let d = applyEdits(detection(), [{ kind: 'rest', x: 45, y: 125 }, { kind: 'bar', x: 90, y: 125 }])
    expect(d.staves[0].restMarks).toEqual([45])
    expect(d.staves[0].barLines).toEqual([20, 90, 200, 380])
    expect(d.staves[0].numbers.map((n) => n.measure)).toEqual([1, 2])
    d = applyEdits(d, [{ kind: 'remove', x: 121, y: 111 }, { kind: 'remove', x: 46, y: 125 }, { kind: 'remove', x: 91, y: 125 }])
    expect(d.staves[0].numbers.map((n) => n.string)).toEqual([3])
    expect(d.staves[0].columns).toEqual([60])
    expect(d.staves[0].restMarks).toEqual([])
    expect(d.staves[0].barLines).toEqual([20, 200, 380])
  })

  it('ignores taps away from any staff', () => {
    expect(applyEdits(detection(), [{ kind: 'number', x: 100, y: 230 }]).staves[0].numbers).toHaveLength(2)
  })
})
