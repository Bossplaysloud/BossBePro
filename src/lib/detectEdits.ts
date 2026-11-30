// The user's additions to a detection, made on the detection preview: a fret number or a bar line
// the detector missed, a rest to be sure of, or a wrong mark taken away. Applied after detection,
// both for the preview and for recognition, so the AI gets what the preview shows.

import type { Detection, Staff, TabNumber } from './tabDetect'

export type EditKind = 'number' | 'rest' | 'bar' | 'remove'

/** One tap on the preview, in pixels of the image read. */
export interface DetectEdit {
  kind: EditKind
  x: number
  y: number
}

/** The staff a tap is on (or just beside), the nearest one when several are close. */
function staffAt(d: Detection, x: number, y: number): Staff | null {
  let best: Staff | null = null
  let bestDist = Infinity
  for (const s of d.staves) {
    const top = s.lines[0] - s.spacing * 0.8
    const bottom = s.lines[s.lines.length - 1] + s.spacing * 0.8
    if (y < top || y > bottom || x < s.x0 - s.spacing || x > s.x1 + s.spacing) continue
    const dist = Math.abs(y - (s.lines[0] + s.lines[s.lines.length - 1]) / 2)
    if (dist < bestDist) [best, bestDist] = [s, dist]
  }
  return best
}

const measureOf = (s: Staff, x: number) => s.barLines.filter((b) => b < x).length

/** A new column at `x`: later column indexes (numbers, links, rhythm) move up by one. */
function insertColumn(s: Staff, x: number): number {
  const k = s.columns.filter((c) => c < x).length
  s.columns.splice(k, 0, x)
  for (const n of s.numbers) {
    if (n.column >= k) n.column++
    if (n.linkTo !== undefined && n.linkTo >= k) n.linkTo++
  }
  s.rhythm?.splice(k, 0, null)
  return k
}

/** Removes column `k` (it holds no numbers any more); links to it are dropped. */
function removeColumn(s: Staff, k: number) {
  s.columns.splice(k, 1)
  for (const n of s.numbers) {
    if (n.column > k) n.column--
    if (n.linkTo === k) {
      delete n.linkTo
      delete n.link
    } else if (n.linkTo !== undefined && n.linkTo > k) n.linkTo--
  }
  s.rhythm?.splice(k, 1)
}

function addNumber(s: Staff, x: number, y: number) {
  if (s.kind !== 'tab') return
  const sp = s.spacing
  let string = 0
  s.lines.forEach((ly, i) => {
    if (Math.abs(ly - y) < Math.abs(s.lines[string] - y)) string = i
  })
  // Joins the column already there (numbers stacked on other strings), else starts a new one.
  const near = s.columns.findIndex((c) => Math.abs(c - x) <= sp * 0.55)
  if (near >= 0 && s.numbers.some((n) => n.column === near && n.string === string + 1 && !n.stroke)) return
  const column = near >= 0 ? near : insertColumn(s, x)
  const cx = s.columns[column]
  const cy = s.lines[string]
  const box = { x0: Math.round(cx - sp * 0.35), y0: Math.round(cy - sp * 0.45), x1: Math.round(cx + sp * 0.35), y1: Math.round(cy + sp * 0.45) }
  const n: TabNumber = { box, string: string + 1, column, measure: measureOf(s, cx), offLine: 0, added: true }
  s.numbers.push(n)
  s.numbers.sort((a, b) => a.column - b.column || a.string - b.string)
}

function addRest(s: Staff, x: number) {
  if (s.kind !== 'tab') return
  s.restMarks = [...(s.restMarks ?? []), x].sort((a, b) => a - b)
}

function addBar(s: Staff, x: number) {
  if (s.barLines.some((b) => Math.abs(b - x) <= s.spacing * 0.5)) return
  s.barLines = [...s.barLines, x].sort((a, b) => a - b)
  for (const n of s.numbers) n.measure = measureOf(s, s.columns[n.column] ?? (n.box.x0 + n.box.x1) / 2)
}

/** Takes away the nearest mark at the tap: a number box, a rest mark or a bar line. */
function remove(s: Staff, x: number, y: number) {
  const sp = s.spacing
  type Hit = { dist: number; take: () => void }
  const hits: Hit[] = []
  s.numbers.forEach((n) => {
    const cx = (n.box.x0 + n.box.x1) / 2
    const cy = (n.box.y0 + n.box.y1) / 2
    const inside = x >= n.box.x0 - sp * 0.2 && x <= n.box.x1 + sp * 0.2 && y >= n.box.y0 - sp * 0.2 && y <= n.box.y1 + sp * 0.2
    const dist = Math.hypot(x - cx, y - cy)
    if (inside || dist <= sp * 0.7)
      hits.push({
        dist,
        take: () => {
          s.numbers = s.numbers.filter((o) => o !== n)
          if (!s.numbers.some((o) => o.column === n.column)) removeColumn(s, n.column)
        },
      })
  })
  for (const r of s.restMarks ?? []) if (Math.abs(r - x) <= sp * 0.7) hits.push({ dist: Math.abs(r - x), take: () => (s.restMarks = s.restMarks!.filter((o) => o !== r)) })
  for (const b of s.barLines)
    if (Math.abs(b - x) <= sp * 0.5)
      hits.push({
        dist: Math.abs(b - x) + sp * 0.3, // a number or rest right there goes first
        take: () => {
          s.barLines = s.barLines.filter((o) => o !== b)
          for (const n of s.numbers) n.measure = measureOf(s, s.columns[n.column] ?? (n.box.x0 + n.box.x1) / 2)
        },
      })
  hits.sort((a, b) => a.dist - b.dist)[0]?.take()
}

/** The detection with the user's taps applied in order (the detection given is left as it was). */
export function applyEdits(d: Detection, edits: DetectEdit[]): Detection {
  if (!edits.length) return d
  const out: Detection = structuredClone(d)
  for (const e of edits) {
    const s = staffAt(out, e.x, e.y)
    if (!s) continue
    if (e.kind === 'number') addNumber(s, e.x, e.y)
    else if (e.kind === 'rest') addRest(s, e.x)
    else if (e.kind === 'bar') addBar(s, e.x)
    else remove(s, e.x, e.y)
  }
  return out
}
