import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { CropRect } from '../lib/image'

/** Smaller than this (fraction of the image) is taken as a tap, not a box. */
const MIN = 0.01

/**
 * Shows a canvas with the areas to leave out (normalized coordinates, like a crop). Dragging on
 * the image draws a new area; × removes one.
 */
export function MaskBox({ source, masks, onChange }: { source: HTMLCanvasElement; masks: CropRect[]; onChange: (m: CropRect[]) => void }) {
  const { t } = useTranslation()
  const wrapRef = useRef<HTMLDivElement>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const [draft, setDraft] = useState<CropRect | null>(null)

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
  const rectOf = (a: { x: number; y: number }, b: { x: number; y: number }): CropRect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) })

  const down = (e: ReactPointerEvent) => {
    e.preventDefault()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    start.current = at(e)
    setDraft(null)
  }
  const move = (e: ReactPointerEvent) => {
    if (start.current) setDraft(rectOf(start.current, at(e)))
  }
  const up = (e: ReactPointerEvent) => {
    if (!start.current) return
    const r = rectOf(start.current, at(e))
    start.current = null
    setDraft(null)
    if (r.w >= MIN && r.h >= MIN) onChange([...masks, r])
  }
  const cancel = () => {
    start.current = null
    setDraft(null)
  }

  const style = (r: CropRect) => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` })

  return (
    <div ref={wrapRef} className="crop-wrap mask-wrap" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}>
      {url && <img src={url} alt="" draggable={false} />}
      {masks.map((m, i) => (
        <div key={i} className="mask-rect" style={style(m)}>
          <button
            type="button"
            className="mask-remove"
            aria-label={t('ai.mask.remove')}
            title={t('ai.mask.remove')}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onChange(masks.filter((_, j) => j !== i))}
          >
            ×
          </button>
        </div>
      ))}
      {draft && <div className="mask-rect draft" style={style(draft)} />}
    </div>
  )
}
