// Correcting the rhythm of one measure of a transcription with the AI: the measure as it was read
// is the starting point, the user's note and highlights say what is wrong, and only values,
// rests and tuplets may change (notes, frets and pitches stay).

import { noteName } from '../music/instruments'
import { CYCLE_TUPLETS, DURATIONS, uid, type Beat, type Content, type Duration, type Tuplet } from '../music/rhythm'

type AnyBeat = Beat<{ tie?: boolean; dead?: boolean; string?: number; fret?: number; midi?: number }>

/** One beat as the AI is shown it: "3: fret 2 on string 3 — 1/8". */
export function describeBeat(b: AnyBeat, index: number, kind: 'tab' | 'staff'): string {
  const what = !b.notes.length
    ? 'rest'
    : b.notes
        .map((n) => (kind === 'tab' ? (n.dead ? `x on string ${n.string}` : `fret ${n.fret} on string ${n.string}`) : n.midi !== undefined ? noteName(n.midi, true) : '?'))
        .join(' + ')
  const value = `1/${b.duration}${b.dotted ? ' dotted' : ''}${b.tuplet ? ` (tuplet ${b.tuplet})` : ''}${b.grace ? ' (grace note)' : ''}`
  return `${index + 1}: ${what} — ${value}`
}

/** `measureNo`: when the measure's place on the image is not known, which measure of it (1-based) to look at. */
export function buildMeasureFixPrompt(o: { kind: 'tab' | 'staff'; beats: AnyBeat[]; timeSignature: [number, number]; note: string; highlighted: boolean; language: 'zh-TW' | 'en'; measureNo?: number }) {
  const lang = o.language === 'zh-TW' ? 'Traditional Chinese (繁體中文)' : 'English'
  const where = o.measureNo ? `The measure to correct is measure ${o.measureNo} on this image, counting from the first one.` : 'The measure to correct is inside the red box.'
  return [
    `This image is ${o.measureNo ? 'a page' : 'cut from a sheet'} of ${o.kind === 'tab' ? 'guitar TAB (maybe with a staff above it)' : 'standard notation'}. ${where}${o.highlighted ? ' The user marked the places to look at with a yellow highlighter.' : ''}`,
    `This is how the measure was transcribed, beat by beat, left to right (time signature ${o.timeSignature[0]}/${o.timeSignature[1]}: the values must add up to it):`,
    ...o.beats.map((b, i) => describeBeat(b, i, o.kind)),
    o.note.trim() ? `The user says what is wrong: "${o.note.trim()}". Follow it.` : 'The user says the rhythm of this measure is wrong.',
    `Correct only the rhythm, from what is printed ${o.measureNo ? 'in that measure' : 'in the red box'}. Give the measure as events left to right:`,
    '- "beat" events: the numbered beats above, by their number, each once and in the same order. Every beat that has notes must be kept; set its value (duration, dotted, tuplet) as printed. A beat listed as a rest may be kept or left out.',
    '- "rest" events with number -1: rests printed in the measure that are missing above (an eighth rest looks like a 7 with a dot at its top, a quarter rest is a zigzag, half and whole rests are small blocks).',
    'Never change frets, strings or pitches, and never add notes. Values: duration "1" whole … "32"; dotted true when a dot follows; tuplet 3, 5, 6 or 7 under a tuplet bracket, else 0.',
    `If something is still unclear, say so in "warning" (in ${lang}); else "".`,
  ].join('\n')
}

export const MEASURE_FIX_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['events', 'warning'],
  properties: {
    events: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'beat', 'duration', 'dotted', 'tuplet'],
        properties: {
          type: { type: 'string', enum: ['beat', 'rest'] },
          beat: { type: 'integer', description: 'Number of the beat in the list; -1 for a rest that is not in it' },
          duration: { type: 'string', enum: ['1', '2', '4', '8', '16', '32'] },
          dotted: { type: 'boolean' },
          tuplet: { type: 'integer', description: '3, 5, 6 or 7 under a tuplet bracket; 0 otherwise' },
        },
      },
    },
    warning: { type: 'string' },
  },
}

export interface MeasureFixAnswer {
  events: { type: 'beat' | 'rest'; beat: number; duration: string; dotted: boolean; tuplet: number }[]
  warning: string
}

/**
 * Rebuilds measure `m` from the AI's answer. Beats with notes all stay, in their order (one the AI
 * left out keeps its old value, in its place); listed rests stay only when the AI kept them; new
 * rests go where the AI put them. Values the editor cannot hold are left as they were.
 */
export function applyMeasureFix<C extends Content>(c: C, m: number, a: MeasureFixAnswer): C {
  const old = c.measures[m].beats as AnyBeat[]
  const valueOf = (e: MeasureFixAnswer['events'][number]) => {
    const duration = Number(e.duration) as Duration
    if (!DURATIONS.includes(duration)) return null
    const tuplet = (CYCLE_TUPLETS as number[]).includes(e.tuplet) ? (e.tuplet as Tuplet) : undefined
    return { duration, dotted: !!e.dotted, tuplet }
  }
  const withValue = (b: AnyBeat, v: ReturnType<typeof valueOf>): AnyBeat => {
    if (!v) return b
    const { tuplet: _t, dotted: _d, ...rest } = b
    void _t
    void _d
    return { ...rest, duration: v.duration, ...(v.dotted ? { dotted: true } : {}), ...(v.tuplet ? { tuplet: v.tuplet } : {}) }
  }
  const out: AnyBeat[] = []
  const used = new Set<number>()
  // Beats with notes the AI skipped go back right before the next one it kept, so the order holds.
  const restore = (upTo: number) => {
    for (let i = 0; i < upTo; i++) {
      if (used.has(i) || !old[i].notes.length) continue
      used.add(i)
      out.push(old[i])
    }
  }
  for (const e of a.events ?? []) {
    if (e.type === 'beat') {
      const i = e.beat - 1
      if (i < 0 || i >= old.length || used.has(i)) continue
      restore(i)
      used.add(i)
      out.push(withValue(old[i], valueOf(e)))
    } else {
      const v = valueOf(e)
      if (v) out.push(withValue({ id: uid(), duration: v.duration, notes: [] }, v))
    }
  }
  restore(old.length)
  if (!out.length) return c
  return { ...c, measures: c.measures.map((mm, i) => (i === m ? { ...mm, beats: out } : mm)) }
}
