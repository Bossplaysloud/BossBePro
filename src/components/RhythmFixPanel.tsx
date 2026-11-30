import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { applyMeasureFix, buildMeasureFixPrompt, MEASURE_FIX_SCHEMA, type MeasureFixAnswer } from '../ai/measureFix'
import { activeAi, requestJson } from '../ai/providers'
import { blobToBase64, canvasToJpeg } from '../lib/image'
import type { Stroke } from '../lib/tabDetectView'
import { noteName } from '../music/instruments'
import {
  DURATIONS,
  clearBeat,
  cycleTuplet,
  deleteBeat,
  emptyBeat,
  insertBeatsAt,
  measureCapacity,
  measureTicks,
  setDuration,
  toggleDot,
  tsAt,
  type Content,
  type Duration,
} from '../music/rhythm'
import { BrushBox } from './BrushBox'
import { FitDialog } from './FitDialog'

/** The picture of a measure for the AI: cut out with a red box round it, or the whole page with its number on it. */
export interface MeasureImage {
  canvas: HTMLCanvasElement
  /** Which measure of the page (1-based) when no red box could be drawn. */
  measureNo?: number
}

type Note = { string?: number; fret?: number; dead?: boolean; midi?: number }

/** Beats as a count of quarter notes, with halves and quarters written as fractions. */
function quarters(ticks: number) {
  const q = ticks / 960
  const whole = Math.floor(q + 1e-6)
  const part = q - whole
  const frac = Math.abs(part) < 0.01 ? '' : Math.abs(part - 0.5) < 0.01 ? '½' : Math.abs(part - 0.25) < 0.01 ? '¼' : Math.abs(part - 0.75) < 0.01 ? '¾' : null
  return frac === null ? q.toFixed(2) : `${whole || (frac ? '' : '0')}${frac}`
}

/**
 * Fixing the rhythm of one measure of a recognition result: its beats with their values and how
 * the measure adds up against the time signature, quick changes (value, dot, tuplet, rest, insert,
 * delete, fit to the time signature), and asking the AI to correct it from the image, with the
 * user's note and highlights.
 */
export function RhythmFixPanel<C extends Content>({
  content,
  kind,
  measure: m,
  timeSignature,
  loadImage,
  note,
  onNote,
  strokes,
  onStrokes,
  onChange,
  onMeasure,
}: {
  content: C
  kind: 'tab' | 'staff'
  measure: number
  timeSignature: [number, number]
  /** The measure's picture for the AI, or null when it cannot be told where it is. */
  loadImage: (m: number) => Promise<MeasureImage | null>
  note: string
  onNote: (text: string) => void
  strokes: Stroke[]
  onStrokes: (s: Stroke[]) => void
  onChange: (next: C) => void
  onMeasure: (m: number) => void
}) {
  const { t, i18n } = useTranslation()
  const [beat, setBeat] = useState(0)
  const [fitOpen, setFitOpen] = useState(false)
  const [image, setImage] = useState<MeasureImage | null | undefined>(undefined)
  const [marking, setMarking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const ai = activeAi()
  const beats = content.measures[m]?.beats ?? []
  const ts = tsAt(content, m, timeSignature)
  const have = measureTicks(content.measures[m] ?? { beats: [] })
  const need = measureCapacity(ts)
  const b = Math.min(beat, Math.max(0, beats.length - 1))

  useEffect(() => {
    setBeat(0)
    setMessage(null)
    setMarking(false)
    setImage(undefined)
    let gone = false
    void loadImage(m).then((img) => !gone && setImage(img))
    return () => void (gone = true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m])

  const label = (bt: (typeof beats)[number]) => {
    const notes = bt.notes as Note[]
    if (!notes.length) return t('fix.rest')
    return notes.map((n) => (kind === 'tab' ? (n.dead ? 'x' : String(n.fret)) : n.midi !== undefined ? noteName(n.midi, true) : '?')).join('/')
  }
  const value = (bt: (typeof beats)[number]) => `1/${bt.duration}${bt.dotted ? '.' : ''}${bt.tuplet ? ` (${bt.tuplet})` : ''}`

  const runAi = async () => {
    if (!ai || !image) return
    setBusy(true)
    setMessage(null)
    try {
      // The user's highlights are drawn onto the picture the AI gets.
      const pic = document.createElement('canvas')
      pic.width = image.canvas.width
      pic.height = image.canvas.height
      const ctx = pic.getContext('2d')!
      ctx.drawImage(image.canvas, 0, 0)
      ctx.strokeStyle = 'rgba(255, 200, 0, 0.6)'
      ctx.lineWidth = Math.max(8, pic.width / 90)
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      for (const s of strokes) {
        ctx.beginPath()
        s.points.forEach((p, i) => (i ? ctx.lineTo(p.x * pic.width, p.y * pic.height) : ctx.moveTo(p.x * pic.width, p.y * pic.height)))
        if (s.points.length === 1) ctx.lineTo(s.points[0].x * pic.width + 0.5, s.points[0].y * pic.height)
        ctx.stroke()
      }
      const prompt = buildMeasureFixPrompt({ kind, beats, timeSignature: ts, note, highlighted: strokes.length > 0, language: i18n.language === 'zh-TW' ? 'zh-TW' : 'en', measureNo: image.measureNo })
      const answer = (await requestJson(ai, { mime: 'image/jpeg', base64: await blobToBase64(await canvasToJpeg(pic)) }, prompt, MEASURE_FIX_SCHEMA)) as MeasureFixAnswer | null
      if (!answer || !Array.isArray(answer.events)) throw new Error('bad answer')
      const next = applyMeasureFix(content, m, answer)
      onChange(next)
      const after = measureTicks(next.measures[m])
      setMessage([t('fix.ai.done'), Math.abs(after - need) > 1 ? t('fix.notFull') : '', answer.warning].filter(Boolean).join(' '))
    } catch {
      setMessage(t('fix.ai.failed'))
    } finally {
      setBusy(false)
    }
  }

  const insertRest = (at: number) => onChange(insertBeatsAt(content, { m, b: at }, [emptyBeat((beats[b]?.duration ?? 8) as Duration)]))

  return (
    <div className="fix-panel stack">
      <div className="row">
        <button className="btn btn-icon" disabled={m === 0} onClick={() => onMeasure(m - 1)} aria-label={t('fix.prev')}>‹</button>
        <strong>{t('fix.measure', { n: m + 1 })}</strong>
        <button className="btn btn-icon" disabled={m >= content.measures.length - 1} onClick={() => onMeasure(m + 1)} aria-label={t('fix.next')}>›</button>
        <span className={`small fix-sum${Math.abs(have - need) <= 1 ? ' ok' : ' off'}`}>{t('fix.sum', { have: quarters(have), need: quarters(need) })}</span>
      </div>
      <div className="fix-beats" role="listbox" aria-label={t('fix.measure', { n: m + 1 })}>
        {beats.map((bt, i) => (
          <button key={bt.id} role="option" aria-selected={i === b} className={`fix-beat${i === b ? ' on' : ''}${bt.notes.length ? '' : ' rest'}`} onClick={() => setBeat(i)}>
            <span>{label(bt)}</span>
            <span className="small">{value(bt)}</span>
          </button>
        ))}
      </div>
      {beats.length > 0 && (
        <>
          <div className="row fix-tools">
            {DURATIONS.map((d) => (
              <button key={d} className="btn" aria-pressed={beats[b].duration === d} onClick={() => onChange(setDuration(content, m, b, d))}>1/{d}</button>
            ))}
            <button className="btn" aria-pressed={!!beats[b].dotted} onClick={() => onChange(toggleDot(content, m, b))}>{t('fix.dot')}</button>
            <button className="btn" aria-pressed={!!beats[b].tuplet} onClick={() => onChange(cycleTuplet(content, m, b))}>{t('fix.tuplet')}{beats[b].tuplet ? ` ${beats[b].tuplet}` : ''}</button>
          </div>
          <div className="row fix-tools">
            <button className="btn" onClick={() => insertRest(b)}>{t('fix.restBefore')}</button>
            <button className="btn" onClick={() => (insertRest(b + 1), setBeat(b + 1))}>{t('fix.restAfter')}</button>
            <button className="btn" disabled={!beats[b].notes.length} onClick={() => onChange(clearBeat(content, m, b))}>{t('fix.toRest')}</button>
            <button className="btn" onClick={() => onChange(deleteBeat(content, m, b))}>{t('fix.delete')}</button>
            <button className="btn" disabled={Math.abs(have - need) <= 1} onClick={() => setFitOpen(true)}>{t('fix.fit')}</button>
          </div>
        </>
      )}

      <div className="fix-ai stack">
        <strong className="small">{t('fix.ai.title')}</strong>
        <textarea className="input" rows={2} placeholder={t('fix.ai.placeholder')} value={note} onChange={(e) => onNote(e.target.value)} />
        {image ? (
          <>
            <div className="row">
              <button className="btn" aria-pressed={marking} onClick={() => setMarking(!marking)}>{t('fix.ai.mark')}</button>
              {strokes.length > 0 && <button className="btn" onClick={() => onStrokes(strokes.slice(0, -1))}>{t('ai.mark.undo')}</button>}
            </div>
            {marking && <BrushBox source={image.canvas} kind="tab" strokes={strokes} rows={[]} onAdd={(s) => onStrokes([...strokes, s])} />}
          </>
        ) : image === null ? (
          <p className="muted small" style={{ margin: 0 }}>{t('fix.ai.noImage')}</p>
        ) : null}
        <div className="row">
          <button className="btn btn-primary" disabled={!ai || !image || busy} onClick={() => void runAi()}>
            {busy ? t('fix.ai.running') : t('fix.ai.run')}
          </button>
          {!ai && <span className="muted small">{t('fix.ai.noAi')}</span>}
        </div>
        {message && <p className="small" style={{ margin: 0 }}>{message}</p>}
      </div>
      <FitDialog measure={fitOpen ? m : null} content={content} base={timeSignature} onApply={(next) => (onChange(next), setFitOpen(false))} onClose={() => setFitOpen(false)} />
    </div>
  )
}
