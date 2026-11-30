// TAB recognition where the app locates everything and the AI only reads.
//
// The detector (lib/tabDetect) finds the TAB lines, bar lines and every fret number with its
// string and column. The image is sent with a thin box around each number and a column number
// under the TAB ("set-of-mark" prompting), and the AI answers two questions only: what is written
// in each box, and the rhythm of each measure. Strings and columns come from the measurement, so
// the AI cannot move a note to another string or invent one.

import { fixTuplets, measureLength, reflowBySpacing } from './rhythmFix'
import { TECHNIQUES, tupletOf, tupletRatio, type Recognition, type RecognizedBeat, type RecognizedTabNote, type TechniqueName } from './schema'
import { TUPLETS } from '../music/rhythm'
import type { Box, ColumnRhythm, Detection } from '../lib/tabDetect'

export interface MarkedColumn {
  id: number // 1-based, as drawn under the TAB
  staff: number // index into the detection's staves
  x: number
  /** Rhythm the app measured under the TAB for this column, when printed there. */
  rhythm?: ColumnRhythm
  /** All its numbers are printed small: a grace note. */
  grace?: boolean
  /**
   * Under a tuplet bracket in the staff above (measured): its number as guessed from the columns
   * under it (6 over six columns, else 3); 0 when that staff has none here.
   */
  tuplet?: number
  /** Older form of `tuplet` (true = 3), still read when `tuplet` is absent. */
  triplet?: boolean
  boxes: { string: number; box: Box; uncertain?: boolean; link?: 'arc' | 'slide' | 'slideOut'; linkTo?: number }[]
  /** A strum arrow printed beside it (measured): ↓ down or ↑ up. */
  strum?: 'up' | 'down'
}

/** Two or more numbers in one column: a chord, sent with a box around the whole column as well. */
export const isChordColumn = (c: MarkedColumn) => c.boxes.length >= 2

export interface MarkedMeasure {
  no: number // 1-based within the image
  columns: number[] // column ids, left to right
  x0: number
  x1: number
  /** Rests the user marked on the preview: for each, how many of the measure's columns come before it. */
  rests?: number[]
}

export interface MarkedLayout {
  strings: number
  columns: MarkedColumn[]
  measures: MarkedMeasure[]
}

/** Measures and columns of every TAB staff, in reading order. */
export function layoutFromDetection(d: Detection): MarkedLayout | null {
  const tabs = d.staves.filter((s) => s.kind === 'tab' && s.numbers.length)
  if (!tabs.length) return null
  const columns: MarkedColumn[] = []
  const measures: MarkedMeasure[] = []
  for (const s of tabs) {
    const staffIndex = d.staves.indexOf(s)
    // Measure bounds: the bar lines, plus the ends of the staff where no bar line is drawn.
    const bounds = [...s.barLines].sort((a, b) => a - b)
    if (!bounds.length || bounds[0] > s.x0 + s.spacing * 3) bounds.unshift(s.x0)
    if (bounds[bounds.length - 1] < s.x1 - s.spacing * 3) bounds.push(s.x1)
    const bracketOf = new Map<MarkedColumn, number>()
    const ids = s.columns.flatMap((x) => {
      // Slide strokes and arc pieces are not numbers: they are not sent to be read.
      const inColumn = s.numbers.filter((n) => s.columns[n.column] === x && !n.stroke)
      if (!inColumn.length) return []
      // One box per string: a second one on the same string is a stray mark next to the number.
      type Mark = MarkedColumn['boxes'][number]
      const byString = new Map<number, Mark>()
      for (const n of inColumn) {
        const prev = byString.get(n.string)
        const dist = (b: Box) => Math.abs((b.x0 + b.x1) / 2 - x)
        if (!prev || dist(n.box) < dist(prev.box)) byString.set(n.string, { string: n.string, box: n.box, ...(n.uncertain ? { uncertain: true } : {}), ...(n.link ? { link: n.link } : {}), ...(n.linkTo !== undefined ? { linkTo: n.linkTo } : {}) })
      }
      const rhythm = s.rhythm?.[s.columns.indexOf(x)]
      const grace = inColumn.every((n) => n.small)
      // The staff printed right above this TAB (same system) and its tuplet brackets.
      const above = d.staves[staffIndex - 1]
      const sameSystem = above?.kind === 'staff' && s.lines[0] - above.lines[above.lines.length - 1] <= s.spacing * 14
      const bracket = sameSystem && above.tuplets ? above.tuplets.findIndex(([a, b]) => x >= a - s.spacing * 0.3 && x <= b + s.spacing * 0.3) : undefined
      const column: MarkedColumn = { id: columns.length + 1, staff: staffIndex, x, boxes: [...byString.values()].sort((a, b) => a.string - b.string), ...(rhythm ? { rhythm } : {}), ...(grace ? { grace } : {}) }
      if (bracket !== undefined) bracketOf.set(column, bracket)
      columns.push(column)
      return [column]
    })
    // A strum arrow belongs to the chord it is printed beside, usually just left of it.
    for (const a of s.strums ?? []) {
      const near = ids.filter((c) => Math.abs(c.x - a.x) <= s.spacing * 1.6)
      const right = near.filter((c) => c.x > a.x)
      const pick = (right.length ? right : near).sort((p, q) => Math.abs(p.x - a.x) - Math.abs(q.x - a.x))[0]
      if (pick) pick.strum = a.dir
    }
    // The bracket's number as read on the staff above; when it could not be read, six columns under
    // one bracket make a sextuplet, others a triplet.
    for (const [c, k] of bracketOf) {
      const read = k < 0 ? 0 : (d.staves[c.staff - 1]?.tupletNumbers?.[k] ?? 0)
      c.tuplet = k < 0 ? 0 : read || ([...bracketOf].filter(([o, j]) => j === k && !o.grace).length === 6 ? 6 : 3)
    }
    for (let i = 0; i + 1 < bounds.length; i++) {
      if (bounds[i + 1] - bounds[i] < s.spacing * 2) continue
      const inside = ids.filter((c) => c.x > bounds[i] && c.x < bounds[i + 1])
      const rests = (s.restMarks ?? []).filter((x) => x > bounds[i] && x < bounds[i + 1]).map((x) => inside.filter((c) => c.x < x).length)
      measures.push({ no: measures.length + 1, columns: inside.map((c) => c.id), x0: bounds[i], x1: bounds[i + 1], ...(rests.length ? { rests } : {}) })
    }
  }
  // Links point at a column of the same staff by its index there; turn that into the column id.
  for (const c of columns) {
    const staff = d.staves[c.staff]
    for (const b of c.boxes) {
      if (b.linkTo === undefined) continue
      const x = staff.columns[b.linkTo]
      b.linkTo = columns.find((o) => o.staff === c.staff && o.x === x)?.id
    }
  }
  return { strings: Math.max(...tabs.map((s) => s.lines.length)), columns, measures }
}

/** The image to send: enlarged when the print is small, with a box around each number and column numbers. */
export function markImage(src: HTMLCanvasElement, d: Detection, layout: MarkedLayout): HTMLCanvasElement {
  const tabs = d.staves.filter((s) => s.kind === 'tab')
  const spacing = Math.min(...tabs.map((s) => s.spacing))
  const f = Math.max(1, Math.min(20 / spacing, 2400 / Math.max(src.width, src.height)))
  const out = document.createElement('canvas')
  out.width = Math.round(src.width * f)
  out.height = Math.round(src.height * f)
  const ctx = out.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, out.width, out.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, out.width, out.height)
  // A faint dashed guide from each column up through the staff above it: the staff notes on the
  // guide are that column's notes, so their rhythm can be read for it.
  ctx.strokeStyle = 'rgba(229, 57, 53, 0.45)'
  ctx.lineWidth = Math.max(1, f * 0.8)
  ctx.setLineDash([4 * f, 3 * f])
  for (const c of layout.columns) {
    const tab = d.staves[c.staff]
    const above = d.staves[c.staff - 1]
    if (!above || above.kind !== 'staff' || tab.lines[0] - above.lines[above.lines.length - 1] > tab.spacing * 14) continue
    ctx.beginPath()
    ctx.moveTo(c.x * f, (tab.lines[0] - tab.spacing * 0.5) * f)
    ctx.lineTo(c.x * f, (above.lines[0] - above.spacing * 1.5) * f)
    ctx.stroke()
  }
  ctx.setLineDash([])
  ctx.strokeStyle = 'rgba(229, 57, 53, 0.9)'
  ctx.lineWidth = Math.max(1, f * 0.6)
  for (const c of layout.columns) for (const { box } of c.boxes) ctx.strokeRect((box.x0 - 1.5) * f, (box.y0 - 1.5) * f, (box.x1 - box.x0 + 3) * f, (box.y1 - box.y0 + 3) * f)
  // A chord: a dashed box around its whole column, top line to bottom line, so a number the app
  // did not box (stacked numbers touching) is still inside a box the AI reads.
  ctx.setLineDash([3 * f, 2 * f])
  for (const c of layout.columns) {
    if (!isChordColumn(c)) continue
    const s = d.staves[c.staff]
    const x0 = Math.min(...c.boxes.map((b) => b.box.x0)) - s.spacing * 0.3
    const x1 = Math.max(...c.boxes.map((b) => b.box.x1)) + s.spacing * 0.3
    const y0 = s.lines[0] - s.spacing * 0.6
    const y1 = s.lines[s.lines.length - 1] + s.spacing * 0.6
    ctx.strokeRect(x0 * f, y0 * f, (x1 - x0) * f, (y1 - y0) * f)
  }
  ctx.setLineDash([])
  ctx.fillStyle = '#e53935'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  for (const c of layout.columns) {
    const s = d.staves[c.staff]
    ctx.font = `bold ${Math.round(s.spacing * f * 0.9)}px sans-serif`
    ctx.fillText(String(c.id), c.x * f, (s.lines[s.lines.length - 1] + s.spacing * 0.8) * f)
  }
  return out
}

const DURATIONS = ['1', '2', '4', '8', '16', '32'] as const

/** Marks printed at a boxed number: bend (with its amount when written), vibrato, harmonics, tapping. */
export const NOTE_MARKS = ['bend', 'bendHalf', 'bendFull', 'bend1Half', 'bend2', 'release', 'vibrato', 'harmonic', 'artificialHarmonic', 'tap'] as const
export type NoteMark = (typeof NOTE_MARKS)[number]
const BEND_MARKS: Partial<Record<NoteMark, number>> = { bendHalf: 0.5, bendFull: 1, bend1Half: 1.5, bend2: 2 }

export const MARKED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'tempo', 'timeSignature', 'key', 'capo', 'tuning', 'columns', 'measures', 'warnings'],
  properties: {
    title: { type: ['string', 'null'] },
    tempo: { type: ['integer', 'null'] },
    timeSignature: { type: ['string', 'null'], description: 'Starting time signature, e.g. "6/8"' },
    key: { type: ['string', 'null'], description: 'Key from the key signature, e.g. "Bb"' },
    capo: { type: ['integer', 'null'] },
    tuning: { type: ['array', 'null'], items: { type: 'string' }, description: 'Only if written, lowest string first, e.g. ["D2","A2","D3","G3","B3","E4"]' },
    columns: {
      type: 'array',
      description: 'Every numbered column, in order',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'notes'],
        properties: {
          id: { type: 'integer', description: 'The red column number under the TAB' },
          notes: {
            type: 'array',
            description: 'One entry per box of the column, top to bottom, on the strings given in the list; for a chord column (dashed box around the whole column), also every number inside the dashed box that has no thin box of its own, with the string (line) it sits on',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['string', 'text', 'technique', 'marks'],
              properties: {
                string: { type: 'integer' },
                text: { type: 'string', description: 'What is written in the box: "3", "12", "x" (dead note), "(5)" (ghost), "<12>" (harmonic); "rest" when the box holds a rest sign (not a number); "" when it holds nothing' },
                technique: { type: 'string', enum: ['none', ...TECHNIQUES], description: 'Technique starting at this note: hammer (H / h or an arc to a higher number), pull (P / p or an arc to a lower number), slide (/ \\ or sl.), bend, vibrato (~), palmMute (P.M.), letRing (let ring)' },
                marks: { type: 'array', items: { type: 'string', enum: [...NOTE_MARKS] }, description: 'Other marks printed at this number: bendHalf ("½" / "1/2" at a bend arrow), bendFull ("full"), bend1Half ("1½"), bend2 ("2"), bend (b or a bend arrow, amount not written), release (r or an arrow back down), vibrato (~ or a wavy line), harmonic (<12>, "N.H.", "Harm."), artificialHarmonic ("A.H.", "P.H.", "T.H."), tap ("T" or "tap" over the number); [] when none' },
              },
            },
          },
        },
      },
    },
    measures: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['measure', 'timeSignature', 'events'],
        properties: {
          measure: { type: 'integer' },
          timeSignature: { type: ['string', 'null'], description: 'Only when it changes at this measure' },
          events: {
            type: 'array',
            description: 'Left to right: each column of the measure once, plus rests and tied continuations',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'column', 'duration', 'dotted', 'tuplet'],
              properties: {
                type: { type: 'string', enum: ['column', 'rest', 'tie'], description: 'column = the notes of a column are played; rest = a rest; tie = the previous notes are held (a tied note with no new TAB number)' },
                column: { type: ['integer', 'null'], description: 'The column number for type "column"' },
                duration: { type: 'string', enum: [...DURATIONS], description: '1 whole, 2 half, 4 quarter, 8 eighth, 16 sixteenth, 32 thirty-second' },
                dotted: { type: 'boolean' },
                tuplet: { type: 'integer', description: 'The number on the tuplet bracket over this note: 3 (triplet), 6 (sextuplet), 5; 0 when there is none' },
              },
            },
          },
        },
      },
    },
    warnings: { type: 'array', items: { type: 'string' } },
  },
}

export interface MarkedAnswer {
  title: string | null
  tempo: number | null
  timeSignature: string | null
  key: string | null
  capo: number | null
  tuning: string[] | null
  columns: { id: number; notes: { string: number; text: string; technique: 'none' | TechniqueName; marks?: NoteMark[] }[] }[]
  measures: { measure: number; timeSignature: string | null; events: { type: 'column' | 'rest' | 'tie'; column: number | null; duration: RecognizedBeat['duration']; dotted: boolean; tuplet?: number; triplet?: boolean }[] }[]
  warnings: string[]
}

/**
 * The answer form: every column and every box the app found, with the text left empty, for the AI
 * to fill in rather than write its own list (so no box is left out or moved).
 */
export function answerForm(layout: MarkedLayout): string {
  return layout.columns.map((c) => JSON.stringify({ id: c.id, notes: c.boxes.map((b) => ({ string: b.string, text: '' })) })).join(',\n')
}

/** `chart`: a reference chart of standard symbols is printed under the music on the image. */
export function buildMarkedPrompt(layout: MarkedLayout, opts: { language: 'zh-TW' | 'en'; context?: string; chart?: boolean }) {
  const lang = opts.language === 'zh-TW' ? 'Traditional Chinese (繁體中文)' : 'English'
  const columns = layout.columns
    .map((c) => `c${c.id}: strings ${c.boxes.map((b) => b.string).join(', ')}${isChordColumn(c) ? ' (chord: dashed column box)' : ''}${c.strum ? ` (strum arrow ${c.strum === 'down' ? '↓ down' : '↑ up'} beside it)` : ''}${c.grace ? ' (small numbers: a grace note)' : ''}${colTuplet(c) ? ' (under a tuplet bracket)' : ''}${restLike(c, layout.strings) ? ' (no stem under it: a rest sign, or a whole note)' : ''}`)
    .join('\n')
  // Where the user marked a rest: before the column that follows it, or at the end.
  const restsOf = (m: MarkedMeasure) =>
    (m.rests ?? []).map((k) => (k < m.columns.length ? `a rest before c${m.columns[k]}` : m.columns.length ? `a rest after c${m.columns[m.columns.length - 1]}` : 'a rest')).join(', ')
  const measures = layout.measures
    .map((m) => `m${m.no}: ${m.columns.length ? m.columns.map((c) => `c${c}`).join(' ') : '(no columns)'}${m.rests?.length ? ` (the user marked ${restsOf(m)})` : ''}`)
    .join('\n')
  return [
    'This image is guitar tablature (TAB), possibly with a standard staff above each TAB. String 1 is the top TAB line.',
    'I have already located every fret number: each has a thin red box, and each column of numbers has a red column number printed under the TAB. Trust these marks: do not look for other numbers and do not move numbers to other strings or columns.',
    '',
    '1. Columns: for every column below, read what is written in each of its boxes, on the strings given, top to bottom. Copy it exactly ("3", "12"); "x" for a dead note, "(5)" for a ghost note, "<12>" or "12" with "N.H."/"Harm." for a harmonic, "" if the box holds no fret number. Technique starting at that note: bend (b, or a curved arrow up with "full", "1/2"), release (r), vibrato (~ or a wavy line), palmMute (P.M. with a dashed line over it), letRing (let ring with a dashed line), harmonic; list in "marks" the bend amount ("½", "full"), vibrato, harmonic ("N.H." / "A.H.") and tapping ("T") printed at that number; for an arc with H or P, or a slide (sl., / or \\), just say hammer, pull or slide — the app measures these itself; otherwise "none".',
    layout.columns.some(isChordColumn)
      ? '   Chords: a column with two or more numbers (played together) also has a dashed red box around the whole column, from the top line to the bottom line. Read every number inside it, top to bottom, one per line it sits on. If a number inside the dashed box has no thin box of its own (stacked numbers that touch), add it too, with its string (1 = top line) — never a number outside the dashed box, and never two on one string.'
      : '',
    layout.columns.some((c) => c.strum) ? '   Arrows (↑ ↓) drawn through or beside a chord are strum directions: they are not numbers, stems or rhythm.' : '',
    '   Rest signs are not fret numbers, even inside the TAB lines: an eighth rest looks like a 7 with a dot at its top (𝄾), a sixteenth rest has two such dots, a quarter rest is a zigzag (𝄽), a half rest is a small block sitting on a line and a whole rest a block hanging from a line. For a box holding a rest sign, answer "rest".',
    '2. Measures: for every measure below, give its rhythm left to right as events: one "column" event for each of its columns, in order, each exactly once (a column read as "rest" too, with the value of that rest); a "rest" event where the rhythm shows a rest; a "tie" event where a note is held on from the previous one with no new TAB number (a curved tie in the staff), meaning the previous notes are held.',
    '   Where to read the rhythm: if a staff is printed above the TAB, a faint red dashed line runs from each column up through it — the staff note or chord on that line belongs to that column; take the value from its head, stem, flags, beams and dots. Staff notes with no line through them are rests or tied notes (tie events). If the rhythm is printed under the TAB instead (stems hanging below the numbers), read it there: a stem alone = quarter, a shorter or hollow-headed stem = half, no stem = whole, one beam or flag = eighth, two = sixteenth, three = thirty-second, a dot beside the stem adds half, and rest symbols between stems are rests.',
    '   Values: tuplet = the number printed on the bracket (3 triplet, 6 sextuplet, 5) for exactly the notes under it, 0 otherwise; six sixteenths under a "6" are one sextuplet (6), not two triplets. In 6/8, 9/8 and 12/8 the eighths are beamed in threes (one beat = three eighths). The events of each measure must add up to the time signature (6/8 = six eighths, 3/4 = three quarters); a short first measure is a pickup.',
    '3. Copy the title, tempo, time signature, key, capo (e.g. "Capo fret 3" → 3) and tuning when written.',
    opts.chart ? 'Under the music, below a thick black line, is a REFERENCE CHART of standard symbols. It is not part of the sheet: read nothing from it as music. Compare the rests, note values, time signatures, tuplets and TAB marks on the sheet with it; under each symbol it says what to answer for it.' : '',
    layout.columns.some((c) => c.rhythm) ? 'The app has already measured the rhythm printed under the TAB; still list every column in order, and add the rests and tied notes you see.' : '',
    layout.measures.some((m) => m.rests?.length) ? 'Where the user marked a rest, a rest is printed: give a "rest" event exactly there, with the value printed.' : '',
    opts.context ?? '',
    '',
    'Columns (number: strings of its boxes):',
    columns,
    '',
    'Measures (number: its columns):',
    measures,
    '',
    'ANSWER FORM for "columns": every column and box above, in order. Fill it in: answer "columns" with exactly these entries — the same ids, the same strings, in the same order, none left out, none moved, none merged — putting what is written in each box into its "text" and adding "technique" and "marks" to each. Keep "" only where the box really holds no fret number.' + (layout.columns.some(isChordColumn) ? ' In a chord column you may add, after its entries, a number inside the dashed box that has no box of its own.' : ''),
    '[',
    answerForm(layout),
    ']',
    '',
    `Write warnings in ${lang}.`,
  ]
    .filter((l, i, all) => l !== '' || all[i - 1] !== '')
    .join('\n')
}

/**
 * Hammer-ons, pull-offs, ties and slides from what the app measured between two numbers on the same
 * string: an arc to a higher fret is a hammer-on, to a lower fret a pull-off, to the same fret a tie;
 * a slanted stroke is a slide. These replace the AI's guesses; an H or P the AI saw with no arc
 * measured is kept but turned the right way by the two frets.
 */
export function linkNotes(played: { column: number; notes: RecognizedTabNote[]; grace?: boolean }[], layout: MarkedLayout) {
  // Marked last, once every note and value is settled, and only from what was measured on the page:
  // the AI's own H / P guesses are not used. An arc to a higher fret is a hammer-on, to a lower fret
  // a pull-off, to the same fret a tie; a slanted stroke is a slide ("sl." printed with an arc as
  // well counts as a slide when the AI read it); a stroke with nothing after it is a slide out.
  const LEGATO: TechniqueName[] = ['hammer', 'pull', 'slide', 'slideOut']
  for (const p of played) {
    const col = layout.columns[p.column - 1]
    for (const n of p.notes) {
      const aiSlide = n.techniques.includes('slide')
      n.techniques = n.techniques.filter((t) => !LEGATO.includes(t))
      if (n.dead || n.fret === null) continue
      const box = col?.boxes.find((b) => b.string === n.string)
      if (!box?.link) continue
      if (box.link === 'slideOut') {
        if (!p.grace) n.techniques.push('slideOut')
        continue
      }
      // The note the measured arc or stroke goes to.
      const next = played.find((q) => q.column === box.linkTo)?.notes.find((m) => m.string === n.string)
      if (!next || next.fret === null || next.dead) continue
      if (box.link === 'slide' || aiSlide) n.techniques.push('slide')
      // A grace note runs into its main note anyway: no H / P on the small note.
      else if (p.grace) continue
      else if (next.fret > n.fret) n.techniques.push('hammer')
      else if (next.fret < n.fret) n.techniques.push('pull')
      else next.tie = true
    }
  }
}

/** "3", "12", "x", "(5)", "<12>" plus the marks printed at it → a TAB note; null when the box held no fret number. */
export function readNote(string: number, text: string, technique: string, marks: readonly string[] = []): RecognizedTabNote | null {
  const t = text.normalize('NFKC').trim()
  const techniques: TechniqueName[] = (TECHNIQUES as readonly string[]).includes(technique) ? [technique as TechniqueName] : []
  if (/^[xX×]$/.test(t)) return { string, fret: null, dead: true, tie: false, techniques: [] }
  const m = /^([(<]?)(\d{1,2})([)>]?)$/.exec(t)
  if (!m) return null
  if (m[1] === '(') techniques.push('ghost')
  if (m[1] === '<') techniques.push('harmonic')
  const note: RecognizedTabNote = { string, fret: Number(m[2]), dead: false, tie: false, techniques }
  // Bend, vibrato, harmonic and tapping marks printed at the number (H / P / slides come from the measured arcs).
  const add = (x: TechniqueName) => techniques.includes(x) || techniques.push(x)
  for (const mark of marks as NoteMark[]) {
    if (mark === 'bend' || BEND_MARKS[mark]) add('bend')
    if (BEND_MARKS[mark]) note.bend = BEND_MARKS[mark]
    if (mark === 'release') add('release')
    if (mark === 'vibrato') add('vibrato')
    if (mark === 'harmonic' || mark === 'artificialHarmonic') add('harmonic')
    if (mark === 'artificialHarmonic') note.harmonic = 'artificial'
    if (mark === 'tap') note.tap = true
  }
  return note
}

const parseTs = (text: string | null | undefined): [number, number] | null => {
  const m = /^\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*$/.exec(text ?? '')
  return m && [2, 4, 8, 16].includes(Number(m[2])) ? [Number(m[1]), Number(m[2])] : null
}

const played = (b: RecognizedBeat) => (b.grace ? 0 : (32 / Number(b.duration)) * (b.dotted ? 1.5 : 1) * tupletRatio(tupletOf(b)))

/**
 * A column with no stem under it that has a mark between the outer lines: a rest sign or a whole
 * note. (Marks only on the top or bottom line are pieces of stems and flags touching it.)
 */
const restLike = (c: MarkedColumn, strings: number) => !!c.rhythm?.noStem && c.boxes.some((b) => b.string > 1 && b.string < strings)

/** A column's measured tuplet: 0 outside a bracket, undefined when nothing was measured. */
const colTuplet = (c?: MarkedColumn) => c?.tuplet ?? (c?.triplet === undefined ? undefined : c.triplet ? 3 : 0)

/** The tuplet number the AI read for an event, when it is one the editor has. */
const aiTuplet = (e?: Pick<RecognizedBeat, 'tuplet' | 'triplet'>) => {
  const n = e ? tupletOf(e) : 0
  return (TUPLETS as number[]).includes(n) ? n : 0
}

/** A measured bracket decides whether a note is a tuplet; its number is the AI's reading when it gave one. */
const decideTuplet = (measured: number | undefined, e?: Pick<RecognizedBeat, 'tuplet' | 'triplet'>) => (measured === undefined ? aiTuplet(e) : measured ? aiTuplet(e) || measured : 0)

/** Plain and dotted note values with their length in 32nds. */
const VALUES = (['1', '2', '4', '8', '16', '32'] as const).flatMap((d) => [
  { duration: d, dotted: false, len: 32 / Number(d) },
  { duration: d, dotted: true, len: (32 / Number(d)) * 1.5 },
])

const blankBeat = (duration: RecognizedBeat['duration'] = '8'): RecognizedBeat => ({ duration, dotted: false, tuplet: 0, chord: null, lyric: null, tab: [], pitch: null, degree: null, tie: false, x: null })

/**
 * Builds the transcription from the AI's answer and the measured layout. Measures whose rhythm
 * does not add up are re-timed from the column spacing (engraved spacing grows about √2 per
 * doubling of the note value, so the value is taken as proportional to the square of the space).
 */
export function markedToRecognition(a: MarkedAnswer, layout: MarkedLayout): Recognition {
  const warnings = [...(a.warnings ?? [])]
  const notesOf = new Map((a.columns ?? []).map((c) => [c.id, c.notes]))
  let ts = parseTs(a.timeSignature) ?? [4, 4]
  const reflowed: number[] = []
  const wrong: number[] = []
  let added = 0 // numbers the AI added in chord columns
  // Where the result differs from the detection preview, for the list shown with the result.
  const unreadAt = new Set<number>() // measures with boxes the AI did not read (kept as "x")
  let unreadCount = 0
  const emptyAt = new Set<number>() // measures with boxes the AI said hold no number (left out)
  let emptyCount = 0
  const insertedAt = new Set<number>() // measures where the AI put in rests or held notes
  const shiftedAt = new Set<number>() // measures where the AI's number was one string off a box
  let shiftedCount = 0
  let aiRhythm = 0 // played columns whose value the AI gave (no stem measured)
  // Every played column in order, to join notes by the arcs and slides the app measured.
  const sequence: { column: number; notes: RecognizedTabNote[]; grace?: boolean }[] = []
  const edges: { index: number; no: number; have: number; total: number; out: { beats: RecognizedBeat[] }; retime: (bs: RecognizedBeat[]) => RecognizedBeat[] | null; fill: (bs: RecognizedBeat[]) => RecognizedBeat[] | null }[] = []
  const measures = layout.measures.map((m, mi) => {
    const answer = a.measures?.find((x) => x.measure === m.no)
    const change = parseTs(answer?.timeSignature)
    if (change) ts = change
    // The AI's events, keeping each of this measure's columns once and in order.
    const seen = new Set<number>()
    type Ev = { beat: RecognizedBeat; x: number | null; known: boolean; measured?: boolean; marked?: boolean }
    const events: Ev[] = []
    let last: RecognizedTabNote[] = []
    const columnEvent = (id: number, e?: MarkedAnswer['measures'][number]['events'][number]): Ev | null => {
      const col = layout.columns[id - 1]
      const read = notesOf.get(id) ?? []
      // Every box the app found stays: the AI only says what is in it. A box the AI said holds no
      // number ("" or a rest sign) is left out; one it gave no answer for, or an answer that is not
      // a number, stays as an "x" to be checked against the original (listed in the warnings).
      const rest = read.some((n) => /^rest$/i.test(n.text.trim()))
      const empty: number[] = []
      const unread: number[] = []
      const usedNear = new Set<(typeof read)[number]>()
      const tab = col.boxes.flatMap(({ string }) => {
        const r = read.find((n) => n.string === string)
        const note = r ? readNote(string, r.text, r.technique, r.marks) : null
        if (note) return [note]
        if (r && (!r.text.trim() || /^rest$/i.test(r.text.trim()))) empty.push(string)
        else unread.push(string)
        return []
      })
      // The AI's number one string away from a box it left unread, on a string the app did not box
      // in this column: the same number, put down on the next line. The box's string is kept.
      for (const string of [...unread]) {
        const near = read.find((n) => (n.string === string - 1 || n.string === string + 1) && !col.boxes.some((b) => b.string === n.string) && !usedNear.has(n))
        const note = near ? readNote(string, near.text, near.technique, near.marks) : null
        if (!note) continue
        usedNear.add(near!)
        tab.push(note)
        unread.splice(unread.indexOf(string), 1)
        shiftedAt.add(m.no)
        shiftedCount++
      }
      tab.sort((a, b) => a.string - b.string)
      // All of a column's boxes said to be a rest, or nothing to read: as the AI said.
      const keepUnread = unread.length > 0 && !(rest && !tab.length)
      if (keepUnread) {
        tab.push(...unread.map((string): RecognizedTabNote => ({ string, fret: null, dead: true, tie: false, techniques: [] })))
        tab.sort((a, b) => a.string - b.string)
        unreadAt.add(m.no)
        unreadCount += unread.length
      }
      if (empty.length && (tab.length || !rest)) {
        emptyAt.add(m.no)
        emptyCount += empty.length
      }
      // A chord: numbers the AI read inside the dashed column box on strings the app did not box.
      if (isChordColumn(col)) {
        const extra = read.flatMap((r) => {
          if (usedNear.has(r) || !Number.isInteger(r.string) || r.string < 1 || r.string > layout.strings || col.boxes.some((b) => b.string === r.string) || tab.some((n) => n.string === r.string)) return []
          const note = readNote(r.string, r.text, r.technique, r.marks)
          return note ? [note] : []
        })
        if (extra.length) {
          tab.push(...extra)
          tab.sort((a, b) => a.string - b.string)
          added += extra.length
        }
      }
      // A rest sign boxed as a number: a rest of the value the AI gave it.
      if (!tab.length && rest) return { beat: { ...blankBeat(e?.duration ?? '4'), dotted: !!e?.dotted }, x: col.x, known: !!e }
      if (!tab.length) return null
      last = tab
      sequence.push({ column: id, notes: tab, ...(col.grace ? { grace: true } : {}) })
      // Small numbers are grace notes: they take no time.
      if (col.grace) return { beat: { ...blankBeat(e?.duration === '16' || e?.duration === '32' ? e.duration : '8'), grace: true, tab }, x: col.x, known: true, measured: true }
      // Rhythm measured under the TAB wins over what the AI read (no stem measured: not a value).
      const r = col.rhythm
      if (r && !r.noStem) return { beat: { ...blankBeat(String(r.duration) as RecognizedBeat['duration']), dotted: r.dotted, tuplet: decideTuplet(r.tuplet ?? (r.triplet ? 3 : 0), e), tab }, x: col.x, known: true, measured: true }
      // A tuplet bracket measured in the staff above decides whether the note is a tuplet.
      if (e) aiRhythm++
      return { beat: { ...blankBeat(e?.duration ?? '8'), dotted: !!e?.dotted, tuplet: decideTuplet(colTuplet(col), e), tab }, x: col.x, known: !!e }
    }
    for (const e of answer?.events ?? []) {
      if (e.type === 'column') {
        if (e.column == null || !m.columns.includes(e.column) || seen.has(e.column)) continue
        // A column the AI skipped goes back in its place, before this one.
        for (const missing of m.columns.filter((c) => c < e.column! && !seen.has(c))) {
          seen.add(missing)
          const ev = columnEvent(missing)
          if (ev) events.push(ev)
        }
        seen.add(e.column)
        const ev = columnEvent(e.column, e)
        if (ev) events.push(ev)
      } else if (e.type === 'tie' && last.length) {
        insertedAt.add(m.no)
        events.push({ beat: { ...blankBeat(e.duration), dotted: e.dotted, tuplet: aiTuplet(e), tab: last.map((n) => ({ ...n, tie: true, techniques: [] })) }, x: null, known: true })
      } else if (e.type === 'rest') {
        insertedAt.add(m.no)
        events.push({ beat: { ...blankBeat(e.duration), dotted: e.dotted, tuplet: aiTuplet(e) }, x: null, known: true })
      }
    }
    for (const missing of m.columns.filter((c) => !seen.has(c))) {
      const ev = columnEvent(missing)
      if (ev) events.push(ev)
    }
    // A rest the user marked is there even when the AI gave none: an eighth for now (the measure check settles it).
    for (const k of [...(m.rests ?? [])].sort((a, b) => b - a)) {
      const played = events.map((e, i) => (e.x != null && !e.beat.grace && e.beat.tab.length ? i : -1)).filter((i) => i >= 0)
      const at = k < played.length ? played[k] : events.length
      const from = k > 0 && k - 1 < played.length ? played[k - 1] + 1 : 0
      if (events.slice(from, at).some((e) => !e.beat.tab.length && !e.beat.grace)) continue
      const x = k < played.length ? (events[played[k]].x! + (k > 0 ? events[played[k - 1]].x! : m.x0)) / 2 : m.x1
      events.splice(at, 0, { beat: blankBeat('8'), x, known: false, marked: true })
    }
    // Rests and held notes between two columns under the same bracket (or both outside one) follow them.
    events.forEach((ev, i) => {
      if (ev.x != null || ev.beat.grace) return
      const prev = [...events.slice(0, i)].reverse().find((o) => o.x != null && !o.beat.grace)
      const next = events.slice(i + 1).find((o) => o.x != null && !o.beat.grace)
      const t = (o?: Ev) => (o ? colTuplet(layout.columns.find((c) => c.x === o.x)) : undefined)
      if (t(prev) !== undefined && t(next) !== undefined && !t(prev) === !t(next)) ev.beat = { ...ev.beat, tuplet: t(prev) ? tupletOf(prev!.beat) : 0 }
    })
    let beats = fixTuplets(events.map((e) => e.beat)).beats
    const total = measureLength(ts)
    // Measured rhythm one value short (a half drawn like a quarter, a missing dot): lengthen the note
    // that has the most room for its value.
    const short = total - beats.reduce((t, b) => t + played(b), 0)
    if (short > 1e-6 && mi > 0 && events.length && events.every((e) => e.measured || !e.x)) {
      const room = events.map((e, i) => {
        const nextX = events.slice(i + 1).find((o) => o.x != null)?.x ?? m.x1
        return e.x != null && e.measured ? (nextX - e.x) / played(beats[i]) : -1
      })
      const fits = beats
        .map((b, i) => ({ i, b }))
        .filter(({ b, i }) => room[i] > 0 && !tupletOf(b) && ((Number(b.duration) >= 2 && Math.abs(played(b) - short) < 1e-6) || (!b.dotted && Math.abs(played(b) / 2 - short) < 1e-6)))
        .sort((a, b) => room[b.i] - room[a.i])[0]
      if (fits) {
        const b = fits.b
        const longer = Math.abs(played(b) - short) < 1e-6 ? { duration: String(Number(b.duration) / 2) as RecognizedBeat['duration'] } : { dotted: true }
        beats = beats.map((x, i) => (i === fits.i ? { ...x, ...longer } : x))
      }
    }
    // With the measured values kept, the one value that was not measured (a rest, a column with no
    // stem, a value the AI guessed) is what the measure still needs, when a note value can be that long.
    const fillFree = (bs: RecognizedBeat[]): RecognizedBeat[] | null => {
      const free = events.map((e, i) => (!e.measured && !bs[i]?.grace ? i : -1)).filter((i) => i >= 0)
      if (free.length !== 1 || bs.length !== events.length) return null
      const need = total - bs.reduce((t, b, i) => (i === free[0] ? t : t + played(b)), 0)
      const value = VALUES.find((v) => Math.abs(v.len - need) < 1e-6)
      if (!value) return null
      events[free[0]].known = true // settled by the measure, not a guess any more
      return bs.map((b, i) => (i === free[0] ? { ...b, duration: value.duration, dotted: value.dotted, tuplet: 0 } : b))
    }
    {
      // A short first or last measure with every value known may be a pickup: left as it is here (see below).
      const sum = beats.reduce((t, b) => t + played(b), 0)
      const atEdge = (mi === 0 || mi === layout.measures.length - 1) && sum < total && events.every((e) => e.known)
      const filled = Math.abs(sum - total) > 1e-6 && !atEdge ? fillFree(beats) : null
      if (filled) beats = filled
    }
    const have = beats.reduce((t, b) => t + played(b), 0)
    // A rest the user marked whose value makes the measure add up is settled.
    if (Math.abs(have - total) < 1e-6) for (const e of events) if (e.marked) e.known = true
    // Re-times the measure from the column spacing.
    const retime = (bs: RecognizedBeat[]): RecognizedBeat[] | null => {
      // Positions for rests and ties: halfway between their neighbours.
      const xs = events.map((e) => e.x)
      for (let i = 0; i < xs.length; i++) {
        if (xs[i] != null) continue
        const before = [...xs.slice(0, i)].reverse().find((x) => x != null) ?? m.x0
        const after = xs.slice(i + 1).find((x) => x != null) ?? m.x1
        xs[i] = (before! + after!) / 2
      }
      // Square the gaps: note values grow about with the square of the space they take.
      const pseudo: number[] = [0]
      for (let i = 1; i < xs.length; i++) pseudo.push(pseudo[i - 1] + (xs[i]! - xs[i - 1]!) ** 2)
      const end = pseudo[pseudo.length - 1] + (m.x1 - xs[xs.length - 1]!) ** 2
      // Grace notes keep their small value and take no time; the others share the measure.
      const timed = bs.map((b, i) => ({ ...b, x: pseudo[i] })).filter((b) => !b.grace)
      const retimed = reflowBySpacing({ timeSignature: null, beats: timed, start: null, end }, total)
      return retimed && bs.map((b) => (b.grace ? b : retimed.shift()!))
    }
    const out = { timeSignature: change ? `${change[0]}/${change[1]}` : null, beats, start: null, end: null }
    // A short first or last measure may be a pickup; that is decided once both are known.
    const edge = (mi === 0 || mi === layout.measures.length - 1) && have < total && events.every((e) => e.known)
    if (edge) edges.push({ index: mi, no: m.no, have, total, out, retime, fill: fillFree })
    else if (beats.length && (Math.abs(have - total) > 1e-6 || events.some((e) => !e.known))) {
      const fixed = retime(beats)
      if (fixed) {
        out.beats = fixed
        reflowed.push(m.no)
      } else wrong.push(m.no)
    }
    return out
  })
  // A real pickup: the short first measure and the short last one make one full measure together
  // (or the first is short and the last is full). Anything else short was misread: re-time it.
  const first = edges.find((x) => x.index === 0)
  const last = edges.find((x) => x.index === layout.measures.length - 1 && x.index !== 0)
  const lastFull = !last && layout.measures.length > 1
  const pickup = first && ((last && Math.abs(first.have + last.have - first.total) < 1e-6) || (lastFull && first.have <= first.total / 2))
  for (const x of edges) {
    if (pickup && (x === first || x === last)) continue
    // Not a pickup: the one unmeasured value fills it when it can, else it is re-timed.
    const filled = x.fill(x.out.beats)
    if (filled) {
      x.out.beats = filled
      continue
    }
    const fixed = x.retime(x.out.beats)
    if (fixed) {
      x.out.beats = fixed
      reflowed.push(x.no)
    } else wrong.push(x.no)
  }
  for (const m of measures) m.beats = m.beats.map((b) => ({ ...b, x: null }))
  reflowed.sort((a, b) => a - b)
  linkNotes(sequence, layout)
  const unsure = layout.columns.flatMap((c) => c.boxes.filter((b) => b.uncertain && notesOf.get(c.id)?.some((n) => n.string === b.string && n.text.trim())))
  if (unsure.length) warnings.push(`uncertainString:${unsure.length}`)
  if (added) warnings.push(`chordAdded:${added}`)
  const list = (set: Set<number>) => [...set].sort((a, b) => a - b).join(', ')
  if (unreadCount) warnings.push(`unreadBoxes:${unreadCount}:${list(unreadAt)}`)
  if (emptyCount) warnings.push(`emptyBoxes:${emptyCount}:${list(emptyAt)}`)
  if (shiftedCount) warnings.push(`shiftedBoxes:${shiftedCount}:${list(shiftedAt)}`)
  if (insertedAt.size) warnings.push(`aiInserted:${list(insertedAt)}`)
  if (aiRhythm) warnings.push(`aiRhythm:${aiRhythm}`)
  if (reflowed.length) warnings.push(`reflowed:${reflowed.join(', ')}`)
  if (wrong.length) warnings.push(`lengthWrong:${wrong.join(', ')}`)
  return {
    notation: 'tab',
    title: a.title,
    strings: layout.strings,
    tuning: a.tuning?.length === layout.strings ? a.tuning : null,
    key: a.key,
    timeSignature: a.timeSignature,
    tempo: a.tempo,
    capo: a.capo,
    measures,
    chart: { originalKey: null, writtenKey: null, maleKey: null, femaleKey: null, patterns: [], sections: [] },
    warnings,
    measuresChecked: true,
  }
}

// ---------- one request per line of music ----------

export interface SystemGroup {
  y0: number // vertical band in the image (source pixels)
  y1: number
  columns: number[]
  measures: number[]
}

/**
 * The lines of music on the page, each a TAB with the staff printed above it: a band from above the
 * staff (tuplet brackets, grace notes) to below the TAB (rhythm stems), with its columns and measures.
 * Each is sent on its own, enlarged, so stems, flags and tuplet numbers are big enough to read.
 */
export function systemGroups(d: Detection, layout: MarkedLayout): SystemGroup[] {
  const groups: SystemGroup[] = []
  const staffIndexes = [...new Set(layout.columns.map((c) => c.staff))].sort((a, b) => a - b)
  for (const i of staffIndexes) {
    const tab = d.staves[i]
    const above = d.staves[i - 1]
    const withStaff = above?.kind === 'staff' && tab.lines[0] - above.lines[above.lines.length - 1] <= tab.spacing * 14
    const y0 = withStaff ? above.lines[0] - above.spacing * 6 : tab.lines[0] - tab.spacing * 3
    const y1 = tab.lines[tab.lines.length - 1] + tab.spacing * 5
    const columns = layout.columns.filter((c) => c.staff === i).map((c) => c.id)
    const measures = layout.measures.filter((m) => m.columns.some((c) => columns.includes(c))).map((m) => m.no)
    groups.push({ y0: Math.max(0, y0), y1: Math.min(d.height, y1), columns, measures })
  }
  // Measures with no numbers at all (whole rests) go with the line they are drawn on.
  for (const m of layout.measures) {
    if (groups.some((g) => g.measures.includes(m.no))) continue
    const before = groups.filter((g) => g.measures.some((n) => n < m.no)).pop() ?? groups[0]
    before?.measures.push(m.no)
  }
  return groups
}

/** The part of the layout one request is about. */
export function subLayout(layout: MarkedLayout, g: SystemGroup): MarkedLayout {
  return { strings: layout.strings, columns: layout.columns.filter((c) => g.columns.includes(c.id)), measures: layout.measures.filter((m) => g.measures.includes(m.no)) }
}

/** Joins the answers for each line of music into one: header facts from the first that gives them. */
export function mergeMarkedAnswers(parts: MarkedAnswer[]): MarkedAnswer {
  const first = <K extends keyof MarkedAnswer>(k: K) => parts.map((p) => p[k]).find((v) => v !== null && v !== undefined && (!Array.isArray(v) || v.length)) ?? null
  return {
    title: first('title') as string | null,
    tempo: first('tempo') as number | null,
    timeSignature: first('timeSignature') as string | null,
    key: first('key') as string | null,
    capo: first('capo') as number | null,
    tuning: first('tuning') as string[] | null,
    columns: parts.flatMap((p) => p.columns ?? []),
    measures: parts.flatMap((p) => p.measures ?? []),
    warnings: parts.flatMap((p) => p.warnings ?? []),
  }
}
