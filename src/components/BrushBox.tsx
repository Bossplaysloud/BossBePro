import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Stroke } from '../lib/tabDetectView'

/** A line of TAB or staff the strokes picked out (fractions of the image). */
export interface MarkedRow {
  kind: 'tab' | 'staff'
  x: number
  y: number
  w: number
  h: number
}

const COLORS = { tab: 'rgb(242 183 5 / 0.75)', staff: 'rgb(67 160 71 / 0.7)' }

/**
 * Highlighter over a canvas: drag (or tap) over lines of music to mark them as `kind`. The strokes
 * are shown, and the lines they picked out (`rows`, worked out by the caller) are coloured.
 */
export function BrushBox({ source, kind, strokes, rows, onAdd }: { source: HTMLCanvasElement; kind: 'tab' | 'staff'; strokes: Stroke[]; rows: MarkedRow[]; onAdd: (s: Stroke) => void }) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState<{ x: number; y: number }[] | null>(null)
  const drawing = useRef<{ x: number; y: number }[] | null>(null)

  // A downscaled preview keeps drawing smooth on large photos.
  const url = useMemo(() => {
    const scale = Math.min(1, 1400 / Math.max(source.width, source.height))
    const c = document.createElement('canvas')
    c.width = Math.round(source.width * scale)
    c.height = Math.round(source.height * scale)
    c.getContext('2d')!.drawImage(source, 0, 0, c.width, c.height)
    return c.toDataURL('image/jpeg', 0.85)
  }, [source])

  const at = (e: ReactPointerEvent) => {
    const box = wrapRef.current!.getBoundingClientRect()
    return { x: Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)), y: Math.min(1, Math.max(0, (e.clientY - box.top) / box.height)) }
  }

  const down = (e: ReactPointerEvent) => {
    e.preventDefault()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    drawing.current = [at(e)]
    setDraft(drawing.current)
  }
  const move = (e: ReactPointerEvent) => {
    const pts = drawing.current
    if (!pts) return
    const p = at(e)
    const last = pts[pts.length - 1]
    // Keep points a little apart: enough to follow the stroke, not one per pixel.
    if (Math.hypot(p.x - last.x, p.y - last.y) < 0.004) return
    drawing.current = [...pts, p]
    setDraft(drawing.current)
  }
  const up = () => {
    const pts = drawing.current
    drawing.current = null
    setDraft(null)
    if (pts?.length) onAdd({ kind, points: pts }) // a tap is a stroke of one point
  }
  const cancel = () => {
    drawing.current = null
    setDraft(null)
  }

  const path = (pts: { x: number; y: number }[]) => pts.map((p) => `${(p.x * 1000).toFixed(1)},${(p.y * 1000).toFixed(1)}`).join(' ')

  return (
    <div ref={wrapRef} className="crop-wrap brush-wrap" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}>
      {url && <img src={url} alt="" draggable={false} />}
      {rows.map((r, i) => (
        <div key={i} className={`brush-row ${r.kind}`} style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }} />
      ))}
      <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden>
        {[...strokes, ...(draft ? [{ kind, points: draft }] : [])].map((s, i) => (
          // A tap (one point) is drawn as a dot: a line of no length with round ends.
          <polyline key={i} points={path(s.points.length === 1 ? [s.points[0], s.points[0]] : s.points)} fill="none" stroke={COLORS[s.kind]} strokeWidth={12} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
    </div>
  )
}
