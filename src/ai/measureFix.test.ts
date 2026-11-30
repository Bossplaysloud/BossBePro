import { describe, expect, it } from 'vitest'
import { applyMeasureFix, buildMeasureFixPrompt, type MeasureFixAnswer } from './measureFix'
import { measureFill, type Content } from '../music/rhythm'

// 小幸運, first measure as misread: the eighth rest is missing and the last note is a quarter.
const note = (id: string, fret: number, string: number, duration: 4 | 8) => ({ id, duration, notes: [{ string, fret }] })
const content = (): Content =>
  ({
    kind: 'tab',
    version: 1,
    measures: [{ id: 'm1', beats: [note('a', 2, 3, 8), note('b', 2, 3, 8), note('c', 1, 2, 8), note('d', 1, 2, 8), note('e', 1, 1, 8), note('f', 1, 1, 8), note('g', 0, 1, 4)] }],
  }) as unknown as Content
const ev = (type: 'beat' | 'rest', beat: number, duration: string, dotted = false, tuplet = 0) => ({ type, beat, duration, dotted, tuplet })

describe('correcting one measure with the AI', () => {
  it('shows the AI the measure as read, the time signature and the note', () => {
    const p = buildMeasureFixPrompt({ kind: 'tab', beats: content().measures[0].beats, timeSignature: [4, 4], note: '第一拍是八分休止符', highlighted: true, language: 'zh-TW' })
    expect(p).toContain('1: fret 2 on string 3 — 1/8')
    expect(p).toContain('7: fret 0 on string 1 — 1/4')
    expect(p).toContain('time signature 4/4')
    expect(p).toContain('第一拍是八分休止符')
    expect(p).toContain('yellow highlighter')
  })

  it('adds the rest and fixes the value, keeping every note and fret', () => {
    const a: MeasureFixAnswer = { warning: '', events: [ev('rest', -1, '8'), ...[1, 2, 3, 4, 5, 6].map((i) => ev('beat', i, '8')), ev('beat', 7, '8')] }
    const c = applyMeasureFix(content(), 0, a)
    const beats = c.measures[0].beats
    expect(beats.map((b) => [b.notes.length ? (b.notes[0] as { fret: number }).fret : 'rest', b.duration])).toEqual([['rest', 8], [2, 8], [2, 8], [1, 8], [1, 8], [1, 8], [1, 8], [0, 8]])
    expect(measureFill(c.measures[0], [4, 4])).toBe(0)
    expect(beats.slice(1).map((b) => b.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g'])
  })

  it('never loses a note the AI left out, and ignores values the editor cannot hold', () => {
    const a: MeasureFixAnswer = { warning: '', events: [ev('beat', 1, '8'), ev('beat', 3, '64'), ev('beat', 7, '8', false, 9)] }
    const beats = applyMeasureFix(content(), 0, a).measures[0].beats
    expect(beats.map((b) => b.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g'])
    expect(beats[2].duration).toBe(8) // "64" ignored: as it was
    expect(beats[6]).toMatchObject({ duration: 8 })
    expect(beats[6].tuplet).toBeUndefined() // 9 is not a tuplet the editor has
  })
})
