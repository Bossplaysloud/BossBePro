// A reference chart of standard music symbols for the AI: rests, note values, time signatures,
// tuplets and TAB marks, each labelled with what to answer for it. Drawn with Bravura, the
// engraving font that comes with the app (alphaTab's), and put under each line of music sent.

const FONT = 'BravuraChart'
const W = 1200 // drawn width; scaled to the image it goes under

let fontLoad: Promise<boolean> | null = null
function loadFont(): Promise<boolean> {
  fontLoad ??= (async () => {
    try {
      const face = new FontFace(FONT, `url(${new URL('alphatab/font/Bravura.woff2', document.baseURI).href})`)
      await face.load()
      document.fonts.add(face)
      return true
    } catch {
      return false
    }
  })()
  return fontLoad
}

type Draw = (ctx: CanvasRenderingContext2D, x: number, mid: number, sp: number) => void
interface Cell {
  draw: Draw
  label: string
  answer: string
}

const glyph = (code: number, dx = 0, dy = 0): Draw => (ctx, x, mid, sp) => {
  ctx.font = `${sp * 4}px ${FONT}`
  ctx.fillText(String.fromCodePoint(code), x + dx * sp, mid + dy * sp)
}
const both = (...ds: Draw[]): Draw => (ctx, x, mid, sp) => ds.forEach((d) => d(ctx, x, mid, sp))
const text = (s: string, dx: number, dy: number, size = 1.3, weight = 'bold'): Draw => (ctx, x, mid, sp) => {
  ctx.font = `${weight} ${sp * size}px sans-serif`
  ctx.fillText(s, x + dx * sp, mid + dy * sp)
}
const line = (x0: number, y0: number, x1: number, y1: number): Draw => (ctx, x, mid, sp) => {
  ctx.beginPath()
  ctx.moveTo(x + x0 * sp, mid + y0 * sp)
  ctx.lineTo(x + x1 * sp, mid + y1 * sp)
  ctx.stroke()
}
const arc = (x0: number, x1: number, y: number): Draw => (ctx, x, mid, sp) => {
  ctx.beginPath()
  ctx.moveTo(x + x0 * sp, mid + y * sp)
  ctx.quadraticCurveTo(x + ((x0 + x1) / 2) * sp, mid + (y - 1.2) * sp, x + x1 * sp, mid + y * sp)
  ctx.stroke()
}

// SMuFL code points (Bravura).
const REST = { whole: 0xe4e3, half: 0xe4e4, quarter: 0xe4e5, eighth: 0xe4e6, sixteenth: 0xe4e7, thirtySecond: 0xe4e8 }
const NOTE = { whole: 0xe1d2, half: 0xe1d3, quarter: 0xe1d5, eighth: 0xe1d7, sixteenth: 0xe1d9 }
const TIME = (d: number) => 0xe080 + d
const COMMON = 0xe08a
const CUT = 0xe08b
const DOT = 0xe1e7

const SECTIONS: { title: string; staff: 'tab' | 'staff'; cells: Cell[] }[] = [
  {
    title: 'RESTS (often printed inside the TAB lines; they are not fret numbers)',
    staff: 'tab',
    cells: [
      { draw: glyph(REST.whole, 0, -1), label: 'whole rest (block hanging from a line)', answer: 'rest, 1' },
      { draw: glyph(REST.half), label: 'half rest (block sitting on a line)', answer: 'rest, 2' },
      { draw: glyph(REST.quarter), label: 'quarter rest (zigzag)', answer: 'rest, 4' },
      { draw: glyph(REST.eighth), label: 'eighth rest (like a 7 with a dot)', answer: 'rest, 8' },
      { draw: glyph(REST.sixteenth), label: 'sixteenth rest (two dots)', answer: 'rest, 16' },
      { draw: glyph(REST.thirtySecond), label: '32nd rest (three dots)', answer: 'rest, 32' },
    ],
  },
  {
    title: 'NOTE VALUES (stems under the TAB, or notes in the staff above)',
    staff: 'staff',
    cells: [
      { draw: glyph(NOTE.whole), label: 'whole note (no stem)', answer: 'duration 1' },
      { draw: glyph(NOTE.half), label: 'half note (hollow / short stem)', answer: 'duration 2' },
      { draw: glyph(NOTE.quarter), label: 'quarter note (stem, no flag)', answer: 'duration 4' },
      { draw: glyph(NOTE.eighth), label: 'eighth (1 flag or beam)', answer: 'duration 8' },
      { draw: glyph(NOTE.sixteenth), label: 'sixteenth (2 flags or beams)', answer: 'duration 16' },
      { draw: both(glyph(NOTE.quarter), glyph(DOT, 1.6, 0)), label: 'dotted quarter (dot after it)', answer: 'duration 4, dotted' },
    ],
  },
  {
    title: 'TIME SIGNATURES, TUPLETS',
    staff: 'tab',
    cells: [
      { draw: both(glyph(TIME(4), 0, -1), glyph(TIME(4), 0, 1)), label: 'four-four', answer: 'time signature 4/4' },
      { draw: both(glyph(TIME(3), 0, -1), glyph(TIME(4), 0, 1)), label: 'three-four', answer: 'time signature 3/4' },
      { draw: both(glyph(TIME(6), 0, -1), glyph(TIME(8), 0, 1)), label: 'six-eight', answer: 'time signature 6/8' },
      { draw: glyph(COMMON), label: 'common time (C)', answer: 'time signature 4/4' },
      { draw: glyph(CUT), label: 'cut time (C with a line)', answer: 'time signature 2/2' },
      {
        draw: both(line(-0.2, 3.6, 0.6, 3.6), text('3', 1, 4.1, 1.2), line(1.8, 3.6, 2.8, 3.6), line(-0.2, 3.6, -0.2, 3.1), line(2.8, 3.6, 2.8, 3.1), text('2', 0, 0.45), text('3', 1.1, 0.45), text('5', 2.2, 0.45)),
        label: 'tuplet bracket "3" over three notes',
        answer: 'tuplet 3 for those notes',
      },
    ],
  },
  {
    title: 'TAB MARKS (on or between fret numbers)',
    staff: 'tab',
    cells: [
      { draw: both(text('5', 0, 0.45), text('7', 2.4, 0.45), arc(0.4, 2.8, -0.8), text('H', 1.25, -2.2, 1)), label: 'arc up with H: hammer-on', answer: 'technique hammer' },
      { draw: both(text('7', 0, 0.45), text('5', 2.4, 0.45), arc(0.4, 2.8, -0.8), text('P', 1.3, -2.2, 1)), label: 'arc down with P: pull-off', answer: 'technique pull' },
      { draw: both(text('5', 0, 0.45), text('7', 2.6, 0.45), line(1, 0.6, 2.4, -0.6)), label: 'slanted line (or sl.): slide', answer: 'technique slide' },
      { draw: both(text('x', 0.2, 0.45), text('(5)', 1.8, 0.45)), label: 'x = dead note; (5) = ghost note', answer: '"x" / "(5)"' },
      { draw: both(text('<12>', 0, 0.45, 1.2)), label: 'harmonic (<12>, N.H., Harm.)', answer: '"<12>", marks harmonic' },
      { draw: both(text('7', 0, 0.45), line(0.9, -0.2, 1.8, -2.2), line(1.8, -2.2, 1.5, -1.7), line(1.8, -2.2, 2.05, -1.7), text('full', 1.4, -2.6, 0.9, 'normal')), label: 'bend arrow with "full" / "1/2"', answer: 'marks bendFull / bendHalf' },
    ],
  },
]

/** Draws the chart at width W; null when the music font cannot be loaded. */
async function drawChart(): Promise<HTMLCanvasElement | null> {
  if (!(await loadFont())) return null
  const sp = 10
  const cols = 6
  const cellW = W / cols
  const head = 34
  const rowH = 150
  const out = document.createElement('canvas')
  out.width = W
  out.height = 56 + SECTIONS.length * (head + rowH) + 10
  const ctx = out.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, out.width, out.height)
  ctx.fillStyle = '#000'
  ctx.strokeStyle = '#000'
  ctx.lineWidth = 1.5
  ctx.textBaseline = 'alphabetic'
  ctx.font = 'bold 22px sans-serif'
  ctx.fillText('REFERENCE CHART: standard symbols, NOT part of the sheet', 12, 34)
  let y = 56
  for (const sec of SECTIONS) {
    ctx.font = 'bold 15px sans-serif'
    ctx.fillStyle = '#333'
    ctx.fillText(sec.title, 12, y + 22)
    ctx.fillStyle = '#000'
    y += head
    sec.cells.forEach((cell, i) => {
      const x0 = i * cellW
      const mid = y + 52
      // A short piece of staff (6 TAB lines or 5 staff lines) behind each symbol.
      const n = sec.staff === 'tab' ? 6 : 5
      ctx.save()
      ctx.strokeStyle = '#999'
      ctx.lineWidth = 1
      for (let k = 0; k < n; k++) {
        const ly = mid + (k - (n - 1) / 2) * sp * (sec.staff === 'tab' ? 1 : 1)
        ctx.beginPath()
        ctx.moveTo(x0 + 14, ly)
        ctx.lineTo(x0 + cellW - 14, ly)
        ctx.stroke()
      }
      ctx.restore()
      cell.draw(ctx, x0 + cellW / 2 - sp * 1.4, mid, sp)
      ctx.font = '12px sans-serif'
      ctx.fillStyle = '#222'
      wrap(ctx, cell.label, x0 + 10, y + 104, cellW - 20, 14)
      ctx.font = 'bold 12px sans-serif'
      ctx.fillStyle = '#b00020'
      ctx.fillText(`→ ${cell.answer}`, x0 + 10, y + 140)
      ctx.fillStyle = '#000'
    })
    y += rowH
  }
  return out
}

/** Writes text in up to two lines inside `width`. */
function wrap(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, width: number, lineH: number) {
  const words = s.split(' ')
  let lineText = ''
  let row = 0
  for (const w of words) {
    const next = lineText ? `${lineText} ${w}` : w
    if (ctx.measureText(next).width > width && lineText) {
      ctx.fillText(lineText, x, y + row * lineH)
      lineText = w
      if (++row > 1) return
    } else lineText = next
  }
  if (lineText && row <= 1) ctx.fillText(lineText, x, y + row * lineH)
}

let chart: Promise<HTMLCanvasElement | null> | null = null

/**
 * The image with the reference chart under it, below a thick line, scaled to the image's width.
 * The image as it was when the chart cannot be drawn.
 */
export async function withSymbolChart(image: HTMLCanvasElement): Promise<{ canvas: HTMLCanvasElement; chart: boolean }> {
  chart ??= drawChart()
  const c = await chart
  if (!c) return { canvas: image, chart: false }
  const k = image.width / c.width
  const gap = Math.round(Math.max(12, image.width / 100))
  const out = document.createElement('canvas')
  out.width = image.width
  out.height = image.height + gap * 2 + Math.round(c.height * k)
  const ctx = out.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, out.width, out.height)
  ctx.drawImage(image, 0, 0)
  ctx.fillStyle = '#000'
  ctx.fillRect(0, image.height + gap - 2, out.width, Math.max(3, gap / 3))
  ctx.drawImage(c, 0, image.height + gap * 2, out.width, Math.round(c.height * k))
  return { canvas: out, chart: true }
}

/** The chart alone (for checking how it looks). */
export function symbolChart(): Promise<HTMLCanvasElement | null> {
  chart ??= drawChart()
  return chart
}
