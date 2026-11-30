// Finds where things are on a TAB sheet image without AI: staff/TAB lines, bar lines, and the
// fret numbers with the string and column each sits on. Reading what each number is comes later.
//
// Method (as in optical music recognition): lines are rows covered by long horizontal runs (digits
// and notes only make short runs, and TAB digits cut gaps into the lines); evenly spaced lines form
// a staff; TAB staves are the ones with wider spacing; bar lines are columns dark from the top TAB
// line to the bottom one; with the lines erased, what is left in the TAB are the numbers, and each
// number's string is the line nearest its centre.

import { findStaffSymbols, type NoteHead, type StaffRest } from './noteHeads'

export interface Gray {
  width: number
  height: number
  data: Uint8Array // luminance 0–255, row by row
}

export interface Box {
  x0: number
  y0: number
  x1: number // inclusive
  y1: number
}

export interface TabNumber {
  box: Box
  string: number // 1 = top line
  column: number // index into Staff.columns
  measure: number // index into the staff's measures (between bar lines)
  offLine: number // distance from the line, in line spacings (0 = centred on it)
  /** The string could not be confirmed on the high-contrast image (between two lines). */
  uncertain?: boolean
  /**
   * What joins this number to the next one on the same string: an arc (hammer-on, pull-off or
   * tie — which one follows from the two frets) or a slanted stroke (slide); a stroke after the
   * number with no number following on that string is a slide out.
   */
  link?: 'arc' | 'slide' | 'slideOut'
  /** Column index of the number the link goes to. */
  linkTo?: number
  /** Printed clearly smaller than the other numbers: a grace note. */
  small?: boolean
  /** Not a number but a slide stroke ("/", "\\") or a piece of an arc: kept for linking, not read. */
  stroke?: boolean
  /** Added by the user on the detection preview (a number the detector missed). */
  added?: boolean
}

export interface Staff {
  kind: 'tab' | 'staff'
  lines: number[] // y of each line, top first (hidden lines filled in)
  spacing: number
  x0: number
  x1: number
  barLines: number[] // x
  numbers: TabNumber[]
  columns: number[] // x centre of each column, left to right
  /** Rhythm printed under the TAB (stems, beams, dots, tuplet brackets), per column; null where none was found. */
  rhythm?: (ColumnRhythm | null)[]
  /** Staff: horizontal ranges under a tuplet bracket ("⌐ 3 ¬" above or "⌊ 3 ⌋" below the staff). */
  tuplets?: [number, number][]
  /** Staff: the number read on each tuplet bracket (same order as `tuplets`): 3, 5 or 6, 0 when unsure. */
  tupletNumbers?: number[]
  /** Staff: note heads found on it, with the line or space each sits on. */
  heads?: NoteHead[]
  /** Staff: rests found on it. */
  rests?: StaffRest[]
  /** Staff: the key signature at its start, as measured (sharps +, flats −). */
  keySignature?: number
  /** TAB: where the user marked a rest on the detection preview (x of each). */
  restMarks?: number[]
  /** TAB: strum arrows printed through its chords. */
  strums?: Strum[]
}

/** A strum arrow through a TAB chord: down (↓) or up (↑), as printed. */
export interface Strum {
  x: number
  y0: number
  y1: number
  dir: 'up' | 'down'
  /** How far the arrowhead reaches either side of x (pixels). */
  head: number
}

export interface ColumnRhythm {
  duration: 1 | 2 | 4 | 8 | 16 | 32
  /**
   * No stem under the column while the others have one: a rest sign boxed as a number, or a whole
   * note. Its value is then not measured (`duration` is only the whole-note guess).
   */
  noStem?: boolean
  dotted: boolean
  /** Under a tuplet bracket. */
  triplet: boolean
  /** The bracket's number, guessed from the stems under it: 6 over six stems, else 3. */
  tuplet?: number
}

export interface Detection {
  width: number
  height: number
  staves: Staff[]
}

export function toGray(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Gray {
  const data = new Uint8Array(width * height)
  for (let i = 0; i < width * height; i++) data[i] = Math.round(rgba[i * 4] * 0.3 + rgba[i * 4 + 1] * 0.59 + rgba[i * 4 + 2] * 0.11)
  return { width, height, data }
}

/**
 * Raises the black-and-white contrast before anything is measured: the paper becomes pure white,
 * the darkest ink pure black, and greys in between are pushed towards black (a gamma curve), so
 * thin grey lines and the edges of digits are not lost against the background.
 */
export function enhanceContrast(g: Gray, gamma = 1.3): Gray {
  const hist = new Array<number>(256).fill(0)
  for (const v of g.data) hist[v]++
  const at = (share: number) => {
    let n = 0
    for (let v = 0; v < 256; v++) if ((n += hist[v]) >= g.data.length * share) return v
    return 255
  }
  // Most of a sheet is paper: the median is the paper colour; the darkest 0.5 % is the ink.
  const paper = Math.max(at(0.5), 1)
  const ink = Math.min(at(0.005), paper - 1)
  const map = new Uint8Array(256)
  for (let v = 0; v < 256; v++) {
    const t = Math.max(0, Math.min(1, (v - ink) / (paper - ink)))
    map[v] = Math.round(255 * t ** gamma)
  }
  const data = new Uint8Array(g.data.length)
  for (let i = 0; i < data.length; i++) data[i] = map[g.data[i]]
  return { width: g.width, height: g.height, data }
}

/**
 * The tilt of a scanned or photographed page, in degrees: staff lines show as sharp peaks in the
 * row profile only when the rows follow them, so the angle giving the sharpest profile wins.
 */
export function estimateSkew(g: Gray, maxDegrees = 4): number {
  const { width: w, height: h, data } = g
  const step = Math.max(1, Math.round(w / 600)) // a coarse sample is plenty
  const points: [number, number][] = []
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) if (data[y * w + x] < 160) points.push([x - w / 2, y])
  if (points.length < 50) return 0
  const score = (deg: number) => {
    const t = Math.tan((deg * Math.PI) / 180)
    const rows = new Map<number, number>()
    for (const [x, y] of points) {
      const r = Math.round(y + x * t)
      rows.set(r, (rows.get(r) ?? 0) + 1)
    }
    let sum = 0
    for (const v of rows.values()) sum += v * v
    return sum
  }
  let best = 0
  let bestScore = score(0)
  for (let d = -maxDegrees; d <= maxDegrees + 1e-9; d += 0.1) {
    const sc = score(d)
    if (sc > bestScore) {
      bestScore = sc
      best = d
    }
  }
  return Math.round(best * 100) / 100
}

/** Lines are often thin and grey; anything clearly not white counts for them. */
const LINE_DARK = 235
/** For finding lines only: TAB lines are sometimes so faint that only this catches them (long runs keep it safe). */
const LINE_FAINT = 245
/** Numbers and symbols: properly dark pixels. */
const INK_DARK = 170

interface Line {
  y: number
  x0: number
  x1: number
  thickness: number
}

/** Rows covered by long horizontal runs, merged into lines with their horizontal extent. */
export function findLines(g: Gray): Line[] {
  const { width: w, height: h, data } = g
  const minRun = Math.max(8, Math.round(w * 0.008))
  const cover: number[] = []
  const ext: [number, number][] = []
  for (let y = 0; y < h; y++) {
    let sum = 0
    let run = 0
    let lo = w
    let hi = -1
    for (let x = 0; x <= w; x++) {
      // A thin line that falls between two pixel rows shows as two faint rows with white either
      // side: their darkness is added. (A line that is already dark is not made thicker.)
      const at = (yy: number) => (yy >= 0 && yy < h && x < w ? data[yy * w + x] : 255)
      const pair = at(y) >= LINE_DARK && at(y - 1) >= LINE_DARK && at(y + 2) >= LINE_DARK && at(y) + at(y + 1) - 255 < LINE_DARK
      const dark = x < w && (data[y * w + x] < LINE_FAINT || pair)
      if (dark) run++
      else {
        if (run >= minRun) {
          sum += run
          lo = Math.min(lo, x - run)
          hi = Math.max(hi, x - 1)
        }
        run = 0
      }
    }
    cover.push(sum / w)
    ext.push([lo, hi])
  }
  const max = Math.max(...cover)
  if (max < 0.1) return []
  const lines: Line[] = []
  let start = -1
  for (let y = 0; y <= h; y++) {
    const on = y < h && cover[y] >= Math.max(0.12, max * 0.3)
    if (on && start < 0) start = y
    if (!on && start >= 0) {
      // Thick lines drawn close together (handwritten or heavy print) can run into one band, with
      // notes filling the narrow gaps: split the band at each clear dip in coverage.
      for (const [a, b] of splitBand(cover, start, y)) {
        const rows = ext.slice(a, b)
        // A thick dark band (a beam, a filled area) is not a line.
        if (b - a <= Math.max(6, Math.round(w / 120))) lines.push({ y: (a + b - 1) / 2, x0: Math.min(...rows.map((r) => r[0])), x1: Math.max(...rows.map((r) => r[1])), thickness: b - a })
      }
      start = -1
    }
  }
  return lines
}

/** Rows [a, b) split at dips where coverage falls clearly below the peaks on both sides. */
function splitBand(cover: number[], a: number, b: number): [number, number][] {
  if (b - a < 3) return [[a, b]]
  let cut = -1
  let deepest = Infinity
  for (let r = a + 1; r < b - 1; r++) {
    const left = Math.max(...cover.slice(a, r))
    const right = Math.max(...cover.slice(r + 1, b))
    const v = cover[r]
    if (v < 0.8 * Math.min(left, right) && v / Math.min(left, right) < deepest) {
      deepest = v / Math.min(left, right)
      cut = r
    }
  }
  if (cut < 0) return [[a, b]]
  // The dip row itself belongs to neither line.
  return [...splitBand(cover, a, cut), ...splitBand(cover, cut + 1, b)]
}

/** Line spacings that occur again and again on the page (one for staves, one for TAB). */
function commonSpacings(lines: Line[]): number[] {
  const gaps: number[] = []
  for (let i = 1; i < lines.length; i++) {
    const a = lines[i - 1]
    const b = lines[i]
    if (Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > (a.x1 - a.x0) * 0.5) gaps.push(b.y - a.y)
  }
  gaps.sort((a, b) => a - b)
  const out: number[] = []
  for (let i = 0; i < gaps.length; ) {
    let j = i
    // A cluster grows while each gap is close to the one before (lines vary by a pixel or two).
    while (j + 1 < gaps.length && gaps[j + 1] <= gaps[j] * 1.08 && gaps[j + 1] <= gaps[i] * 1.3) j++
    if (j - i + 1 >= 3 && gaps[i] >= 4 && !out.some((s) => Math.abs(gaps[i] / s - Math.round(gaps[i] / s)) < 0.12)) out.push(median(gaps.slice(i, j + 1)))
    i = j + 1
  }
  return out
}

/**
 * Evenly spaced lines with overlapping extents form a staff. Lines hidden by dense digits (or lost
 * when a screenshot was scaled down) are filled in where the gap is two or three spacings.
 */
function groupStaves(lines: Line[]): { lines: number[]; spacing: number; x0: number; x1: number }[] {
  const known = commonSpacings(lines)
  // How many spacings a gap spans, for one of the page's spacings.
  const steps = (gap: number, sp: number) => {
    const k = Math.round(gap / sp)
    return k >= 1 && k <= 3 && Math.abs(gap - k * sp) <= sp * (k === 1 ? 0.25 : 0.3) ? k : 0
  }
  const out: { lines: number[]; spacing: number; x0: number; x1: number }[] = []
  let i = 0
  while (i < lines.length) {
    const group: Line[] = [lines[i]]
    let spacing = 0
    const singles: number[] = [] // gaps of one spacing seen so far (the spacing follows their mean)
    let j = i + 1
    for (; j < lines.length; j++) {
      const prev = group[group.length - 1]
      const gap = lines[j].y - prev.y
      const overlap = Math.min(prev.x1, lines[j].x1) - Math.max(prev.x0, lines[j].x0)
      if (overlap < (prev.x1 - prev.x0) * 0.5) break
      // The first gap sets the spacing: the page spacing that explains it with the fewest hidden lines
      // (the closest one, when hand-drawn spacings vary).
      if (!spacing) {
        for (const k of [1, 2, 3]) {
          const fits = known.filter((sp) => steps(gap, sp) === k).sort((a, b) => Math.abs(gap - k * a) - Math.abs(gap - k * b))
          if (fits.length) {
            spacing = fits[0]
            break
          }
        }
      }
      const k = spacing ? steps(gap, spacing) : 0
      if (!k || group.length + k > 8) break
      if (k === 1) {
        singles.push(gap)
        spacing = singles.reduce((t, x) => t + x, 0) / singles.length
      }
      for (let m = 1; m < k; m++) group.push({ ...prev, y: prev.y + (gap * m) / k, thickness: 0 })
      group.push(lines[j])
    }
    if (group.length >= 4 && spacing) {
      const ys = group.map((l) => l.y)
      const real = group.filter((l) => l.thickness)
      out.push({ lines: ys, spacing: (ys[ys.length - 1] - ys[0]) / (ys.length - 1), x0: median(real.map((l) => l.x0)), x1: median(real.map((l) => l.x1)) })
      i = j
    } else i++
  }
  return out
}

/** Dark pixels in a band around y (to tell on which side a missing line was). */
function bandInk(g: Gray, y: number, spacing: number, x0: number, x1: number) {
  let n = 0
  for (let yy = Math.round(y - spacing * 0.35); yy <= Math.round(y + spacing * 0.35); yy++) {
    if (yy < 0 || yy >= g.height) continue
    for (let x = Math.round(x0); x <= Math.round(x1); x++) if (g.data[yy * g.width + x] < INK_DARK) n++
  }
  return n
}

/**
 * Tuplet brackets above or below a staff ("⌐— 3 —¬", often slanting with the beams): find a
 * digit-sized piece near the staff, then follow a thin line out of it to the left and to the right.
 * Beams are thick, so they are not followed; a lone fingering digit or a letter has no lines.
 */
function findTupletBrackets(g: Gray, staff: Staff): { ranges: [number, number][]; numbers: number[] } {
  const { width: w, height: h, data } = g
  const sp = staff.spacing
  const top = staff.lines[0]
  const bottom = staff.lines[staff.lines.length - 1]
  const dark = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] < INK_DARK
  // Thin: the dark run through (x, y) up and down is short.
  const thin = (x: number, y: number) => {
    let n = 1
    for (let d = 1; d <= sp * 0.4 && dark(x, y - d); d++) n++
    for (let d = 1; d <= sp * 0.4 && dark(x, y + d); d++) n++
    return n <= Math.max(2, sp * 0.42)
  }
  // Follow a thin line from (x, y) in direction dx; returns how far it runs.
  const follow = (x: number, y: number, dx: 1 | -1) => {
    let cy = y
    let gap = 0
    let run = 0
    let cx = x
    while (gap <= 2 && Math.abs(cx - x) < sp * 8) {
      cx += dx
      const hit = [0, -1, 1, -2, 2].map((d) => cy + d).find((yy) => dark(cx, yy) && thin(cx, yy))
      if (hit !== undefined) {
        cy = hit
        gap = 0
        run = Math.abs(cx - x)
      } else gap++
    }
    return run
  }
  const out: [number, number][] = []
  const numbers: number[] = []
  const bands: [number, number][] = [
    [Math.max(0, Math.round(top - sp * 4.5)), Math.round(top - sp * 0.5)],
    [Math.round(bottom + sp * 0.5), Math.min(h - 1, Math.round(bottom + sp * 4.5))],
  ]
  for (const [y0, y1] of bands) {
    const x0 = Math.max(0, Math.floor(staff.x0))
    const x1 = Math.min(w - 1, Math.ceil(staff.x1))
    const bw = x1 - x0 + 1
    const seen = new Uint8Array(bw * (y1 - y0 + 1))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const k = (y - y0) * bw + x - x0
        if (seen[k] || !dark(x, y)) continue
        // One connected piece.
        const stack = [[x, y]]
        seen[k] = 1
        let [bx0, by0, bx1, by1] = [x, y, x, y]
        let count = 0
        while (stack.length && count < 4000) {
          const [px, py] = stack.pop()!
          count++
          bx0 = Math.min(bx0, px)
          bx1 = Math.max(bx1, px)
          by0 = Math.min(by0, py)
          by1 = Math.max(by1, py)
          for (const [nx, ny] of [[px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]]) {
            if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue
            const nk = (ny - y0) * bw + nx - x0
            if (!seen[nk] && dark(nx, ny)) {
              seen[nk] = 1
              stack.push([nx, ny])
            }
          }
        }
        const pw = bx1 - bx0 + 1
        const ph = by1 - by0 + 1
        // The tuplet number: about the size of a small digit, taller than wide and not solid
        // (a note head is a filled oval, wider than tall, often with ties or slurs either side).
        if (ph < sp * 0.6 || ph > sp * 1.7 || pw < sp * 0.3 || pw > sp * 1.3 || pw > ph * 0.95 || count > pw * ph * 0.65) continue
        const cy = Math.round((by0 + by1) / 2)
        let left = 0
        let right = 0
        // The line starts a little away from the number, at about its middle height.
        for (let off = 1; off <= sp * 0.7; off++) {
          for (let d = -Math.round(sp * 0.6); d <= Math.round(sp * 0.6); d++) {
            if (!left && dark(bx0 - off, cy + d) && thin(bx0 - off, cy + d)) left = follow(bx0 - off, cy + d, -1) + off
            if (!right && dark(bx1 + off, cy + d) && thin(bx1 + off, cy + d)) right = follow(bx1 + off, cy + d, 1) + off
          }
        }
        // A bracket on both sides (or a long one on one side, when the number sits at its end).
        if (left >= sp * 0.5 && right >= sp * 0.5) {
          out.push([bx0 - left, bx1 + right])
          numbers.push(readTupletDigit(dark, bx0, by0, bx1, by1))
        }
      }
    }
  }
  return { ranges: out, numbers }
}

/**
 * The tuplet number, from its shape: a closed loop in the lower half is a 6; no loop, with a
 * stroke down the upper left (the top of a 5) is a 5; no loop and the upper left open is a 3.
 * Anything else (a loop elsewhere, too small to tell) gives 0: unsure.
 */
function readTupletDigit(dark: (x: number, y: number) => boolean, x0: number, y0: number, x1: number, y1: number): number {
  const w = x1 - x0 + 3
  const h = y1 - y0 + 3
  if (w < 5 || h < 7) return 0
  // White reachable from outside the box; white left over is inside a loop.
  const outside = new Uint8Array(w * h)
  const at = (x: number, y: number) => dark(x0 - 1 + x, y0 - 1 + y)
  const stack = [0]
  outside[0] = 1
  while (stack.length) {
    const k = stack.pop()!
    const x = k % w
    const y = (k - x) / w
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
      const nk = ny * w + nx
      if (outside[nk] || at(nx, ny)) continue
      outside[nk] = 1
      stack.push(nk)
    }
  }
  let holes = 0
  let holeY = 0
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++)
      if (!outside[y * w + x] && !at(x, y)) {
        holes++
        holeY += y
      }
  if (holes >= 2) return holeY / holes > h * 0.5 ? 6 : 0
  // No loop: is the upper left inked (5) or open (3)?
  const rows = [Math.round(h * 0.25), Math.round(h * 0.32), Math.round(h * 0.4)]
  const leftCols = Math.max(1, Math.round(w * 0.3))
  const inkLeft = rows.filter((y) => Array.from({ length: leftCols }, (_, i) => i + 1).some((x) => at(x, y))).length
  return inkLeft >= 2 ? 5 : 3
}

/**
 * Rhythm printed under the TAB, as music software draws it: a stem hangs below each column (from
 * under its lowest number); a stem alone is a quarter, a clearly shorter one a half, no stem (when
 * the others have stems) a whole note; beams (or a flag) at the stem's foot halve the value once
 * each; a dot beside the foot adds half; a bracket with "3" below the feet makes a triplet ("6" a sextuplet).
 * Returns undefined when the TAB has no rhythm under it.
 */
function findRhythm(g: Gray, staff: Staff): (ColumnRhythm | null)[] | undefined {
  const { width: w, height: h, data } = g
  const sp = staff.spacing
  const bottom = staff.lines[staff.lines.length - 1]
  const dark = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] < INK_DARK
  const digits = staff.numbers.filter((n) => !n.stroke)
  type Stem = { x: number; top: number; foot: number }
  const stems: (Stem | null)[] = staff.columns.map((cx, ci) => {
    const inColumn = digits.filter((n) => n.column === ci)
    if (!inColumn.length) return null
    const start = Math.max(...inColumn.map((n) => n.box.y1)) + 1
    let best: Stem | null = null
    for (let x = Math.round(cx - sp * 0.5); x <= Math.round(cx + sp * 0.5); x++) {
      // A strum arrow's tail is not a stem.
      if (staff.strums?.some((a) => Math.abs(x - a.x) <= a.head)) continue
      // The longest dark run going down from under the lowest number.
      let y = start
      while (y < start + sp * 0.6 && !dark(x, y)) y++
      const top = y
      let gap = 0
      while (y < bottom + sp * 6 && gap <= 1) {
        y++
        gap = dark(x, y) ? 0 : gap + 1
      }
      const foot = y - gap
      if (foot - top >= sp * 0.8 && foot > bottom + sp * 0.3 && (!best || foot - top > best.foot - best.top)) best = { x, top, foot }
    }
    return best
  })
  const found = stems.filter((s): s is Stem => !!s)
  // A flag or stem piece that was boxed as a number: it touches a stem below that column's numbers.
  for (const n of digits) {
    const owner = stems.find((st, ci) => st && ci !== n.column && n.box.x0 <= st.x + sp * 0.9 && n.box.x1 >= st.x - 1 && n.box.y0 >= st.top - 1 && n.box.y1 <= st.foot + sp * 0.5)
    if (owner) n.stroke = true
  }
  if (found.length < Math.max(2, digits.length ? staff.columns.length * 0.5 : 2)) return undefined
  // Length below the TAB: half notes hang shorter than the others.
  const below = (s: Stem) => s.foot - Math.max(s.top, bottom)
  const usual = median(found.map(below))
  const footLine = median(found.map((s) => s.foot))
  // Beams (or a flag) at the foot: rows beside the stem dark across most of a short span.
  const beamsAt = (s: Stem) => {
    let most = 0
    for (const side of [-1, 1]) {
      let count = 0
      let inBeam = false
      for (let y = s.foot; y >= s.foot - sp * 1.2; y--) {
        let n = 0
        const span = Math.max(3, Math.round(sp * 0.45))
        for (let k = 2; k < 2 + span; k++) if (dark(s.x + side * k, y)) n++
        const on = n >= span * 0.7
        if (on && !inBeam) count++
        inBeam = on
      }
      most = Math.max(most, count)
    }
    return most
  }
  // A dot: a small blob right of the foot that is not a beam.
  const dotAt = (s: Stem) => {
    let n = 0
    for (let y = Math.round(s.foot - sp * 0.35); y <= Math.round(s.foot + sp * 0.35); y++) for (let x = Math.round(s.x + sp * 0.25); x <= Math.round(s.x + sp * 0.7); x++) if (dark(x, y)) n++
    const area = sp * 0.7 * sp * 0.45
    return n >= area * 0.12 && n <= area * 0.6
  }
  // Tuplet brackets below the feet: on one row, line pieces either side of the "3" (joined across
  // the gap the digit leaves), or one long line; the stems above the bracket are tuplets.
  const bracketRanges: [number, number][] = []
  // The digit read in the gap of each bracket (0 when it has no gap or the digit is unclear).
  const bracketDigits: number[] = []
  const digitIn = (x0: number, x1: number, y: number) => {
    let bx0 = Infinity
    let bx1 = -1
    let by0 = Infinity
    let by1 = -1
    for (let yy = Math.round(y - sp * 1.1); yy <= Math.round(y + sp * 1.1); yy++)
      for (let x = x0; x <= x1; x++)
        if (dark(x, yy)) {
          bx0 = Math.min(bx0, x)
          bx1 = Math.max(bx1, x)
          by0 = Math.min(by0, yy)
          by1 = Math.max(by1, yy)
        }
    return bx1 < 0 ? 0 : readTupletDigit(dark, bx0, by0, bx1, by1)
  }
  for (let y = Math.round(footLine + sp * 0.3); y <= Math.round(footLine + sp * 2.2); y++) {
    const runs: [number, number][] = []
    let run = 0
    for (let x = 0; x <= w; x++) {
      if (x < w && dark(x, y)) run++
      else {
        if (run >= sp * 0.4) runs.push([x - run, x - 1])
        run = 0
      }
    }
    for (let i = 0; i < runs.length; i++) {
      let [a, b] = runs[i]
      let pieces = 1
      let gap: [number, number] | null = null
      while (i + 1 < runs.length && runs[i + 1][0] - b <= sp * 1.6) {
        if (!gap) gap = [b + 1, runs[i + 1][0] - 1]
        b = runs[++i][1]
        pieces++
      }
      if ((pieces >= 2 && b - a >= sp * 1.8) || b - a >= sp * 2.5) {
        bracketRanges.push([a, b])
        bracketDigits.push(gap ? digitIn(gap[0], gap[1], y) : 0)
      }
    }
  }
  const bracketAt = (x: number) => bracketRanges.findIndex(([a, b]) => x >= a - sp * 0.5 && x <= b + sp * 0.5)
  const bracketOf = stems.map((s) => (s ? bracketAt(s.x) : -1))
  const beamed = stems.map((s) => (s ? beamsAt(s) : 0))
  return stems.map((s, i) => {
    if (!s) return found.length >= staff.columns.length * 0.8 ? { duration: 1 as const, noStem: true, dotted: false, triplet: false } : null
    const beams = beamed[i]
    const duration = (beams >= 3 ? 32 : beams === 2 ? 16 : beams === 1 ? 8 : below(s) < usual * 0.65 ? 2 : 4) as ColumnRhythm['duration']
    const dotted = !(beams && beamed[i + 1]) && dotAt(s)
    const k = bracketOf[i]
    if (k < 0) return { duration, dotted, triplet: false }
    // The digit read in the bracket's gap; when unreadable, six stems under it make a sextuplet.
    return { duration, dotted, triplet: true, tuplet: bracketDigits[k] || (bracketOf.filter((j) => j === k).length === 6 ? 6 : 3) }
  })
}

/**
 * A slide stroke or a piece of an arc rather than a digit: thin (little ink for its box) and
 * slanted (the ink sits at clearly different heights in its left and right parts).
 */
function isStroke(g: Gray, box: Box, lines: number[], spacing: number) {
  const { width: w, data } = g
  const thick = Math.max(1, Math.round(spacing * 0.1))
  const bw = box.x1 - box.x0 + 1
  const bh = box.y1 - box.y0 + 1
  if (bw < bh * 0.4) return false // a narrow upright piece: "1"
  let ink = 0
  const third = Math.max(1, Math.floor(bw / 3))
  const ys: [number, number][] = [[0, 0], [0, 0]]
  for (let y = box.y0; y <= box.y1; y++) {
    if (lines.some((ly) => Math.abs(y - ly) <= thick)) continue
    for (let x = box.x0; x <= box.x1; x++) {
      if (data[y * w + x] >= INK_DARK) continue
      ink++
      if (x < box.x0 + third) (ys[0][0] += y, ys[0][1]++)
      else if (x > box.x1 - third) (ys[1][0] += y, ys[1][1]++)
    }
  }
  if (!ys[0][1] || !ys[1][1]) return false
  const slant = Math.abs(ys[0][0] / ys[0][1] - ys[1][0] / ys[1][1])
  return ink / (bw * bh) < 0.3 && slant > bh * 0.3
}

/**
 * Arcs and slide strokes between a number and the next one on the same string, measured on the
 * high-contrast image in the gap between the two boxes:
 * - an arc runs above or below the numbers: ink in most gap columns, well off the line;
 * - a slide is a slanted stroke across the line: ink near the line whose height changes across the gap.
 * Ink inside other number boxes and on the line rows themselves is ignored.
 */
function findLinks(g: Gray, staff: Staff) {
  const { width: w, height: h, data } = g
  const sp = staff.spacing
  const thick = Math.max(1, Math.round(sp * 0.1))
  // Ink of other numbers is ignored; strokes are what we are looking for, so they count.
  const digits = staff.numbers.filter((n) => !n.stroke)
  const height = (n: TabNumber) => n.box.y1 - n.box.y0 + 1
  const typical = median(digits.map(height))
  let skipped: TabNumber[] = []
  const inBox = (x: number, y: number) => digits.some((n) => !skipped.includes(n) && x >= n.box.x0 - 1 && x <= n.box.x1 + 1 && y >= n.box.y0 - 1 && y <= n.box.y1 + 1)
  // A pixel belongs to a string line when the ink runs straight on far to both sides and is no
  // thicker than a line (an arc that dips onto a line is thicker there). This works from the pixels
  // themselves, so a line whose position was only estimated (a faint line) is still recognised.
  const span = Math.max(4, Math.round(sp * 1.0))
  const runAt = (x: number, y: number) => {
    let n = 1
    for (let d = 1; d <= sp * 0.5 && y - d >= 0 && data[(y - d) * w + x] < INK_DARK; d++) n++
    for (let d = 1; d <= sp * 0.5 && y + d < h && data[(y + d) * w + x] < INK_DARK; d++) n++
    return n
  }
  // How thick the string lines are printed here (measured along the lines, away from numbers).
  const samples: number[] = []
  for (const ly of staff.lines)
    for (let x = Math.round(staff.x0 + sp); x < staff.x1 - sp; x += Math.max(2, Math.round(sp / 2))) {
      const y = [0, -1, 1].map((d) => Math.round(ly) + d).find((yy) => yy >= 0 && yy < h && data[yy * w + x] < INK_DARK)
      if (y !== undefined && !inBox(x, y)) samples.push(runAt(x, y))
    }
  const lineThick = samples.length ? median(samples) : Math.max(2, thick)
  const onLine = (y: number, x: number) => {
    if (runAt(x, y) > lineThick + 1) return false
    let along = 0
    for (let d = -span; d <= span; d++) {
      const xx = x + d
      if (xx < 0 || xx >= w) continue
      if ([y - 1, y, y + 1].some((yy) => yy >= 0 && yy < h && data[yy * w + xx] < LINE_DARK)) along++
    }
    return along >= (2 * span + 1) * 0.95
  }
  for (const a of digits) {
    if (a.stroke) continue
    const later = digits.filter((n) => n.string === a.string && n.column > a.column && !n.stroke)
    // A small piece right after the number is part of a slide stroke: look past it.
    skipped = []
    let b = later.shift()
    let prev = a
    while (b && height(b) < typical * 0.7 && b.box.x0 - prev.box.x1 < sp * 0.5 && later.length) {
      skipped.push(b)
      prev = b
      b = later.shift()
    }
    // A small piece right after the number with nothing after it: the stroke of a slide out.
    if (b && height(b) < typical * 0.7 && b.box.x0 - prev.box.x1 < sp * 0.5 && !later.length) {
      b.stroke = true
      a.link = 'slideOut'
      continue
    }
    if (!b) continue
    const x0 = Math.ceil(a.box.x1 + 2)
    const x1 = Math.floor(b.box.x0 - 2)
    if (x1 - x0 < Math.max(3, sp * 0.3)) continue
    const ly = staff.lines[a.string - 1]
    // For each gap column: whether there is ink above / below the line, and the mean height of the ink near it.
    let above = 0
    let below = 0
    const centre: number[] = []
    const covered: boolean[] = []
    for (let x = x0; x <= x1; x++) {
      let up = false
      let down = false
      let ySum = 0
      let yN = 0
      for (let y = Math.round(ly - sp * 1.1); y <= Math.round(ly + sp * 1.1); y++) {
        if (y < 0 || y >= h || x < 0 || x >= w || data[y * w + x] >= INK_DARK || onLine(y, x) || inBox(x, y)) continue
        if (y - ly < -sp * 0.35) up = true
        if (y - ly > sp * 0.35) down = true
        // A slide stroke crosses the line; an arc (often drawn with "sl." too) stays further off.
        if (Math.abs(y - ly) <= sp * 0.55) {
          ySum += y
          yN++
        }
      }
      if (up) above++
      if (down) below++
      covered.push(up || down)
      if (yN) centre.push(ySum / yN)
    }
    const cols = x1 - x0 + 1
    // A slide climbs or falls from one end of the gap to the other; an arc starts and ends at
    // about the same height (and bulges in between).
    const third = Math.max(1, Math.floor(centre.length / 3))
    const mean = (v: number[]) => v.reduce((t, y) => t + y, 0) / v.length
    const climb = centre.length >= 3 ? Math.abs(mean(centre.slice(0, third)) - mean(centre.slice(-third))) : 0
    // A small piece sitting on the line between the two numbers is the slide stroke itself.
    // An arc joins the two numbers: it reaches both ends of the gap and runs across its middle, and it is short (hammer-ons,
    // pull-offs and ties go to the very next note, a few spaces away at most).
    const part = Math.max(1, Math.floor(cols / 3))
    const share = (v: boolean[]) => v.filter(Boolean).length / Math.max(1, v.length)
    // ...and its middle: the tails of two separate arcs on either side of a gap are not one arc.
    const bothEnds = share(covered.slice(0, part)) >= 0.4 && share(covered.slice(-part)) >= 0.4 && share(covered.slice(part, cols - part)) >= 0.6
    if (skipped.length || (centre.length >= cols * 0.6 && climb >= sp * 0.35)) a.link = 'slide'
    else if ((above >= cols * 0.45 || below >= cols * 0.45) && bothEnds && cols <= sp * 4.5) a.link = 'arc'
    if (a.link) {
      a.linkTo = b.column
      for (const n of skipped) n.stroke = true
    }
  }
  // A stroke right after a number, with no number after it on the line: a slide out.
  for (const a of digits) {
    if (a.link || a.stroke) continue
    const stroke = staff.numbers.find((n) => n.stroke && n.string === a.string && n.box.x0 > a.box.x1 - 1 && n.box.x0 - a.box.x1 <= sp * 0.8)
    const later = digits.some((n) => !n.stroke && n !== a && n.string === a.string && n.box.x0 > a.box.x1 && n.box.x0 - a.box.x1 <= sp * 2.5)
    if (stroke && !later) a.link = 'slideOut'
  }
}

/**
 * Where each TAB line really runs beside a number: in short strips left and right of it, the row
 * near the expected line that is most covered by line pixels. Falls back to the staff-wide line.
 */
function localLines(g: Gray, box: Box, lines: number[], spacing: number): number[] {
  const { width: w, height: h, data } = g
  const reachX = Math.max(3, Math.round(spacing * 0.9))
  const strips = [
    [Math.max(0, box.x0 - reachX), box.x0 - 2],
    [box.x1 + 2, Math.min(w - 1, box.x1 + reachX)],
  ]
  return lines.map((ly) => {
    let best = ly
    let bestScore = 0
    for (let y = Math.round(ly - spacing * 0.35); y <= Math.round(ly + spacing * 0.35); y++) {
      if (y < 0 || y >= h) continue
      let n = 0
      for (const [a, b] of strips) for (let x = a; x <= b; x++) if (data[y * w + x] < LINE_DARK) n++
      if (n > bestScore) {
        bestScore = n
        best = y
      }
    }
    // A row is a line only if it is mostly covered beside the number; otherwise trust the staff line.
    return bestScore >= reachX * 0.8 ? best : ly
  })
}

function median(v: number[]) {
  const s = [...v].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

/** Columns dark all the way from the top line to the bottom line. */
function findBarLines(g: Gray, top: number, bottom: number, x0: number, x1: number, staffLines?: number[], spacing = 0, otherLines?: number[], checkHeads = true, relaxed = false): number[] {
  const { width: w, height: h, data } = g
  const y0 = Math.round(top)
  const y1 = Math.round(bottom)
  const hits: number[] = []
  for (let x = Math.max(0, Math.floor(x0) - 2); x <= Math.min(w - 1, Math.ceil(x1) + 2); x++) {
    let dark = 0
    for (let y = y0; y <= y1; y++) if (data[y * w + x] < LINE_DARK) dark++
    if (dark >= (y1 - y0 + 1) * 0.92) hits.push(x)
  }
  // Neighbouring columns are one bar line; a double bar line counts once.
  const runs: [number, number][] = []
  for (const x of hits) {
    const last = runs[runs.length - 1]
    if (last && x - last[1] <= 1) last[1] = x
    else runs.push([x, x])
  }
  // On a staff, a stem can cross all five lines too, but a stem ends in a note head at the top
  // or bottom line; a bar line has nothing beside its ends but the staff lines.
  const onLine = (y: number) => !!staffLines?.some((ly) => Math.abs(y - ly) <= Math.max(1, spacing * 0.12))
  // A note head at the end of the column: strictly, any ink near the end; relaxed (tight handwriting,
  // where notes after a bar line come close), only ink right beside the column, as a head on its stem.
  const headAt = (lo: number, hi: number, endY: number, loose = relaxed) => {
    let n = 0
    const side = loose ? Math.max(2, Math.round(spacing * 0.45)) : Math.round(spacing * 1.1)
    for (let y = Math.round(endY - spacing * 0.6); y <= Math.round(endY + spacing * 0.6); y++) {
      if (y < 0 || y >= h || onLine(y)) continue
      for (let x = lo - side; x <= hi + side; x++) if (x >= 0 && x < w && (x < lo - 1 || x > hi + 1) && data[y * w + x] < INK_DARK) n++
    }
    return n >= (loose ? spacing * side * 0.35 : spacing * spacing * 0.25)
  }
  // How far the dark column really runs: a stem goes on to a note head or a beam outside the staff.
  const reach = (x: number, from: number, step: 1 | -1) => {
    let y = from
    let gap = 0
    while (y + step >= 0 && y + step < h && gap <= 1) {
      y += step
      gap = data[y * w + x] < LINE_DARK || (x > 0 && data[y * w + x - 1] < LINE_DARK) || (x + 1 < w && data[y * w + x + 1] < LINE_DARK) ? 0 : gap + 1
    }
    return y - step * gap
  }
  // A note head on the stem anywhere down the staff (the column may look full while the stem only
  // reaches a head near the bottom).
  const headAlong = (lo: number, hi: number) => {
    for (let y = y0; y <= y1 + spacing * 0.5; y += Math.max(1, spacing * 0.5)) if (headAt(lo, hi, y, true)) return true
    return false
  }
  const full = new Set(hits)
  // Ink close on both sides of the column down the staff: a time signature's digits (the upright of
  // a "4" fills every row) or a stem beside its head, not a bar line, which has clear space beside it.
  const crowded = (lo: number, hi: number) => {
    if (!staffLines) return false
    const reachX = Math.max(3, Math.round(spacing * 0.6))
    const side = (from: number, to: number) => {
      let rows = 0
      let total = 0
      for (let y = y0; y <= y1; y++) {
        if (onLine(y)) continue
        total++
        for (let x = from; x <= to; x++) if (x >= 0 && x < w && !full.has(x) && data[y * w + x] < INK_DARK) { rows++; break }
      }
      return total ? rows / total : 0
    }
    const left = side(lo - reachX, lo - 2)
    const right = side(hi + 2, hi + reachX)
    return left > 0.15 && right > 0.15 && left + right > 0.5
  }
  const isBar = ([lo, hi]: [number, number]) => {
    if (!staffLines) return true
    if (checkHeads && crowded(lo, hi)) return false
    const x = Math.round((lo + hi) / 2)
    let up = reach(x, y0, -1)
    const down = reach(x, y1, 1)
    // Ending at another staff's line (a line joining staves) is fine; ending in the open is a stem.
    // (relaxed: hand-drawn bar lines often overshoot the outer lines a little)
    const endsWell = (y: number, own: number) => Math.abs(y - own) <= spacing * (relaxed ? 0.8 : 0.4) || !!otherLines?.some((ly) => Math.abs(ly - y) <= spacing * 0.4)
    // A measure number printed on top of the bar line makes it run on upwards. A stem that covers the
    // whole staff and goes on upwards has its head at the bottom line, so with no head there (and
    // a clean bottom end) the column is a bar line carrying its number.
    if (!endsWell(up, top) && up < top && top - up <= spacing * 2.5 && endsWell(down, bottom) && !headAlong(lo, hi)) up = top
    if (!endsWell(up, top) || !endsWell(down, bottom)) return false
    // Look for a note head where the column really ends (a stem's head may sit just past the staff).
    return !checkHeads || !(headAt(lo, hi, relaxed ? Math.min(up, top) : top) || headAt(lo, hi, relaxed ? Math.max(down, bottom) : bottom))
  }
  const bars = runs.filter(isBar).map(([lo, hi]) => (lo + hi) / 2)
  return bars.filter((x, i) => i === 0 || x - bars[i - 1] > (bottom - top) * 0.3)
}

/** Dark pixels in the TAB area with the lines and bar lines removed, as connected boxes. */
function findNumberBoxes(g: Gray, lines: number[], spacing: number, x0: number, x1: number, bars: number[], erase: Box[] = []): Box[] {
  const { width: w, height: h, data } = g
  const top = Math.max(0, Math.floor(lines[0] - spacing * 0.7))
  const bottom = Math.min(h - 1, Math.ceil(lines[lines.length - 1] + spacing * 0.7))
  const left = Math.max(0, Math.floor(x0))
  const right = Math.min(w - 1, Math.ceil(x1))
  const bw = right - left + 1
  const bh = bottom - top + 1
  const ink = new Uint8Array(bw * bh)
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) ink[y * bw + x] = data[(top + y) * w + left + x] < INK_DARK ? 1 : 0
  // Erase line pixels: on a line row, a pixel whose vertical dark run is short belongs to the line.
  const lineRows = new Set<number>()
  for (const ly of lines) for (let d = -2; d <= 2; d++) lineRows.add(Math.round(ly) + d - top)
  const thick = Math.max(2, Math.round(spacing * 0.22))
  for (let x = 0; x < bw; x++) {
    for (const r of lineRows) {
      if (r < 0 || r >= bh || !ink[r * bw + x]) continue
      let up = r
      while (up > 0 && ink[(up - 1) * bw + x]) up--
      let down = r
      while (down < bh - 1 && ink[(down + 1) * bw + x]) down++
      if (down - up + 1 <= thick) for (let y = up; y <= down; y++) ink[y * bw + x] = 0
    }
  }
  for (const bx of bars) for (let x = Math.round(bx) - 2; x <= Math.round(bx) + 2; x++) if (x - left >= 0 && x - left < bw) for (let y = 0; y < bh; y++) ink[y * bw + x - left] = 0
  // Strum arrows: not numbers.
  for (const e of erase)
    for (let y = Math.max(top, e.y0); y <= Math.min(bottom, e.y1); y++) for (let x = Math.max(left, e.x0); x <= Math.min(right, e.x1); x++) ink[(y - top) * bw + x - left] = 0
  // Connected components (8-neighbour).
  const seen = new Uint8Array(bw * bh)
  const boxes: Box[] = []
  const stack: number[] = []
  for (let i = 0; i < bw * bh; i++) {
    if (!ink[i] || seen[i]) continue
    let bx0 = bw
    let by0 = bh
    let bx1 = -1
    let by1 = -1
    let count = 0
    stack.push(i)
    seen[i] = 1
    while (stack.length) {
      const k = stack.pop()!
      const x = k % bw
      const y = (k - x) / bw
      count++
      bx0 = Math.min(bx0, x)
      bx1 = Math.max(bx1, x)
      by0 = Math.min(by0, y)
      by1 = Math.max(by1, y)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue
          const n = ny * bw + nx
          if (ink[n] && !seen[n]) {
            seen[n] = 1
            stack.push(n)
          }
        }
    }
    if (count >= 3) boxes.push({ x0: bx0 + left, y0: by0 + top, x1: bx1 + left, y1: by1 + top })
  }
  // A hammer-on/slide arc touching a digit makes one wide piece: keep only the columns where the
  // ink is tall (digits), which splits the piece back into its digits.
  const pieces: Box[] = []
  for (const b of boxes) {
    if (b.x1 - b.x0 + 1 <= spacing * 0.95) {
      pieces.push(b)
      continue
    }
    let runStart = -1
    let lo = Infinity
    let hi = -1
    for (let x = b.x0; x <= b.x1 + 1; x++) {
      let y0 = Infinity
      let y1 = -1
      if (x <= b.x1)
        for (let y = b.y0; y <= b.y1; y++)
          if (ink[(y - top) * bw + x - left]) {
            y0 = Math.min(y0, y)
            y1 = Math.max(y1, y)
          }
      const tall = y1 - y0 + 1 >= spacing * 0.3
      if (tall) {
        if (runStart < 0) runStart = x
        lo = Math.min(lo, y0)
        hi = Math.max(hi, y1)
      } else if (runStart >= 0) {
        pieces.push({ x0: runStart, y0: lo, x1: x - 1, y1: hi })
        runStart = -1
        lo = Infinity
        hi = -1
      }
    }
  }
  // A chord printed large: numbers on neighbouring strings touch and make one piece reaching from
  // one string's band into the next (erasing the lines may have cut it at a line as well). Cut such
  // a piece halfway between the lines it crosses, so each string's number gets its own box (halves
  // cut by a line are joined again below). A piece of a stem left alone in a part is too narrow to
  // be a number and is dropped. Only pieces as narrow as one digit: a time signature's digits, also
  // over several lines, are printed wider. A shorter piece is cut only where it is stacked right
  // on another piece across a line (a lone number between two lines is not two numbers).
  const digitWidth = median(pieces.filter((b) => b.y1 - b.y0 + 1 >= spacing * 0.35 && b.y1 - b.y0 + 1 <= spacing * 1.2 && b.x1 - b.x0 + 1 <= spacing * 1.6).map((b) => b.x1 - b.x0 + 1))
  const mids = lines.slice(1).map((ly, k) => (lines[k] + ly) / 2)
  const stackedOn = (b: Box) =>
    pieces.some((q) => q !== b && Math.min(q.x1, b.x1) - Math.max(q.x0, b.x0) + 1 >= (b.x1 - b.x0 + 1) * 0.5 && ((q.y1 < b.y0 && b.y0 - q.y1 <= thick + 2) || (q.y0 > b.y1 && q.y0 - b.y1 <= thick + 2)))
  const cutPieces = pieces.map((b) => {
    const cuts = mids.filter((m) => b.y0 < m - spacing * 0.2 && b.y1 > m + spacing * 0.2)
    if (!cuts.length || !(b.x1 - b.x0 + 1 <= digitWidth * 1.25) || !(b.y1 - b.y0 + 1 > spacing * 1.15 || stackedOn(b))) return [b]
    const parts: Box[] = []
    ;[b.y0, ...cuts.map((m) => Math.floor(m) + 1)].forEach((ya, k, starts) => {
      const yb = k + 1 < starts.length ? starts[k + 1] - 1 : b.y1
      let px0 = Infinity
      let px1 = -1
      let py0 = Infinity
      let py1 = -1
      for (let y = ya; y <= yb; y++)
        for (let x = b.x0; x <= b.x1; x++)
          if (ink[(y - top) * bw + x - left]) {
            px0 = Math.min(px0, x)
            px1 = Math.max(px1, x)
            py0 = Math.min(py0, y)
            py1 = Math.max(py1, y)
          }
      if (px1 >= 0 && px1 - px0 + 1 >= spacing * 0.3) parts.push({ x0: px0, y0: py0, x1: px1, y1: py1 })
    })
    return parts
  })
  pieces.splice(0, pieces.length, ...cutPieces.flat())
  // Erasing a line can cut a digit whose stroke lies on it into an upper and a lower half: join
  // pieces that overlap horizontally and nearly touch across a line, up to the height of a whole
  // digit (printed digits may be taller than the line spacing).
  const wholeHeight = median(pieces.map((b) => b.y1 - b.y0 + 1).filter((v) => v >= spacing * 0.6 && v <= spacing * 1.5))
  const joinHeight = wholeHeight ? Math.max(spacing * 1.05, Math.min(spacing * 1.4, wholeHeight * 1.15)) : spacing * 1.05
  pieces.sort((a, b) => a.y0 - b.y0)
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      const a = pieces[i]
      const b = pieces[j]
      const overlapX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1
      const gapY = b.y0 - a.y1 - 1
      if (overlapX >= Math.min(a.x1 - a.x0, b.x1 - b.x0) * 0.5 && gapY >= -thick - 2 && gapY <= thick + 2 && Math.max(a.y1, b.y1) - a.y0 + 1 <= joinHeight && lines.some((ly) => ly >= Math.min(a.y1, b.y0) - thick - 1 && ly <= Math.max(a.y1, b.y0) + thick + 1)) {
        pieces[i] = { x0: Math.min(a.x0, b.x0), y0: a.y0, x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) }
        pieces.splice(j, 1)
        j = i
      }
    }
  }
  // Digit-sized pieces only: arcs, ties and stray marks are wider or thinner.
  const digits = pieces.filter((b) => {
    const bh2 = b.y1 - b.y0 + 1
    const bw2 = b.x1 - b.x0 + 1
    if (bh2 < spacing * 0.35 || bh2 > spacing * 1.5 || bw2 > spacing * 1.6) return false
    // Wholly outside the outer lines and cut off by the edge of the search band, its ink going on
    // past it: the lower part of a measure number (or text) printed above the TAB, or the top of a
    // stem below it — not a number. (A number on the outer string straddles its line, even when a
    // stem touches it.)
    const goesOn = (y: number) => y >= 0 && y < h && Array.from({ length: bw2 }, (_, i) => b.x0 + i).some((x) => data[y * w + x] < INK_DARK)
    if (b.y0 === top && b.y1 < lines[0] - thick && goesOn(top - 1)) return false
    if (b.y1 === bottom && b.y0 > lines[lines.length - 1] + thick && goesOn(bottom + 1)) return false
    // Slide strokes and arc ends are thin diagonals: little ink for the size of their box.
    let n = 0
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) n += ink[(y - top) * bw + x - left]
    return n / (bh2 * bw2) >= 0.22
  })
  // Pieces side by side on the same line are one number ("12", "(5)").
  digits.sort((a, b) => a.x0 - b.x0)
  const merged: Box[] = []
  for (const b of digits) {
    const hit = merged.find((m) => b.x0 - m.x1 <= spacing * 0.25 && b.x0 >= m.x0 && Math.min(m.y1, b.y1) - Math.max(m.y0, b.y0) >= (b.y1 - b.y0) * 0.5)
    if (hit) {
      hit.x1 = Math.max(hit.x1, b.x1)
      hit.y0 = Math.min(hit.y0, b.y0)
      hit.y1 = Math.max(hit.y1, b.y1)
    } else merged.push({ ...b })
  }
  return merged
}

/**
 * Strum arrows printed through a TAB chord (↑ ↓): a thin upright line across at least one TAB line,
 * with a solid arrowhead at one end only. Stems start under the TAB (or at a number) and have no
 * head; bar lines run from the top line to the bottom one with nothing at their ends.
 */
function findStrums(g: Gray, lines: number[], spacing: number, x0: number, x1: number, bars: number[]): Strum[] {
  const { width: w, height: h, data } = g
  const sp = spacing
  const dark = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[y * w + x] < INK_DARK
  const ya = Math.max(0, Math.round(lines[0] - sp * 2.5))
  const yb = Math.min(h - 1, Math.round(lines[lines.length - 1] + sp * 2.5))
  // The longest upright dark run in each pixel column (a one-pixel gap is bridged).
  const runs: ({ y0: number; y1: number } | null)[] = []
  const left = Math.max(0, Math.floor(x0))
  const right = Math.min(w - 1, Math.ceil(x1))
  for (let x = left; x <= right; x++) {
    let best: { y0: number; y1: number } | null = null
    let start = -1
    let gap = 0
    for (let y = ya; y <= yb + 2; y++) {
      if (y <= yb && dark(x, y)) {
        if (start < 0) start = y
        gap = 0
      } else if (start >= 0 && ++gap > 1) {
        const end = y - gap
        if (!best || end - start > best.y1 - best.y0) best = { y0: start, y1: end }
        start = -1
        gap = 0
      }
    }
    runs.push(best && best.y1 - best.y0 >= sp * 2 && !bars.some((b) => Math.abs(b - x) <= 3) ? best : null)
  }
  const out: Strum[] = []
  for (let i = 0; i < runs.length; ) {
    if (!runs[i]) {
      i++
      continue
    }
    let j = i
    while (j + 1 < runs.length && runs[j + 1]) j++
    const width = j - i + 1
    if (width <= Math.max(2, sp * 0.25)) {
      // The shaft: the longest run in the group (an anti-aliased line may break in one column).
      const mid = runs.slice(i, j + 1).reduce((a, b) => (b!.y1 - b!.y0 > a!.y1 - a!.y0 ? b : a))!
      const xa = left + i
      const xb = left + j
      const cx = (xa + xb) / 2
      const crossed = lines.filter((ly) => ly > mid.y0 + 1 && ly < mid.y1 - 1).length
      // A solid head: from the tip, ink reaching out on both sides of the line, wider and wider (a
      // triangle; the crossbar of a "4" is at its full width at once). Returns how far it reaches, 0 if none.
      const head = (end: number, step: 1 | -1) => {
        const reachAt: { t: number; e: number }[] = []
        let miss = 0
        for (let t = 0; t <= sp * 0.9; t++) {
          const y = end + step * t
          let l = 0
          while (l <= sp && dark(xa - 1 - l, y)) l++
          let r = 0
          while (r <= sp && dark(xb + 1 + r, y)) r++
          // On a TAB line the ink runs on along the line: that row says nothing (a small head may
          // lie right across a line, so the rows beside it still count).
          if (Math.max(l, r) > sp * 0.6) {
            if (lines.some((ly) => Math.abs(y - ly) <= Math.max(2, sp * 0.1))) continue
            return 0 // a beam or a number beside it
          }
          const e = Math.min(l, r)
          // Past the head's base the ink falls back to the bare line (one thin row is let through).
          const peak = Math.max(0, ...reachAt.map((p) => p.e))
          if (peak >= sp * 0.12 && e < sp * 0.12 && ++miss > 1) break
          if (e >= sp * 0.12) miss = 0
          reachAt.push({ t, e })
        }
        const reach = Math.max(0, ...reachAt.map((p) => p.e))
        if (reach < sp * 0.12) return 0
        const tip = reachAt.find((p) => p.e >= 1)!.t
        const full = reachAt.find((p) => p.e >= reach * 0.8)!.t
        const wide = reachAt.filter((p) => p.e >= sp * 0.12).length
        return wide >= Math.max(3, sp * 0.18) && full - tip >= Math.max(2, sp * 0.15) ? reach : 0
      }
      const up = head(mid.y0, 1)
      const down = head(mid.y1, -1)
      // The shaft is a bare line: away from the head, hardly any ink beside it (a "4" has its
      // crossbar and slant there, a rest sign zigzags).
      const bare = () => {
        let rows = 0
        let side = 0
        for (let y = mid.y0 + (up ? Math.round(sp * 0.9) : 0); y <= mid.y1 - (down ? Math.round(sp * 0.9) : 0); y++) {
          if (lines.some((ly) => Math.abs(y - ly) <= Math.max(2, sp * 0.1))) continue
          rows++
          if (dark(xa - 2, y) || dark(xb + 2, y)) side++
        }
        return rows > 0 && side <= rows * 0.15
      }
      if (crossed >= 1 && mid.y1 - mid.y0 >= sp * 2.5 && !!up !== !!down && bare()) out.push({ x: cx, y0: mid.y0, y1: mid.y1, dir: up ? 'up' : 'down', head: Math.ceil(Math.max(up, down) + width / 2 + 1) })
    }
    i = j + 1
  }
  return out
}

/** A highlighter stroke the user drew over one or more lines of TAB or staff (pixels of the image read). */
export interface MarkedStroke {
  kind: 'tab' | 'staff'
  points: { x: number; y: number }[]
}

/** A staff picked out by the user's strokes: its kind, lines (top first) and extent. */
export interface MarkedStaff {
  kind: 'tab' | 'staff'
  lines: number[]
  spacing: number
  x0: number
  x1: number
}

function cropGray(g: Gray, x0: number, y0: number, x1: number, y1: number): Gray {
  const width = x1 - x0
  const height = y1 - y0
  const data = new Uint8Array(width * height)
  for (let y = 0; y < height; y++) data.set(g.data.subarray((y0 + y) * g.width + x0, (y0 + y) * g.width + x1), y * width)
  return { width, height, data }
}

/**
 * Of the lines grouped as one staff, keeps those that look like its other lines: lines at either
 * end that are much thicker or much shorter (a row of beams under the TAB), or that were only
 * filled in for a gap, are dropped. With a known line count, the best-looking run of that many is kept.
 */
function trimToLookAlike(ys: number[], lines: Line[], want: number): number[] {
  const info = ys.map((y) => {
    const real = lines.find((l) => Math.abs(l.y - y) <= 1)
    return { y, thickness: real?.thickness ?? 0, span: real ? real.x1 - real.x0 : 0, filled: !real }
  })
  const realOnes = info.filter((l) => !l.filled)
  const thick = median(realOnes.map((l) => l.thickness))
  const span = median(realOnes.map((l) => l.span))
  const odd = (l: (typeof info)[number]) => l.filled || l.span < span * 0.8 || l.thickness > thick * 1.6
  let kept = info
  const least = want || 4
  while (kept.length > least && (odd(kept[0]) || odd(kept[kept.length - 1]))) kept = odd(kept[kept.length - 1]) ? kept.slice(0, -1) : kept.slice(1)
  if (want && kept.length > want) {
    let best = 0
    let bestScore = -Infinity
    for (let i = 0; i + want <= kept.length; i++) {
      const run = kept.slice(i, i + want)
      const score = -run.filter(odd).length * 1e6 + run.reduce((t, l) => t + l.span, 0)
      if (score > bestScore) [best, bestScore] = [i, score]
    }
    kept = kept.slice(best, best + want)
  }
  return kept.map((l) => l.y)
}

/**
 * The staves the user's strokes touch, each of the kind of the last stroke that touches it. Lines
 * are looked for in a band around each stroke (a few staff heights above and below, from the
 * page's own line spacing), so a stroke need not be drawn exactly; lines that do not look like the
 * others are trimmed off (see `trimToLookAlike`), and a TAB keeps `strings` lines when that is known.
 */
export function strokeStaves(g: Gray, strokes: MarkedStroke[], strings = 0): MarkedStaff[] {
  if (!strokes.length) return []
  const spacings = commonSpacings(findLines(g))
  // Margin around a stroke: a staff and the rhythm or tuplet marks around it.
  const margin = Math.round(spacings.length ? Math.max(...spacings) * 7 : g.height * 0.06)
  const found: (MarkedStaff & { order: number })[] = []
  // A quick swipe reports few points: the stroke is followed between them too, every few pixels.
  const along = (pts: { x: number; y: number }[]) =>
    pts.flatMap((p, i) => {
      const next = pts[i + 1]
      if (!next) return [p]
      const n = Math.max(1, Math.ceil(Math.hypot(next.x - p.x, next.y - p.y) / 3))
      return Array.from({ length: n }, (_, k) => ({ x: p.x + ((next.x - p.x) * k) / n, y: p.y + ((next.y - p.y) * k) / n }))
    })
  strokes.forEach((given, order) => {
    if (!given.points.length) return
    const st = { kind: given.kind, points: along(given.points) }
    const ys = st.points.map((p) => p.y)
    const y0 = Math.max(0, Math.floor(Math.min(...ys) - margin))
    const y1 = Math.min(g.height, Math.ceil(Math.max(...ys) + margin))
    if (y1 - y0 < 10) return
    // The band spans the full width: a stroke straight down the page meets whole lines.
    const lines = findLines(cropGray(g, 0, y0, g.width, y1))
    for (const group of groupStaves(lines)) {
      const top = group.lines[0]
      const bottom = group.lines[group.lines.length - 1]
      const pad = group.spacing * 0.6
      const touched = st.points.some((p) => p.y - y0 >= top - pad && p.y - y0 <= bottom + pad && p.x >= group.x0 - group.spacing && p.x <= group.x1 + group.spacing)
      if (!touched) continue
      const kept = trimToLookAlike(group.lines, lines, st.kind === 'staff' ? 5 : strings)
      if (kept.length < 2) continue
      const staff = { kind: st.kind, lines: kept.map((y) => y + y0), spacing: (kept[kept.length - 1] - kept[0]) / (kept.length - 1), x0: group.x0, x1: group.x1, order }
      // The same staff met again (bands overlap): the later stroke decides its kind.
      const same = found.findIndex((f) => Math.abs(f.lines[0] - staff.lines[0]) < staff.spacing * 1.5 && Math.min(f.x1, staff.x1) > Math.max(f.x0, staff.x0))
      if (same < 0) found.push(staff)
      else if (found[same].order <= order) found[same] = staff
    }
  })
  return found.sort((a, b) => a.lines[0] - b.lines[0]).map(({ order: _o, ...staff }) => (void _o, staff))
}

// ---------- anchors at the start of a line: the TAB letters and the time signature ----------

type InkBlob = { x0: number; y0: number; x1: number; y1: number }

/**
 * Pieces of ink in a window with the staff lines taken out (a pixel on a line row stays only where
 * ink goes on above or below it: a letter or digit crossing the line, not the line itself).
 */
function inkBlobs(g: Gray, wx0: number, wy0: number, wx1: number, wy1: number, lineYs: number[], spacing: number): InkBlob[] {
  const x0 = Math.max(0, Math.floor(wx0))
  const y0 = Math.max(0, Math.floor(wy0))
  const x1 = Math.min(g.width, Math.ceil(wx1))
  const y1 = Math.min(g.height, Math.ceil(wy1))
  const w = x1 - x0
  const h = y1 - y0
  if (w < 3 || h < 3) return []
  const ink = (x: number, y: number) => x >= 0 && y >= 0 && x < g.width && y < g.height && g.data[y * g.width + x] < INK_DARK
  // Lines can be several pixels thick in an enlarged image: a quarter of a spacing either side.
  const reach = Math.max(1.5, spacing * 0.25)
  const onLine = (y: number) => lineYs.some((l) => Math.abs(l - y) <= reach)
  // Long horizontal stretches of ink are lines too, also ones not found yet (hidden under numbers).
  const longRun = new Uint8Array(w * h)
  const minRun = Math.max(8, Math.round(spacing * 1.5))
  for (let y = 0; y < h; y++) {
    let run = 0
    for (let x = 0; x <= w; x++) {
      if (x < w && ink(x + x0, y + y0)) run++
      else {
        if (run >= minRun) for (let k = x - run; k < x; k++) longRun[y * w + k] = 1
        run = 0
      }
    }
  }
  const on = new Uint8Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const X = x + x0
      const Y = y + y0
      if (!ink(X, Y)) continue
      if ((onLine(Y) || longRun[y * w + x]) && !ink(X, Math.round(Y - reach - 2)) && !ink(X, Math.round(Y + reach + 2))) continue
      on[y * w + x] = 1
    }
  const out: InkBlob[] = []
  const stack: number[] = []
  for (let i = 0; i < on.length; i++) {
    if (on[i] !== 1) continue
    on[i] = 2
    stack.push(i)
    const b = { x0: w, y0: h, x1: -1, y1: -1 }
    while (stack.length) {
      const k = stack.pop()!
      const x = k % w
      const y = (k - x) / w
      b.x0 = Math.min(b.x0, x)
      b.x1 = Math.max(b.x1, x)
      b.y0 = Math.min(b.y0, y)
      b.y1 = Math.max(b.y1, y)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx
          const yy = y + dy
          if (xx < 0 || yy < 0 || xx >= w || yy >= h || on[yy * w + xx] !== 1) continue
          on[yy * w + xx] = 2
          stack.push(yy * w + xx)
        }
    }
    // Specks and long thin bars (bar lines, the brace) are not letters or digits.
    const bw = b.x1 - b.x0 + 1
    const bh = b.y1 - b.y0 + 1
    if (bw < spacing * 0.2 || bh < spacing * 0.3) continue
    if (bh > spacing * 2.6 && bw < spacing * 0.5) continue
    out.push({ x0: b.x0 + x0, y0: b.y0 + y0, x1: b.x1 + x0, y1: b.y1 + y0 })
  }
  return out
}

const centreX = (b: InkBlob) => (b.x0 + b.x1) / 2
const heightOf = (b: InkBlob) => b.y1 - b.y0 + 1
const widthOf = (b: InkBlob) => b.x1 - b.x0 + 1
const alike = (a: number, b: number, ratio: number) => Math.max(a, b) <= Math.min(a, b) * ratio

/** The "T A B" letters at the start of a TAB line: three pieces of about one size stacked in a column. */
function findTabLetters(blobs: InkBlob[], spacing: number): InkBlob | null {
  // Letters are a real size: at least about half a spacing (and a few pixels) each way.
  const letters = blobs
    .filter((b) => heightOf(b) <= spacing * 2.2 && heightOf(b) >= Math.max(4, spacing * 0.6) && widthOf(b) >= Math.max(3, spacing * 0.4))
    .sort((a, b) => a.y0 - b.y0)
  let best: InkBlob | null = null
  for (let i = 0; i < letters.length; i++)
    for (let j = i + 1; j < letters.length; j++)
      for (let k = j + 1; k < letters.length; k++) {
        const [t, a, b] = [letters[i], letters[j], letters[k]]
        const wide = Math.max(widthOf(t), widthOf(a), widthOf(b))
        if (Math.abs(centreX(t) - centreX(a)) > wide * 0.6 || Math.abs(centreX(a) - centreX(b)) > wide * 0.6) continue
        if (!alike(heightOf(t), heightOf(a), 1.6) || !alike(heightOf(a), heightOf(b), 1.6) || !alike(widthOf(t), widthOf(b), 2)) continue
        const gap1 = a.y0 - t.y1
        const gap2 = b.y0 - a.y1
        const tall = Math.max(heightOf(t), heightOf(a), heightOf(b))
        if (gap1 < -spacing * 0.2 || gap2 < -spacing * 0.2 || gap1 > tall || gap2 > tall || !alike(Math.max(gap1, 1), Math.max(gap2, 1), 3)) continue
        // T to B spans at least two spacings: the letters stand across several lines.
        if (b.y1 - t.y0 < spacing * 2) continue
        const found = { x0: Math.min(t.x0, a.x0, b.x0), y0: t.y0, x1: Math.max(t.x1, a.x1, b.x1), y1: b.y1 }
        if (!best || found.x0 < best.x0) best = found
      }
  return best
}

/**
 * The time signature: two digits of one size stacked, clearly taller than fret numbers (more than
 * a line spacing each), or one tall piece where the digits touch (or the sign C). Only its middle
 * is used: that is the middle of the staff.
 */
function findTimeSignatureMiddle(blobs: InkBlob[], spacing: number, after: number): number | null {
  const digits = blobs.filter((b) => b.x0 >= after && heightOf(b) >= spacing * 1.2 && heightOf(b) <= spacing * 4).sort((a, b) => a.x0 - b.x0)
  for (const up of digits)
    for (const low of digits) {
      if (low === up || low.y0 <= up.y0) continue
      if (Math.abs(centreX(up) - centreX(low)) > Math.max(widthOf(up), widthOf(low)) * 0.5) continue
      if (!alike(heightOf(up), heightOf(low), 1.5) || !alike(widthOf(up), widthOf(low), 1.6)) continue
      const gap = low.y0 - up.y1
      if (gap < -spacing * 0.15 || gap > spacing * 0.9) continue
      return (up.y0 + low.y1 + up.y1 + low.y0) / 4
    }
  // The digits touching (or C): one tall piece close after the letters, not wider than two spacings.
  const one = blobs
    .filter((b) => b.x0 >= after && b.x0 <= after + spacing * 4 && heightOf(b) >= spacing * 1.8 && heightOf(b) <= spacing * 4.5 && widthOf(b) >= spacing * 0.6 && widthOf(b) <= spacing * 2)
    .sort((a, b) => a.x0 - b.x0)[0]
  return one ? (one.y0 + one.y1) / 2 : null
}

/**
 * A faint or broken line near `y`: the row (within a third of a spacing) with the most ink in runs
 * of at least a quarter spacing, when that covers at least 40% of the staff's width.
 */
function faintLineNear(g: Gray, y: number, spacing: number, x0: number, x1: number): number | null {
  const left = Math.max(0, Math.round(x0))
  const right = Math.min(g.width, Math.round(x1))
  // Short pieces count too: a thin line drawn faintly or scaled down breaks up into dashes.
  const minRun = Math.max(3, Math.round(spacing * 0.25))
  let best = -1
  let bestY = 0
  for (let yy = Math.round(y - spacing * 0.33); yy <= Math.round(y + spacing * 0.33); yy++) {
    if (yy < 0 || yy >= g.height) continue
    let sum = 0
    let run = 0
    for (let x = left; x <= right; x++) {
      if (x < right && g.data[yy * g.width + x] < 215) run++
      else {
        if (run >= minRun) sum += run
        run = 0
      }
    }
    if (sum > best) [best, bestY] = [sum, yy]
  }
  return best >= (right - left) * 0.4 ? bestY : null
}

/**
 * Corrects a staff's lines with the marks at its start. The TAB letters always lie within the
 * staff: lines are looked for beyond the outer ones until they are covered. The time signature's
 * middle is the staff's middle: lines are added on the short side (where a faint line is found) or
 * dropped from the long side until the staff is even about it. Spacing comes from the lines
 * themselves, never from the size of the letters or digits. A staff with neither mark is left as it is.
 */
function anchorLines<S extends { kind?: 'tab' | 'staff'; lines: number[]; spacing: number; x0: number; x1: number }>(g: Gray, s: S): S {
  if (s.lines.length < 2) return s
  const gaps = s.lines.slice(1).map((y, i) => y - s.lines[i])
  const sp = median(gaps)
  if (!(sp > 3)) return s
  const top = s.lines[0]
  const bottom = s.lines[s.lines.length - 1]
  const blobs = inkBlobs(g, s.x0 - sp, top - sp * 4, s.x0 + sp * 10, bottom + sp * 4, s.lines, sp)
  const letters = findTabLetters(blobs.filter((b) => centreX(b) < s.x0 + sp * 5), sp)
  // The time signature is printed on the staff: a middle outside the lines found is something else.
  const found = findTimeSignatureMiddle(blobs, sp, letters ? letters.x1 : s.x0 + sp * 0.5)
  const middle = found !== null && found > top + sp * 0.5 && found < bottom - sp * 0.5 ? found : null
  if (!letters && middle === null) return s
  // Five lines with no TAB letters are a staff (its time signature sits on the middle line): left as found.
  if (!letters && s.lines.length === 5 && s.kind !== 'tab') return s
  // Lines are only recovered here, not made up: at most two are added.
  let added = 0
  let ys = [...s.lines]
  const near = (y: number) => faintLineNear(g, y, sp, s.x0, s.x1)
  // The letters lie within the staff: reach them with lines found above or below.
  if (letters) {
    while (added < 2 && ys[0] > letters.y0 + sp * 0.3) {
      const y = near(ys[0] - sp)
      if (y === null) break
      ys = [y, ...ys]
      added++
    }
    while (added < 2 && ys[ys.length - 1] < letters.y1 - sp * 0.3) {
      const y = near(ys[ys.length - 1] + sp)
      if (y === null) break
      ys = [...ys, y]
      added++
    }
  }
  // Beyond the letters, an outer line with much less ink along it than the lines beside the letters
  // is not a staff line (a row of beams, a line only filled in for a gap): dropped. Real outer
  // strings of a 7- or 8-string TAB are full lines and stay.
  if (letters) {
    const cover = (y: number) => {
      let most = 0
      for (let yy = Math.round(y) - 1; yy <= Math.round(y) + 1; yy++) {
        if (yy < 0 || yy >= g.height) continue
        let n = 0
        for (let x = Math.max(0, Math.round(s.x0)); x < Math.min(g.width, Math.round(s.x1)); x++) if (g.data[yy * g.width + x] < 215) n++
        most = Math.max(most, n / Math.max(1, s.x1 - s.x0))
      }
      return most
    }
    const inside = ys.filter((y) => y >= letters.y0 - sp * 0.3 && y <= letters.y1 + sp * 0.3)
    const usual = inside.length ? median(inside.map(cover)) : 0
    const thin = (y: number) => (y < letters.y0 - sp * 0.3 || y > letters.y1 + sp * 0.3 ? cover(y) < usual * 0.8 : false)
    while (ys.length > 3 && thin(ys[ys.length - 1])) ys = ys.slice(0, -1)
    while (ys.length > 3 && thin(ys[0])) ys = ys.slice(1)
  }
  // The staff is even about the time signature's middle.
  if (middle !== null) {
    for (let k = 0; k < 8; k++) {
      const off = (ys[0] + ys[ys.length - 1]) / 2 - middle
      if (Math.abs(off) <= sp * 0.3) break
      const low = off > 0 // more of the staff below the middle than above
      const extra = added < 2 ? (low ? near(ys[0] - sp) : near(ys[ys.length - 1] + sp)) : null
      if (extra !== null && Math.abs((low ? (extra + ys[ys.length - 1]) / 2 : (ys[0] + extra) / 2) - middle) < Math.abs(off)) {
        ys = low ? [extra, ...ys] : [...ys, extra]
        added++
        continue
      }
      if (ys.length <= 3) break
      // Never drop a line the letters need.
      const next = low ? ys.slice(0, -1) : ys.slice(1)
      if (letters && (next[0] > letters.y0 + sp * 0.3 || next[next.length - 1] < letters.y1 - sp * 0.3)) break
      ys = next
    }
  }
  // The letters say it is TAB (five lines found are then a TAB that lost one, not a staff).
  const kind = s.kind ?? (letters ? ('tab' as const) : undefined)
  if (kind === s.kind && ys.length === s.lines.length && ys.every((y, i) => y === s.lines[i])) return s
  return { ...s, ...(kind ? { kind } : {}), lines: ys, spacing: (ys[ys.length - 1] - ys[0]) / (ys.length - 1) }
}

/**
 * What a line of music holds, as a check on its kind: staff notation is note heads on stems (the
 * "bean sprouts" 豆芽菜), TAB is fret numbers sitting on the lines. Note heads are counted with the
 * staff's own detector (filled heads with a stem, beamed groups too) on five of its lines; numbers
 * are boxes on the lines that are drawn with thin strokes (not solid like a head). Null when
 * neither is clearly more: then the kind is decided from the lines as before.
 */
function contentKind(g: Gray, s: { lines: number[]; spacing: number; x0: number; x1: number }): 'tab' | 'staff' | null {
  const sp = s.spacing
  if (s.lines.length < 4 || !(sp > 3)) return null
  // Five lines for the note-head detector: the first five, or four plus one more below.
  const five = s.lines.length >= 5 ? s.lines.slice(0, 5) : [...s.lines, s.lines[s.lines.length - 1] + sp]
  const probe: Staff = { kind: 'staff', lines: five, spacing: sp, x0: s.x0, x1: s.x1, barLines: [], numbers: [], columns: [] }
  const heads = findStaffSymbols(g, probe).heads.filter((h) => h.filled).length
  const boxes = findNumberBoxes(g, s.lines, sp, s.x0, s.x1, [])
  const digits = boxes.filter((b) => {
    const w = b.x1 - b.x0 + 1
    const h = b.y1 - b.y0 + 1
    if (h > sp * 1.3) return false
    let ink = 0
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) if (g.data[y * g.width + x] < INK_DARK) ink++
    return ink / (w * h) < 0.55 // thin strokes, not a solid head
  }).length
  if (heads >= 3 && heads >= digits * 0.5) return 'staff'
  if (digits >= 4 && heads * 4 <= digits) return 'tab'
  return null
}

/**
 * Finds the TAB and staves on the page. With `strokes` (highlighter marks by the user), only the
 * staves they touch are taken, each as the kind marked; `strings` (0 = not known) is the number of
 * TAB lines to keep.
 */
export function detectTab(input: Gray, opts: { strokes?: MarkedStroke[]; strings?: number } = {}): Detection {
  const g = enhanceContrast(input)
  const marked = opts.strokes?.length ? strokeStaves(g, opts.strokes, opts.strings ?? 0) : null
  // The TAB letters and the time signature at the start of a line correct its lines (see anchorLines).
  // Then, where no mark said what a line is, what it holds does: note heads, or numbers on the lines.
  // `byContent`: the kind came from what is on the lines (not from a mark).
  type Group = { kind?: 'tab' | 'staff'; byContent?: boolean; lines: number[]; spacing: number; x0: number; x1: number }
  const found: Group[] = marked ?? groupStaves(findLines(g))
  const groups: Group[] = found
    .map((s) => anchorLines(g, s))
    .map((s) => {
      if (s.kind) return s
      const kind = contentKind(g, s)
      return kind ? { ...s, kind, byContent: true } : s
    })
  const narrow = Math.min(...groups.map((s) => s.spacing))
  const mixed = groups.some((s) => s.spacing > narrow * 1.2)
  // Marks and contents say what a line is; otherwise, with both kinds present, TAB lines are the
  // wider spaced ones, and alone, 5 lines is a staff.
  const isTab = (s: (typeof groups)[number]) => (s.kind ? s.kind === 'tab' : mixed ? s.spacing > narrow * 1.2 : s.lines.length !== 5)
  // Five lines that only their numbers showed to be TAB: a 5-string bass TAB, unless its bar lines
  // run on a spacing beyond them (then it is a 6-line TAB that lost its top or bottom line).
  for (const s of groups) {
    if (!isTab(s) || !s.byContent || s.lines.length !== 5 || opts.strings) continue
    const top = s.lines[0]
    const bottom = s.lines[4]
    const barsBelow = findBarLines(g, top, bottom + s.spacing, s.x0, s.x1).length
    const barsAbove = findBarLines(g, top - s.spacing, bottom, s.x0, s.x1).length
    if (barsBelow || barsAbove) {
      if (barsBelow >= barsAbove) s.lines.push(bottom + s.spacing)
      else s.lines.unshift(top - s.spacing)
    }
  }
  // A TAB with fewer lines than the others lost its top or bottom line. Bar lines run exactly from
  // the top line to the bottom one, so the side that keeps them is the right one.
  const tabCounts = groups.filter(isTab).map((s) => s.lines.length)
  const most = tabCounts.length ? Math.max(...tabCounts) : 0
  // Marked TAB stands alone, with no other TAB to compare: the string count when it is known, and
  // five lines are taken as a six-line TAB that lost one (a 5-string TAB needs the count set).
  // (The same when the TAB letters showed a staff is TAB.)
  // (Not when only the numbers on it said it is TAB: five lines of numbers may be a 5-string bass.)
  const usual = marked || groups.some((s) => s.kind === 'tab' && !s.byContent) ? opts.strings || (most === 5 ? 6 : most) : most
  for (const s of groups) {
    if (!isTab(s)) continue
    while (s.lines.length < usual) {
      const above = s.lines[0] - s.spacing
      const below = s.lines[s.lines.length - 1] + s.spacing
      const barsBelow = findBarLines(g, s.lines[0], below, s.x0, s.x1).length
      const barsAbove = findBarLines(g, above, s.lines[s.lines.length - 1], s.x0, s.x1).length
      const down = barsBelow !== barsAbove ? barsBelow > barsAbove : bandInk(g, below, s.spacing, s.x0, s.x1) >= bandInk(g, above, s.spacing, s.x0, s.x1)
      if (down) s.lines.push(below)
      else s.lines.unshift(above)
    }
  }
  const relaxedBars = new Map<Staff, number[]>()
  const staves: Staff[] = groups.map((s) => {
    const kind = isTab(s) ? 'tab' : 'staff'
    const staff: Staff = { kind, lines: s.lines, spacing: s.spacing, x0: s.x0, x1: s.x1, barLines: [], numbers: [], columns: [] }
    if (kind !== 'tab') {
      const others = groups.flatMap((o) => (o === s ? [] : [o.lines[0], o.lines[o.lines.length - 1]]))
      staff.barLines = findBarLines(g, s.lines[0], s.lines[s.lines.length - 1], s.x0, s.x1, s.lines, s.spacing, others)
      relaxedBars.set(staff, findBarLines(g, s.lines[0], s.lines[s.lines.length - 1], s.x0, s.x1, s.lines, s.spacing, others, true, true))
      const brackets = findTupletBrackets(g, staff)
      staff.tuplets = brackets.ranges
      staff.tupletNumbers = brackets.numbers
      if (s.lines.length === 5) {
        const found = findStaffSymbols(g, staff)
        staff.heads = found.heads
        staff.rests = found.rests
        staff.keySignature = found.keySignature
      }
      return staff
    }
    const top = s.lines[0]
    const bottom = s.lines[s.lines.length - 1]
    // TAB with rhythm under it: a stem from a number on a high string crosses every line too, but
    // goes on below the TAB; a bar line stops at the bottom line (or joins another staff).
    staff.barLines = findBarLines(g, top, bottom, s.x0, s.x1, s.lines, s.spacing, groups.flatMap((o) => (o === s ? [] : [o.lines[0], o.lines[o.lines.length - 1]])), false)
    // Strum arrows are taken out first: they are neither numbers nor stems.
    // (Looked for everywhere: an arrow whose shaft spans the lines passes for a bar line, its head
    // for a measure number printed on it. Such a "bar line" is dropped.)
    const strums = findStrums(g, s.lines, s.spacing, s.x0, s.x1, [])
    if (strums.length) {
      staff.strums = strums
      staff.barLines = staff.barLines.filter((b) => !strums.some((a) => Math.abs(a.x - b) <= Math.max(3, a.head * 0.5)))
    }
    const arrowInk = strums.map((a) => ({ x0: Math.floor(a.x - a.head), y0: a.y0 - 1, x1: Math.ceil(a.x + a.head), y1: a.y1 + 1 }))
    // The "TAB" clef letters stand right after the start of each line.
    const found = findNumberBoxes(g, s.lines, s.spacing, s.x0, s.x1, staff.barLines, arrowInk).filter((b) => (b.x0 + b.x1) / 2 > s.x0 + s.spacing * 2.2)
    // A time signature in the TAB is printed much taller than the fret numbers.
    // (Measured on the digit-sized boxes: small marks — dots, pieces of arcs — must not pull it down.)
    const heights = found.map((b) => b.y1 - b.y0 + 1)
    const digitSized = heights.filter((v) => v >= s.spacing * 0.6)
    const usualHeight = median(digitSized.length >= heights.length * 0.25 ? digitSized : heights)
    const boxes = found.filter((b) => b.y1 - b.y0 + 1 <= usualHeight * 1.35)
    // Columns: numbers whose centres line up vertically.
    const centres = boxes.map((b) => (b.x0 + b.x1) / 2)
    const order = centres.map((_, i) => i).sort((a, b) => centres[a] - centres[b])
    const columnOf = new Array<number>(boxes.length)
    for (const i of order) {
      const last = staff.columns.length - 1
      if (last >= 0 && centres[i] - staff.columns[last] <= s.spacing * 0.55) columnOf[i] = last
      else {
        staff.columns.push(centres[i])
        columnOf[i] = staff.columns.length - 1
      }
    }
    staff.numbers = boxes.map((box, i) => {
      const cy = (box.y0 + box.y1) / 2
      const cx = centres[i]
      // Check on the high-contrast image: the lines measured right beside this number (they may
      // slope or bend in a photo), then the one nearest the number's centre.
      const local = localLines(g, box, s.lines, s.spacing)
      let string = 0
      local.forEach((ly, k) => {
        if (Math.abs(ly - cy) < Math.abs(local[string] - cy)) string = k
      })
      const offLine = Math.abs(local[string] - cy) / s.spacing
      return { box, string: string + 1, column: columnOf[i], measure: staff.barLines.filter((b) => b < cx).length, offLine, ...(offLine > 0.3 ? { uncertain: true } : {}) }
    })
    staff.numbers.sort((a, b) => a.column - b.column || a.string - b.string)
    for (const n of staff.numbers) if (isStroke(g, n.box, s.lines, s.spacing)) n.stroke = true
    // Grace notes are printed in a smaller size.
    const normal = median(staff.numbers.filter((n) => !n.stroke).map((n) => n.box.y1 - n.box.y0 + 1))
    for (const n of staff.numbers) if (!n.stroke && n.box.y1 - n.box.y0 + 1 < normal * 0.8) n.small = true
    findLinks(g, staff)
    staff.rhythm = findRhythm(g, staff)
    return staff
  })
  // Bar lines that only pass the relaxed test (handwriting) count when at least two other staves
  // have a bar line at about the same place: lead-sheet bars line up down the page, stems do not.
  const fives = staves.filter((st) => st.kind === 'staff')
  for (const st of fives) {
    const near = (x: number, o: Staff) => [...o.barLines, ...(relaxedBars.get(o) ?? [])].some((b) => Math.abs(b - x) <= st.spacing * 1.2)
    const extra = (relaxedBars.get(st) ?? []).filter((x) => !st.barLines.some((b) => Math.abs(b - x) <= st.spacing) && fives.filter((o) => o !== st && near(x, o)).length >= 2)
    if (extra.length) st.barLines = [...st.barLines, ...extra].sort((a, b) => a - b)
  }
  // Still missing: where most other staves have a bar line, a column dark all the way down this
  // staff is taken as one too (a note written tight against the bar line can hide it from the tests).
  for (const st of fives) {
    const others = fives.filter((o) => o !== st)
    if (others.length < 2) continue
    const candidates = others.flatMap((o) => o.barLines)
    for (const x of candidates) {
      if (st.barLines.some((b) => Math.abs(b - x) <= st.spacing * 1.5)) continue
      if (others.filter((o) => o.barLines.some((b) => Math.abs(b - x) <= st.spacing * 1.2)).length < Math.max(2, Math.ceil(others.length * 0.6))) continue
      const top = Math.round(st.lines[0])
      const bottom = Math.round(st.lines[st.lines.length - 1])
      for (let cx = Math.round(x - st.spacing); cx <= Math.round(x + st.spacing); cx++) {
        let dark = 0
        for (let y = top; y <= bottom; y++) if ([cx - 1, cx, cx + 1].some((xx) => xx >= 0 && xx < g.width && g.data[y * g.width + xx] < LINE_DARK)) dark++
        if (dark >= (bottom - top + 1) * 0.95) {
          st.barLines = [...st.barLines, cx].sort((a, b) => a - b)
          break
        }
      }
    }
  }
  return { width: g.width, height: g.height, staves }
}
