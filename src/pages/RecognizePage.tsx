import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { applyExpected, continuationHint, mergeRecognitions } from '../ai/merge'
import { pickFiles } from '../lib/pickFiles'
import { fuseMeasured, measuredMeasures } from '../ai/measuredStaff'
import { buildStaffPrompt, markStaffImage, mergeStaffAnswers, STAFF_SCHEMA, staffGroups, staffLayout, staffToRecognition, subStaffLayout, type StaffAnswer } from '../ai/markedStaff'
import { buildMarkedPrompt, layoutFromDetection, MARKED_SCHEMA, markedToRecognition, markImage, mergeMarkedAnswers, subLayout, systemGroups, type MarkedAnswer } from '../ai/markedTab'
import { activeAi, AiError, aiErrorKey, recognize, requestJson } from '../ai/providers'
import { buildPrompt, type Recognition } from '../ai/schema'
import { toImportedSheet, type ImportedSheet } from '../ai/toContent'
import { ChartPreview } from '../components/ChordChartWorkspace'
import { CropBox } from '../components/CropBox'
import { MaskBox } from '../components/MaskBox'
import { BrushBox } from '../components/BrushBox'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { JianpuView } from '../components/Jianpu'
import { ScoreView } from '../components/ScoreView'
import { useToast } from '../components/Toast'
import { ChartTidyDialog, TidyDialog } from '../components/TidyDialog'
import { TuningPicker, type TuningValue } from '../components/TuningPicker'
import { db, newId } from '../db/db'
import { createImageSheet, createSheet, updateSheet } from '../db/repo'
import { blobToBase64, canvasToJpeg, cropAndScale, decodeImage, openPdf, renderPdfPage, rotate, type CropRect, type Rotation } from '../lib/image'
import { findSystems } from '../lib/systems'
import { applyEdits, type DetectEdit, type EditKind } from '../lib/detectEdits'
import { withSymbolChart } from '../lib/symbolChart'
import { detectCanvas, deskewWithAngle, drawDetection, enhancedCanvas, markedRows, turnStroke, type DetectHints, type Stroke } from '../lib/tabDetectView'
import { melodyToAlphaTex, tabToAlphaTex } from '../music/alphatex'
import { isChordChartContent } from '../music/chordChart'
import { KEYS, transposeKey } from '../music/chords'
import { noteName } from '../music/instruments'
import { isMelodyContent, numberedBase } from '../music/melody'
import { TIME_SIGNATURES } from '../music/rhythm'
import { isTabContent } from '../music/tab'
import { isImageSheetContent } from '../music/imageSheet'

type Expected = 'auto' | 'tab' | 'staff' | 'numbered' | 'chord'
type Stage = 'pick' | 'pdf' | 'crop' | 'running' | 'review'

const FULL: CropRect = { x: 0, y: 0, w: 1, h: 1 }

/** One image to recognize, with its own rotation and crop. */
interface PageItem {
  id: string
  source: HTMLCanvasElement
  rotation: Rotation
  crop: CropRect
  /** Areas painted white before anything reads the image (chord diagrams, watermarks …); same frame as `crop`. */
  masks: CropRect[]
  /** The user's note for the AI about this image. */
  note: string
  /** Skip the app's own detection: the whole image goes to the AI with the general prompt. */
  skipDetect: boolean
  /** Highlighter strokes over lines of TAB or staff; with any, only the lines they touch are read. Same frame as `crop`. */
  strokes: Stroke[]
  /** Taps on the detection preview: numbers, rests and bar lines added, wrong marks taken away. Same frame as `crop`. */
  edits: { kind: EditKind; x: number; y: number }[]
  /** No TAB could be found and the user chose to let the AI read the whole image anyway. */
  aiFallback?: boolean
}

/** The rotated image with its masked areas painted white. */
function masked(src: HTMLCanvasElement, masks: CropRect[]): HTMLCanvasElement {
  if (!masks.length) return src
  const out = document.createElement('canvas')
  out.width = src.width
  out.height = src.height
  const ctx = out.getContext('2d')!
  ctx.drawImage(src, 0, 0)
  ctx.fillStyle = '#fff'
  for (const m of masks) ctx.fillRect(m.x * src.width, m.y * src.height, m.w * src.width, m.h * src.height)
  return out
}

/** What is read from a page: rotated, masked, cropped and scaled. */
const prepared = (p: PageItem) => cropAndScale(masked(rotate(p.source, p.rotation), p.masks), p.crop)

/**
 * The highlighter strokes for the detector, in fractions of the read image: moved into the crop,
 * then turned with the image when it was levelled (`angle`, degrees).
 */
function detectHints(p: PageItem, angle: number, read: HTMLCanvasElement, strings: number): DetectHints {
  const { x: cx, y: cy, w: cw, h: ch } = p.crop
  const strokes = p.strokes.map((st) => turnStroke({ kind: st.kind, points: st.points.map((q) => ({ x: (q.x - cx) / cw, y: (q.y - cy) / ch })) }, angle, read.width, read.height))
  return { strokes, strings }
}

/** The preview taps in pixels of the image read: moved into the crop, then turned with the image when it was levelled. */
function detectEditsOf(p: PageItem, angle: number, read: HTMLCanvasElement): DetectEdit[] {
  const { x: cx, y: cy, w: cw, h: ch } = p.crop
  return p.edits.map((e) => {
    const q = turnStroke({ kind: 'tab', points: [{ x: (e.x - cx) / cw, y: (e.y - cy) / ch }] }, angle, read.width, read.height).points[0]
    return { kind: e.kind, x: q.x * read.width, y: q.y * read.height }
  })
}

/** A horizontal band of a canvas, enlarged so the music is easy to read (at most 2400 px wide, 3×). */
function cropBand(src: HTMLCanvasElement, y0: number, y1: number) {
  const top = Math.max(0, Math.floor(y0))
  const h = Math.max(1, Math.min(src.height, Math.ceil(y1)) - top)
  const f = Math.max(1, Math.min(3, 2400 / src.width))
  const out = document.createElement('canvas')
  out.width = Math.round(src.width * f)
  out.height = Math.round(h * f)
  const ctx = out.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, out.width, out.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, top, src.width, h, 0, 0, out.width, out.height)
  return out
}

/**
 * One staff cut from the page, side margins left out, enlarged until the staff lines are about
 * 26 px apart (note heads then fill a space clearly), at most 4× and 3200 px wide.
 */
function cropStaff(src: HTMLCanvasElement, g: { x0: number; y0: number; x1: number; y1: number; spacing: number }, k: number) {
  const left = Math.max(0, Math.floor(g.x0 * k))
  const top = Math.max(0, Math.floor(g.y0 * k))
  const w = Math.max(1, Math.min(src.width, Math.ceil(g.x1 * k)) - left)
  const h = Math.max(1, Math.min(src.height, Math.ceil(g.y1 * k)) - top)
  const f = Math.max(1, Math.min(4, 26 / (g.spacing * k), 3200 / w))
  const out = document.createElement('canvas')
  out.width = Math.round(w * f)
  out.height = Math.round(h * f)
  const ctx = out.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, out.width, out.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, left, top, w, h, 0, 0, out.width, out.height)
  return out
}

/** A box of a canvas with a margin of `pad` around it, enlarged so it is at least 160 px tall. */
function cropBox(src: HTMLCanvasElement, b: { x0: number; y0: number; x1: number; y1: number }, pad: number) {
  const x0 = Math.max(0, Math.floor(b.x0 - pad))
  const y0 = Math.max(0, Math.floor(b.y0 - pad * 0.5))
  const w = Math.max(1, Math.min(src.width, Math.ceil(b.x1 + pad)) - x0)
  const h = Math.max(1, Math.min(src.height, Math.ceil(b.y1 + pad * 0.5)) - y0)
  const f = Math.max(1, Math.min(6, 160 / h))
  const out = document.createElement('canvas')
  out.width = Math.round(w * f)
  out.height = Math.round(h * f)
  const ctx = out.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, out.width, out.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, x0, y0, w, h, 0, 0, out.width, out.height)
  return out
}

/** Reading the time signature cut from the start of a TAB line. */
const TS_PROMPT =
  'This small image is cut from the start of a line of guitar TAB: the letters T A B, then usually the time signature, maybe a rest or the first notes. The time signature is two large numbers stacked one over the other (top: beats per measure, bottom: the note value), or the sign C (4/4) or a C with a line through it (2/2). Ignore the letters T A B, fret numbers on the lines and rest signs. Reply with the time signature as "top/bottom", e.g. "4/4", "3/4", "6/8"; "" if none is printed.'
const TS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['timeSignature'],
  properties: { timeSignature: { type: 'string', description: 'e.g. "4/4"; "" when none is printed' } },
}

/** Small preview of the rotated, cropped image. */
function thumbnail(p: PageItem) {
  const c = prepared(p)
  const scale = Math.min(1, 320 / Math.max(c.width, c.height))
  const out = document.createElement('canvas')
  out.width = Math.round(c.width * scale)
  out.height = Math.round(c.height * scale)
  out.getContext('2d')!.drawImage(c, 0, 0, out.width, out.height)
  return out.toDataURL('image/jpeg', 0.8)
}

export function RecognizePage() {
  const { t, i18n } = useTranslation()
  const toast = useToast()
  const navigate = useNavigate()
  const ai = activeAi()
  const [stage, setStage] = useState<Stage>('pick')
  const [expected, setExpected] = useState<Expected>('auto')
  const [stringsHint, setStringsHint] = useState(0)
  // The time signature, when the user knows it ('' = read from the page).
  const [tsHint, setTsHint] = useState('')
  const [pages, setPages] = useState<PageItem[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const [pdf, setPdf] = useState<{ doc: Awaited<ReturnType<typeof openPdf>>; page: number; preview: string } | null>(null)
  // Per-image results, kept across retries so a failure resumes where it stopped.
  const [results, setResults] = useState<{ pageId: string; blob: Blob; url: string; recognition: Recognition }[]>([])
  const [progress, setProgress] = useState({ index: 0, total: 0, elapsed: 0 })
  const [error, setError] = useState<string | null>(null)
  const [savingImages, setSavingImages] = useState(false)
  // What the TAB detector found on the image being edited (an overlay, for checking it).
  // `angle`: how the image was levelled for it (to turn a tap on the preview back to the page).
  const [detected, setDetected] = useState<{ url: string; tabs: number; bars: number; numbers: number; uncertain: number; staves: number; measures: number; angle: number } | null>(null)
  // The tool for adding to the detection on the preview (null: just looking).
  const [editTool, setEditTool] = useState<EditKind | null>(null)
  // The image recognition stopped at because no usable TAB was found on it (the user can help, or let the AI read it).
  const [noTab, setNoTab] = useState<string | null>(null)
  // Start recognizing again once the pages state has the user's choice (set by "let the AI read it").
  const [rerun, setRerun] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const thumbs = useMemo(() => new Map(pages.map((p) => [p.id, thumbnail(p)])), [pages])
  const editingPage = pages.find((p) => p.id === editing) ?? null
  const working = useMemo(() => (editingPage ? rotate(editingPage.source, editingPage.rotation) : null), [editingPage])
  // The crop box shows the masked areas already painted white.
  const workingMasked = useMemo(() => (working && editingPage ? masked(working, editingPage.masks) : null), [working, editingPage])
  // Editing an image: drag a crop box, or draw areas to leave out.
  const [editMode, setEditMode] = useState<'crop' | 'mask' | 'tab' | 'staff'>('crop')
  // The lines the highlighter strokes pick out, coloured while marking (on the image with its covers).
  const editingStrokes = editingPage?.strokes
  const rows = useMemo(() => (workingMasked && editingStrokes?.length ? markedRows(workingMasked, { strokes: editingStrokes, strings: stringsHint }) : []), [workingMasked, editingStrokes, stringsHint])

  const addCanvas = (source: HTMLCanvasElement) => {
    setPages((ps) => [...ps, { id: newId(), source, rotation: 0, crop: FULL, masks: [], note: '', skipDetect: false, strokes: [], edits: [] }])
    setResults([]) // the image set changed: recognize again
  }
  const updatePage = (id: string, patch: Partial<PageItem>) => {
    setPages((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)))
    setResults([])
  }

  const load = async (files: File[]) => {
    setError(null)
    for (const file of files) {
      try {
        if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
          const doc = await openPdf(file)
          const canvas = await renderPdfPage(doc, 1, 900)
          setPdf({ doc, page: 1, preview: canvas.toDataURL('image/jpeg', 0.8) })
          setStage('pdf')
          return // one PDF at a time: pick its pages next
        }
        addCanvas(await decodeImage(file))
      } catch {
        setError(t('ai.cannotOpen'))
      }
    }
    setStage('pick')
  }

  // Opened from a picture / PDF sheet ("?from=<sheet id>"): start with that sheet's files.
  const [params] = useSearchParams()
  const fromSheet = params.get('from')
  const loadedFrom = useRef<string | null>(null)
  useEffect(() => {
    if (!fromSheet || loadedFrom.current === fromSheet) return
    loadedFrom.current = fromSheet
    void (async () => {
      const sheet = await db.sheets.get(fromSheet)
      if (!sheet || !isImageSheetContent(sheet.content)) return
      const assets = await db.assets.bulkGet(sheet.content.pages.map((p) => p.assetId))
      const files = assets.flatMap((a) => (a ? [new File([a.blob], a.name, { type: a.mime })] : []))
      if (files.length) await load(files)
    })()
  })

  // Paste screenshots anywhere on this page; each paste adds an image.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.items ?? [])].filter((i) => i.type.startsWith('image/')).flatMap((i) => i.getAsFile() ?? [])
      if (files.length) {
        e.preventDefault()
        void load(files)
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  })

  const pick = (capture: boolean) => pickFiles({ accept: capture ? 'image/*' : 'image/*,application/pdf', multiple: !capture, capture }, (files) => void load(files))

  const showPdfPage = async (page: number) => {
    if (!pdf) return
    const canvas = await renderPdfPage(pdf.doc, page, 900)
    setPdf({ ...pdf, page, preview: canvas.toDataURL('image/jpeg', 0.8) })
  }

  const addPdfPages = async (all: boolean) => {
    if (!pdf) return
    const numbers = all ? Array.from({ length: pdf.doc.numPages }, (_, i) => i + 1) : [pdf.page]
    for (const n of numbers) addCanvas(await renderPdfPage(pdf.doc, n, 3000))
    toast(t('ai.pagesAdded', { count: numbers.length }))
    if (all) {
      setPdf(null)
      setStage('pick')
    }
  }

  const move = (id: string, dir: -1 | 1) => {
    setPages((ps) => {
      const i = ps.findIndex((p) => p.id === id)
      const j = i + dir
      if (i < 0 || j < 0 || j >= ps.length) return ps
      const next = [...ps]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
    setResults([])
  }

  // One image per line of music: the AI sees the digits larger and reads them more reliably.
  const splitSystems = () => {
    let added = 0
    const next = pages.flatMap((p) => {
      const ranges = findSystems(prepared(p))
      if (ranges.length < 2) return [p]
      added += ranges.length - 1
      return ranges.map(([a, b]) => ({ ...p, id: newId(), crop: { ...p.crop, y: p.crop.y + p.crop.h * a, h: p.crop.h * (b - a) } }))
    })
    if (!added) return toast(t('ai.splitNone'))
    setPages(next)
    setResults([])
    toast(t('ai.splitDone', { count: next.length }))
  }

  useEffect(() => setDetected(null), [editing])

  // Stopped for want of a TAB: show the detection preview of that image (after switching images clears the last one).
  useEffect(() => {
    const p = noTab && editing === noTab ? pages.find((x) => x.id === noTab) : undefined
    if (p) showDetection(p)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noTab, editing])

  useEffect(() => {
    if (!rerun) return
    setRerun(false)
    void run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rerun])

  // Taps changed on the preview: keep them with the image and draw the preview again with them.
  const addEdits = (p: PageItem, edits: PageItem['edits']) => {
    updatePage(p.id, { edits })
    showDetection({ ...p, edits })
  }

  const showDetection = (p: PageItem) => {
    const { canvas, angle } = deskewWithAngle(prepared(p))
    const d = applyEdits(detectCanvas(canvas, detectHints(p, angle, canvas, stringsHint)), detectEditsOf(p, angle, canvas))
    const tabs = d.staves.filter((x) => x.kind === 'tab')
    setDetected({
      url: drawDetection(enhancedCanvas(canvas), d).toDataURL('image/png'),
      tabs: tabs.length,
      bars: tabs.reduce((n, x) => n + Math.max(0, x.barLines.length - 1), 0),
      numbers: tabs.reduce((n, x) => n + x.numbers.filter((k) => !k.stroke).length, 0),
      uncertain: tabs.reduce((n, x) => n + x.numbers.filter((k) => k.uncertain).length, 0),
      staves: d.staves.length - tabs.length,
      measures: staffLayout(d)?.measures.length ?? 0,
      angle,
    })
  }

  const run = async () => {
    if (!ai || !pages.length) return
    setStage('running')
    setError(null)
    abort.current = new AbortController()
    const done = results.filter((r) => pages.some((p) => p.id === r.pageId))
    const started = Date.now()
    const timer = setInterval(() => setProgress((p) => ({ ...p, elapsed: Math.round((Date.now() - started) / 1000) })), 1000)
    try {
      // The time signature for every image: the user's, else the first one read on the page.
      let pageTs: string | null = tsHint || null
      for (let i = done.length; i < pages.length; i++) {
        setProgress({ index: i, total: pages.length, elapsed: Math.round((Date.now() - started) / 1000) })
        const page = pages[i]
        // A tilted scan or photo is levelled first (no change when it is already level).
        const { canvas, angle } = deskewWithAngle(prepared(page))
        const blob = await canvasToJpeg(canvas)
        const language = i18n.language === 'zh-TW' ? 'zh-TW' : 'en'
        const continuation = pages.length > 1 ? continuationHint(done.map((d) => d.recognition), i, pages.length) : undefined
        // The user's note for this image goes to every prompt below, ahead of their own rules.
        const note = page.note.trim() ? `Notes from the user about this image. Follow them; where they differ from anything else in these instructions (including the marks on the image), the user's notes win:\n${page.note.trim()}` : ''
        let context = [continuation, note].filter(Boolean).join('\n') || undefined
        // TAB: the app finds the lines, columns and numbers itself; the AI only reads the marked boxes and the rhythm.
        // "Skip detection": the whole image goes to the AI with the general prompt, without the app's marks.
        const detection = !page.skipDetect && (expected === 'auto' || expected === 'tab' || expected === 'staff') ? applyEdits(detectCanvas(canvas, detectHints(page, angle, canvas, stringsHint)), detectEditsOf(page, angle, canvas)) : null
        const layout = detection && expected !== 'staff' ? layoutFromDetection(detection) : null
        // Standard notation without TAB: the app finds staves and measures; the AI copies what is printed.
        // (Not when the user picked TAB: a TAB whose lines were not found must not turn into staff notation.)
        const staff = detection && expected !== 'tab' && !detection.staves.some((x) => x.kind === 'tab') ? staffLayout(detection) : null
        // A TAB is expected (picked, or found on the image) but too little of it was detected: rather
        // than let the AI read the whole image on its own, stop here so the user can mark or add to it.
        const tabFound = detection?.staves.some((x) => x.kind === 'tab') ?? false
        if (detection && !staff && !(layout && layout.columns.length >= 3) && !page.aiFallback && (expected === 'tab' || (expected === 'auto' && tabFound))) {
          setResults([...done])
          setNoTab(page.id)
          setEditing(page.id)
          setEditMode('crop')
          setStage('crop')
          return
        }
        // Not set by the user: the start of the first TAB line (clef and time signature), cut out and read on its own.
        let tsReadHere = false
        const tsStaff = !pageTs && layout ? detection?.staves.find((x) => x.kind === 'tab') : undefined
        if (tsStaff) {
          const start = { x0: tsStaff.x0, y0: tsStaff.lines[0], x1: tsStaff.x0 + tsStaff.spacing * 7, y1: tsStaff.lines[tsStaff.lines.length - 1] }
          const crop = cropBox(enhancedCanvas(canvas), start, tsStaff.spacing)
          const answer = (await requestJson(ai, { mime: 'image/jpeg', base64: await blobToBase64(await canvasToJpeg(crop)) }, TS_PROMPT, TS_SCHEMA, abort.current.signal)) as { timeSignature?: string } | null
          const ts = /^\s*(\d{1,2})\s*\/\s*(1|2|4|8|16)\s*$/.exec(answer?.timeSignature ?? '')
          if (ts) {
            pageTs = `${Number(ts[1])}/${ts[2]}`
            tsReadHere = true
          }
        }
        if (pageTs) context = [context, `The time signature is ${pageTs}${tsHint ? ' (set by the user)' : ' (read from the start of the music)'}: use it for every measure unless a change is printed at a measure.`].filter(Boolean).join('\n')
        let recognition: Recognition
        if (staff && detection) {
          // One request per staff, cut from the marked page and enlarged, so note heads, beams and
          // small marks are big enough to read.
          const marked = markStaffImage(enhancedCanvas(canvas), detection, staff)
          const k = marked.width / canvas.width
          const groups = staffGroups(detection, staff)
          const answers: StaffAnswer[] = []
          for (const g of groups) {
            const band = cropStaff(marked, g, k)
            const part = groups.length > 1 ? 'This image is one line of music cut from a page; transcribe only the measures listed. The key and time signature may only be printed on the first line of the page: keep using them.' : ''
            const answer = await requestJson(ai, { mime: 'image/jpeg', base64: await blobToBase64(await canvasToJpeg(band)) }, buildStaffPrompt(subStaffLayout(staff, g), { language, context: [context, part, answers[0] ? `Key signature so far: ${answers[0].keySignature} (sharps +, flats −); time signature ${answers[0].timeSignature ?? 'unknown'}.` : ''].filter(Boolean).join('\n') }), STAFF_SCHEMA, abort.current.signal)
            if (!answer || typeof answer !== 'object' || !Array.isArray((answer as StaffAnswer).measures)) throw new AiError('badOutput', JSON.stringify(answer).slice(0, 500))
            answers.push(answer as StaffAnswer)
          }
          // Measures the program read completely (note heads, stems, beams, dots, rests measured
          // on the image) replace the AI's copy; the AI still gives chord symbols, ties and the like.
          if (pageTs) for (const a of answers) a.timeSignature = pageTs
          const keySig = detection.staves.find((x) => x.kind === 'staff')?.keySignature
          const fused = fuseMeasured(mergeStaffAnswers(answers), measuredMeasures(detection, staff), staff, keySig)
          recognition = staffToRecognition(fused.answer, staff)
          if (fused.fallback.length) recognition.warnings = [...recognition.warnings, t('ai.measuredFallback', { list: fused.fallback.join(', ') })]
        } else if (detection && layout && layout.columns.length >= 3) {
          // One request per line of music, cut from the marked page and enlarged, so that stems,
          // flags, tuplet numbers and grace notes are big enough to read.
          const marked = markImage(enhancedCanvas(canvas), detection, layout)
          const k = marked.width / canvas.width
          const groups = systemGroups(detection, layout)
          const answers: MarkedAnswer[] = []
          for (const g of groups) {
            const band = groups.length > 1 ? cropBand(marked, g.y0 * k, g.y1 * k) : marked
            const part = groups.length > 1 ? `This image is one line of music cut from a page; transcribe only the columns and measures listed below.` : ''
            // A chart of standard symbols goes under the music, for the AI to compare rests, values and marks with.
            const sent = await withSymbolChart(band)
            const answer = await requestJson(ai, { mime: 'image/jpeg', base64: await blobToBase64(await canvasToJpeg(sent.canvas)) }, buildMarkedPrompt(subLayout(layout, g), { language, context: [context, part].filter(Boolean).join('\n'), chart: sent.chart }), MARKED_SCHEMA, abort.current.signal)
            if (!answer || typeof answer !== 'object' || !Array.isArray((answer as MarkedAnswer).columns)) throw new AiError('badOutput', JSON.stringify(answer).slice(0, 500))
            answers.push(answer as MarkedAnswer)
          }
          // A known time signature sets the length every measure is checked against.
          const mergedAnswer = mergeMarkedAnswers(answers)
          if (pageTs) mergedAnswer.timeSignature = pageTs
          recognition = markedToRecognition(mergedAnswer, layout)
        } else {
          const prompt = buildPrompt({ language, expected, strings: stringsHint || undefined, context })
          recognition = await recognize(ai, { mime: 'image/jpeg', base64: await blobToBase64(blob) }, prompt, abort.current.signal)
        }
        if (pageTs) recognition = { ...recognition, timeSignature: pageTs, ...(tsReadHere ? { warnings: [...recognition.warnings, t('ai.tsRead', { ts: pageTs })] } : {}) }
        // The type the user picked wins over the AI's reading (later images are told it too).
        recognition = applyExpected(recognition, expected, (read) => t('ai.notationKept', { read: t(`sheetType.${read}`), chosen: t(`sheetType.${expected}`) }))
        done.push({ pageId: page.id, blob, url: URL.createObjectURL(blob), recognition })
        setResults([...done])
      }
      const merged = mergeRecognitions(done.map((d) => d.recognition), (n, w) => t('ai.imageWarning', { n, text: w }))
      if (merged.notation === 'unknown') throw new AiError('other', t('ai.notMusic'))
      setStage('review')
    } catch (e) {
      if ((e as Error).name === 'AbortError') return setStage('pick')
      const code = e instanceof AiError ? e.code : 'other'
      const detail = e instanceof AiError && code === 'other' && !e.quota && e.message !== 'other' ? `（${e.message.slice(0, 200)}）` : ''
      setError(`${pages.length > 1 ? t('ai.failedAt', { n: done.length + 1, total: pages.length }) : ''}${t(aiErrorKey(e))}${detail}`)
      setStage('pick')
    } finally {
      clearInterval(timer)
    }
  }

  // Without recognition (no API key, or by choice): the chosen pictures, as cut, become a picture sheet.
  const saveImages = async (title: string, sectionId: string | null) => {
    const files: File[] = []
    for (const [i, p] of pages.entries()) {
      const blob = await canvasToJpeg(cropAndScale(rotate(p.source, p.rotation), p.crop))
      files.push(new File([blob], `${title}-${i + 1}.jpg`, { type: 'image/jpeg' }))
    }
    const id = await createImageSheet({ title, sectionId, files })
    toast(t('ai.imagesSaved'))
    navigate(`/sheet/${id}`, { replace: true })
  }

  const merged = stage === 'review' && results.length ? mergeRecognitions(results.map((r) => r.recognition), (n, w) => t('ai.imageWarning', { n, text: w })) : null
  const resumable = results.length > 0 && results.length < pages.length

  return (
    <div className="page">
      <div className="page-header">
        <button className="btn btn-ghost btn-icon" onClick={() => navigate(-1)} aria-label={t('common.back')}><Icon name="back" /></button>
        <h1>{t('ai.title')}</h1>
        {ai && <span className="muted small">{t('ai.using', { provider: t(`ai.provider.${ai.provider}`), model: ai.model || '—' })}</span>}
      </div>

      {!ai && stage === 'pick' && (
        <div className="ai-nokey" role="note">
          <span style={{ flex: 1 }}>{t('ai.noKeyImport')}</span>
          <Link className="btn" to="/settings">{t('ai.goSettings')}</Link>
        </div>
      )}

      {error && <div className="ai-error" role="alert">{error}</div>}

      {stage === 'pick' && (
        <div className="panel stack">
          {ai && <div className="field-row">
            <label className="field">
              <span>{t('ai.expected')}</span>
              <select className="select" value={expected} onChange={(e) => (setExpected(e.target.value as Expected), setResults([]))}>
                <option value="auto">{t('ai.auto')}</option>
                {(['tab', 'staff', 'numbered', 'chord'] as const).map((x) => <option key={x} value={x}>{t(`sheetType.${x}`)}</option>)}
              </select>
            </label>
            <label className="field">
              <span>{t('ai.stringsHint')}</span>
              <select className="select" value={stringsHint} onChange={(e) => (setStringsHint(Number(e.target.value)), setResults([]))}>
                <option value={0}>{t('ai.auto')}</option>
                {[4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{t('sheet.stringsN', { count: n })}</option>)}
              </select>
            </label>
            <label className="field">
              <span>{t('ai.tsHint')}</span>
              <select className="select" value={tsHint} onChange={(e) => (setTsHint(e.target.value), setResults([]))}>
                <option value="">{t('ai.auto')}</option>
                {TIME_SIGNATURES.map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </label>
          </div>}
          <div className="pick-buttons">
            <button className={`btn${pages.length ? '' : ' btn-primary'}`} onClick={() => pick(false)}><Icon name="upload" />{pages.length ? t('ai.addMore') : t('ai.chooseFile')}</button>
            <button className="btn" onClick={() => pick(true)}><Icon name="camera" />{t('ai.takePhoto')}</button>
          </div>
          <p className="muted small" style={{ margin: 0 }}>{t('ai.pasteHint')}</p>

          {pages.length > 0 && (
            <>
              <div className="page-list">
                {pages.map((p, i) => (
                  <div key={p.id} className={`page-item${results.some((r) => r.pageId === p.id) ? ' done' : ''}`}>
                    <span className="page-no">{i + 1}</span>
                    <img src={thumbs.get(p.id)} alt="" onClick={() => (setEditing(p.id), setStage('crop'))} />
                    {(p.masks.length > 0 || p.strokes.length > 0 || p.edits.length > 0 || p.note.trim() !== '' || p.skipDetect) && (
                      <span className="small muted">
                        {[
                          p.masks.length > 0 && t('ai.mask.count', { count: p.masks.length }),
                          p.strokes.length > 0 && t('ai.mark.marked'),
                          p.edits.length > 0 && t('ai.edit.count', { count: p.edits.length }),
                          p.note.trim() && t('ai.note.has'),
                          p.skipDetect && t('ai.skipDetect.short'),
                        ].filter(Boolean).join(' · ')}
                      </span>
                    )}
                    <div className="page-actions">
                      <button className="btn btn-icon" onClick={() => (setEditing(p.id), setStage('crop'))} aria-label={t('ai.editImage')} title={t('ai.editImage')}><Icon name="edit" /></button>
                      <button className="btn btn-icon" disabled={i === 0} onClick={() => move(p.id, -1)} aria-label={t('ai.moveUp')} title={t('ai.moveUp')}><Icon name="prev" /></button>
                      <button className="btn btn-icon" disabled={i === pages.length - 1} onClick={() => move(p.id, 1)} aria-label={t('ai.moveDown')} title={t('ai.moveDown')}><Icon name="next" /></button>
                      <button className="btn btn-icon" onClick={() => (setPages((ps) => ps.filter((x) => x.id !== p.id)), setResults([]))} aria-label={t('common.delete')} title={t('common.delete')}><Icon name="trash" /></button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="row">
                <p className="muted small" style={{ margin: 0, flex: 1 }}>{t(ai ? 'ai.orderHint' : 'ai.orderHintPlain')}</p>
                {ai && <button className="btn" onClick={splitSystems} title={t('ai.splitSystemsHint')}>{t('ai.splitSystems')}</button>}
              </div>
              <div className="row">
                {ai && <span className="muted small">{t('ai.privacy', { provider: t(`ai.provider.${ai.provider}`) })}</span>}
                <span className="spacer" />
                {!fromSheet && (
                  <button className={`btn${ai ? '' : ' btn-primary'}`} onClick={() => setSavingImages(true)} title={t('ai.saveImagesHint')}>
                    <Icon name="upload" />
                    {t('ai.saveImages', { count: pages.length })}
                  </button>
                )}
                {ai && (
                  <button className="btn btn-primary" onClick={() => void run()}>
                    {resumable ? t('ai.resume', { n: results.length + 1 }) : t('ai.recognizeN', { count: pages.length })}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {stage === 'pdf' && pdf && (
        <div className="panel stack">
          <div className="row">
            <button className="btn btn-icon" disabled={pdf.page <= 1} onClick={() => void showPdfPage(pdf.page - 1)} aria-label={t('fretboard.prev')}><Icon name="prev" /></button>
            <span>{t('ai.pdfPage', { page: pdf.page, total: pdf.doc.numPages })}</span>
            <button className="btn btn-icon" disabled={pdf.page >= pdf.doc.numPages} onClick={() => void showPdfPage(pdf.page + 1)} aria-label={t('fretboard.next')}><Icon name="next" /></button>
            <span className="spacer" />
            <button className="btn" onClick={() => (setPdf(null), setStage('pick'))}>{t('ai.done')}</button>
            <button className="btn" onClick={() => void addPdfPages(true)}>{t('ai.addAllPages', { count: pdf.doc.numPages })}</button>
            <button className="btn btn-primary" onClick={() => void addPdfPages(false)}>{t('ai.addPage')}</button>
          </div>
          <img className="pdf-preview" src={pdf.preview} alt="" />
        </div>
      )}

      {stage === 'crop' && editingPage && working && (
        <div className="panel stack">
          {noTab === editingPage.id && (
            <div className="ai-notab stack">
              <strong>{t('ai.noTab.title')}</strong>
              <p className="small" style={{ margin: 0 }}>{t('ai.noTab.message')}</p>
              <div className="row">
                <button
                  className="btn"
                  onClick={() => {
                    // The choice does not change the image, so the images already read are kept.
                    setPages((ps) => ps.map((x) => (x.id === editingPage.id ? { ...x, aiFallback: true } : x)))
                    setNoTab(null)
                    setEditing(null)
                    setDetected(null)
                    setStage('pick')
                    setRerun(true)
                  }}
                >
                  {t('ai.noTab.fallback')}
                </button>
              </div>
            </div>
          )}
          <div className="row">
            <strong>{t('ai.imageN', { n: pages.indexOf(editingPage) + 1 })}</strong>
            <span className="small muted">{t('ai.cropHint')}</span>
            <span className="spacer" />
            <button className="btn" onClick={() => updatePage(editingPage.id, { rotation: ((editingPage.rotation + 270) % 360) as Rotation, crop: FULL, masks: [], strokes: [], edits: [] })}>⟲ {t('ai.rotate')}</button>
            <button className="btn" onClick={() => updatePage(editingPage.id, { rotation: ((editingPage.rotation + 90) % 360) as Rotation, crop: FULL, masks: [], strokes: [], edits: [] })}>⟳ {t('ai.rotate')}</button>
            <button className="btn" onClick={() => updatePage(editingPage.id, { crop: FULL })}>{t('ai.fullImage')}</button>
            <button className="btn" aria-pressed={!!detected} onClick={() => (detected ? setDetected(null) : showDetection(editingPage))}>{t('ai.detect.toggle')}</button>
          </div>
          {!detected && (
            <div className="row">
              <div className="segmented" role="group">
                <button aria-pressed={editMode === 'crop'} onClick={() => setEditMode('crop')}>{t('ai.mask.cropMode')}</button>
                <button aria-pressed={editMode === 'mask'} onClick={() => setEditMode('mask')}>
                  {t('ai.mask.maskMode')}{editingPage.masks.length ? `（${editingPage.masks.length}）` : ''}
                </button>
                {(['tab', 'staff'] as const).map((k) => {
                  const n = rows.filter((r) => r.kind === k).length
                  return (
                    <button key={k} aria-pressed={editMode === k} onClick={() => setEditMode(k)}>
                      {t(`ai.mark.${k}Mode`)}{n ? `（${n}）` : ''}
                    </button>
                  )
                })}
              </div>
              {editMode === 'mask' && editingPage.masks.length > 0 && (
                <button className="btn" onClick={() => updatePage(editingPage.id, { masks: [] })}>{t('ai.mask.clear')}</button>
              )}
              {(editMode === 'tab' || editMode === 'staff') && editingPage.strokes.length > 0 && (
                <>
                  <button className="btn" onClick={() => updatePage(editingPage.id, { strokes: editingPage.strokes.slice(0, -1) })}>{t('ai.mark.undo')}</button>
                  <button className="btn" onClick={() => updatePage(editingPage.id, { strokes: [] })}>{t('ai.mark.clear')}</button>
                </>
              )}
            </div>
          )}
          {detected ? (
            <>
              <p className="small" style={{ margin: 0 }}>{detected.tabs ? t('ai.detect.summary', detected) : detected.staves ? t('ai.detect.staffSummary', detected) : t('ai.detect.none')}</p>
              {editingPage.skipDetect && <p className="small warn" style={{ margin: 0 }}>{t('ai.skipDetect.previewNote')}</p>}
              <div className="row">
                <div className="segmented" role="group" aria-label={t('ai.edit.title')}>
                  {(['number', 'rest', 'bar', 'remove'] as const).map((k) => (
                    <button key={k} aria-pressed={editTool === k} onClick={() => setEditTool(editTool === k ? null : k)}>{t(`ai.edit.${k}`)}</button>
                  ))}
                </div>
                {editingPage.edits.length > 0 && (
                  <>
                    <button className="btn" onClick={() => addEdits(editingPage, editingPage.edits.slice(0, -1))}>{t('ai.edit.undo')}</button>
                    <button className="btn" onClick={() => addEdits(editingPage, [])}>{t('ai.edit.clear')}</button>
                  </>
                )}
              </div>
              <p className="small muted" style={{ margin: 0 }}>{editTool ? t(`ai.edit.${editTool}Hint`) : t('ai.edit.hint')}</p>
              <img
                className={`pdf-preview${editTool ? ' editing' : ''}`}
                src={detected.url}
                alt=""
                onClick={(e) => {
                  if (!editTool) return
                  const r = e.currentTarget.getBoundingClientRect()
                  const u = (e.clientX - r.left) / r.width
                  const v = (e.clientY - r.top) / r.height
                  // Back from the levelled, cropped image to the page the crop is taken from.
                  const read = { width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight } as HTMLCanvasElement
                  const q = turnStroke({ kind: 'tab', points: [{ x: u, y: v }] }, -detected.angle, read.width, read.height).points[0]
                  const { x: cx, y: cy, w: cw, h: ch } = editingPage.crop
                  addEdits(editingPage, [...editingPage.edits, { kind: editTool, x: cx + q.x * cw, y: cy + q.y * ch }])
                }}
              />
            </>
          ) : editMode === 'mask' ? (
            <>
              <p className="small muted" style={{ margin: 0 }}>{t('ai.mask.hint')}</p>
              <MaskBox source={working} masks={editingPage.masks} onChange={(masks) => updatePage(editingPage.id, { masks })} />
            </>
          ) : editMode === 'tab' || editMode === 'staff' ? (
            <>
              <p className="small muted" style={{ margin: 0 }}>{t(`ai.mark.${editMode}Hint`)}</p>
              <p className="small" style={{ margin: 0 }}>
                {editingPage.strokes.length
                  ? rows.length
                    ? t('ai.mark.found', { tab: rows.filter((r) => r.kind === 'tab').length, staff: rows.filter((r) => r.kind === 'staff').length })
                    : t('ai.mark.none')
                  : t('ai.mark.start')}
              </p>
              <BrushBox source={workingMasked ?? working} kind={editMode} strokes={editingPage.strokes} rows={rows} onAdd={(st) => updatePage(editingPage.id, { strokes: [...editingPage.strokes, st] })} />
            </>
          ) : (
            <CropBox source={workingMasked ?? working} crop={editingPage.crop} onChange={(crop) => updatePage(editingPage.id, { crop })} />
          )}
          <label className="field">
            <span>{t('ai.note.label')}</span>
            <textarea className="input" rows={3} placeholder={t('ai.note.placeholder')} value={editingPage.note} onChange={(e) => updatePage(editingPage.id, { note: e.target.value })} />
          </label>
          <label className="choice">
            <input type="checkbox" checked={editingPage.skipDetect} onChange={(e) => updatePage(editingPage.id, { skipDetect: e.target.checked })} />
            <span style={{ flex: 1 }}>
              <strong>{t('ai.skipDetect.label')}</strong>
              <br />
              <span className="small muted">{t('ai.skipDetect.hint')}</span>
            </span>
          </label>
          <div className="row">
            <span className="spacer" />
            <button className="btn btn-primary" onClick={() => (setEditing(null), setDetected(null), setEditMode('crop'), setNoTab(null), setStage('pick'))}>{t('ai.done')}</button>
          </div>
        </div>
      )}

      {stage === 'running' && (
        <div className="panel stack ai-running">
          <div className="spinner" aria-hidden="true" />
          <strong>
            {progress.total > 1 ? `${t('ai.progress', { n: progress.index + 1, total: progress.total })} · ` : ''}
            {t('ai.running', { seconds: progress.elapsed })}
          </strong>
          <p className="muted small" style={{ margin: 0 }}>{t('ai.runningHint')}</p>
          <div><button className="btn" onClick={() => abort.current?.abort()}>{t('common.cancel')}</button></div>
        </div>
      )}

      <SaveImagesDialog open={savingImages} onClose={() => setSavingImages(false)} onSave={saveImages} />

      {stage === 'review' && merged && (
        <Review
          result={merged}
          images={results.map((r) => r.url)}
          boundaries={results
            .filter((r) => r.recognition.notation !== 'unknown')
            .map((r) => r.recognition.measures.length)
            .reduce<number[]>((acc, n, i) => (i === 0 ? [n] : [...acc, acc[acc.length - 1] + n]), [])
            .slice(0, -1)}
          onRetry={() => (setResults([]), setStage('pick'))}
          onCreate={async (imported, sectionId) => {
            const now = Date.now()
            const imageIds: string[] = []
            for (const [i, r] of results.entries()) {
              const id = newId()
              imageIds.push(id)
              await db.assets.add({ id, kind: 'image', name: `${imported.title}-${i + 1}.jpg`, mime: 'image/jpeg', blob: r.blob, createdAt: now, updatedAt: now })
            }
            const id = await createSheet({ title: imported.title, type: imported.type, sectionId, instrument: imported.instrument, strings: imported.tuning.length, tuning: imported.tuning })
            await updateSheet(id, {
              content: imported.content,
              key: imported.key,
              timeSignature: imported.timeSignature,
              tempo: imported.tempo,
              sourceImageId: imageIds[0],
              sourceImageIds: imageIds,
            })
            try {
              localStorage.setItem('bepro.sheetMode', 'edit')
              localStorage.setItem('bepro.sourcePanel', 'side')
            } catch {
              /* storage unavailable */
            }
            toast(t('ai.created'))
            navigate(`/sheet/${id}`, { replace: true })
          }}
        />
      )}
    </div>
  )
}

/** Name and section for the picture sheet made from the chosen pictures. */
function SaveImagesDialog({ open, onClose, onSave }: { open: boolean; onClose: () => void; onSave: (title: string, sectionId: string | null) => Promise<void> }) {
  const { t } = useTranslation()
  const sections = useLiveQuery(() => db.sections.orderBy('order').toArray(), []) ?? []
  const [title, setTitle] = useState('')
  const [section, setSection] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      await onSave(title.trim() || t('common.untitled'), section || null)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      open={open}
      locked={busy}
      onClose={onClose}
      title={t('ai.saveImagesTitle')}
      actions={
        <>
          <button className="btn" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
          <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>{t('common.save')}</button>
        </>
      }
    >
      <label className="field">
        <span>{t('sheet.title')}</span>
        <input className="input" value={title} placeholder={t('sheet.titlePlaceholder')} autoFocus onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
      </label>
      <label className="field">
        <span>{t('sheet.section')}</span>
        <select className="select" value={section} onChange={(e) => setSection(e.target.value)}>
          <option value="">{t('nav.unsorted')}</option>
          {sections.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
      </label>
      <p className="muted small" style={{ margin: 0 }}>{t('ai.saveImagesNote')}</p>
    </Modal>
  )
}

function Review({ result, images, boundaries, onRetry, onCreate }: {
  result: Recognition
  images: string[] // object URLs of the cropped images, in order
  boundaries: number[] // bar indexes where images 2…n start
  onRetry: () => void
  onCreate: (s: ImportedSheet, sectionId: string | null) => Promise<void>
}) {
  const { t } = useTranslation()
  const sections = useLiveQuery(() => db.sections.orderBy('order').toArray(), []) ?? []
  const [section, setSection] = useState<string | null>(null)
  const [title, setTitle] = useState(result.title ?? '')
  const [key, setKey] = useState<string | null>(null)
  const [ts, setTs] = useState<string | null>(null)
  const [tuning, setTuning] = useState<TuningValue | null>(null)
  const [busy, setBusy] = useState(false)
  const [tidyOpen, setTidyOpen] = useState(false)
  // Tidied content, valid only for the conversion it was made from (changing key/tuning reconverts).
  const [tidied, setTidied] = useState<{ from: ImportedSheet['content']; content: ImportedSheet['content'] } | null>(null)

  const imported = useMemo(() => {
    // Overrides are applied to the transcription and converted again (numbered notation depends on the key).
    const r: Recognition = {
      ...result,
      ...(key ? { key } : {}),
      ...(ts ? { timeSignature: ts } : {}),
      ...(tuning ? { strings: tuning.tuning.length, tuning: [...tuning.tuning].reverse().map((m) => `${noteName(m)}${Math.floor(m / 12) - 1}`) } : {}),
    }
    const s = toImportedSheet(r, t('common.untitled'))
    return { ...s, title: title.trim() || s.title, ...(tuning ? { instrument: tuning.instrument } : {}) }
  }, [result, key, ts, tuning, title, t])
  const converted = imported
  const final: ImportedSheet = useMemo(
    () => (tidied && tidied.from === converted.content ? { ...converted, content: tidied.content } : converted),
    [tidied, converted],
  )

  // Warnings from the app's own checks arrive as "code:value".
  const warnings = final.warnings.map((w) => {
    const m = /^(unreadable|columns|tuplets|reflowed|lengthWrong|grace|uncertainString|chordAdded|unreadBoxes|emptyBoxes|shiftedBoxes|aiInserted|aiRhythm):(.*)$/.exec(w)
    if (!m) return w
    // "count:bars" — how many, and in which bars.
    if (m[1] === 'unreadBoxes' || m[1] === 'emptyBoxes' || m[1] === 'shiftedBoxes') {
      const [count, list] = m[2].split(/:(.*)/)
      return t(`ai.check.${m[1]}`, { count: Number(count), list })
    }
    if (m[1] === 'aiInserted') return t('ai.check.aiInserted', { list: m[2] })
    return m[1] === 'reflowed' || m[1] === 'lengthWrong' ? t(`ai.check.${m[1]}`, { list: m[2] }) : t(m[1] === 'unreadable' ? 'ai.unreadable' : `ai.check.${m[1]}`, { count: Number(m[2]) })
  })
  const tex = useMemo(() => {
    if (isTabContent(final.content)) return tabToAlphaTex(final.content, { title: final.title, tempo: final.tempo, tuning: final.tuning, timeSignature: final.timeSignature })
    if (isMelodyContent(final.content) && final.type === 'staff')
      return melodyToAlphaTex(final.content, { title: final.title, tempo: final.tempo, timeSignature: final.timeSignature, key: final.key, clef: final.instrument === 'bass' ? 'bass' : final.instrument === 'ukulele' ? 'treble' : 'treble8' })
    return null
  }, [final])
  const measures = 'measures' in final.content ? final.content.measures.length : 0
  const noop = () => {}

  return (
    <div className="review-grid">
      <section className="panel review-image">
        <h2>{t('ai.original')}{images.length > 1 ? `（${images.length}）` : ''}</h2>
        <div className="review-images">
          {images.map((u, i) => <img key={u} src={u} alt={`${t('ai.original')} ${i + 1}`} />)}
        </div>
      </section>
      <section className="stack">
        <div className="panel stack">
          <h2 style={{ margin: 0 }}>{t('ai.result')}</h2>
          <p className="small" style={{ margin: 0 }}>
            {t('ai.detected', { type: t(`sheetType.${final.type}`) })}
            {measures ? ` · ${t('ai.measures', { count: measures })}` : ''}
          </p>
          {warnings.length > 0 && (
            <ul className="ai-warnings">
              {warnings.map((w, i) => <li key={i}>{w}</li>)}
            </ul>
          )}
          <label className="field">
            <span>{t('sheet.title')}</span>
            <input className="input" value={title} placeholder={final.title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          {final.type !== 'chord' && (
            <TuningPicker value={tuning ?? { instrument: final.instrument, tuning: final.tuning }} onChange={setTuning} />
          )}
          <div className="field-row">
            <label className="field">
              <span>{t('sheet.key')}</span>
              <select className="select" value={final.key} onChange={(e) => setKey(e.target.value)}>
                {KEYS.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </label>
            {final.type !== 'chord' && (
              <label className="field">
                <span>{t('sheet.timeSignature')}</span>
                <select className="select" value={final.timeSignature.join('/')} onChange={(e) => setTs(e.target.value)}>
                  {TIME_SIGNATURES.map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
              </label>
            )}
            <label className="field">
              <span>{t('sheet.section')}</span>
              <select className="select" value={section ?? ''} onChange={(e) => setSection(e.target.value || null)}>
                <option value="">{t('nav.unsorted')}</option>
                {sections.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          </div>
          <div className="tidy-callout">
            <span className="small">{tidied && tidied.from === converted.content ? t('tidy.applied') : t('tidy.reviewHint')}</span>
            <button className="btn" onClick={() => setTidyOpen(true)}>{t('tidy.button')}</button>
          </div>
          <p className="muted small" style={{ margin: 0 }}>{t('ai.reviewHint')}</p>
          <div className="row">
            <button className="btn" onClick={onRetry} disabled={busy}>{t('ai.retry')}</button>
            <span className="spacer" />
            <button className="btn btn-primary" disabled={busy} onClick={() => (setBusy(true), void onCreate(final, section).finally(() => setBusy(false)))}>
              {t('ai.create')}
            </button>
          </div>
        </div>
        {tex ? (
          <ScoreView key={tex} tex={tex} visible profile={final.type === 'tab' ? 'tab' : 'score'} range={[0, 0]} onMeasureClick={noop} onApi={noop} onBeat={noop} onStatus={noop} />
        ) : isMelodyContent(final.content) ? (
          <JianpuView content={final.content} base={numberedBase(final.tuning, final.key)} keyName={final.key} timeSignature={final.timeSignature} tempo={final.tempo} title={final.title} range={[0, 0]} playing={null} onMeasureClick={noop} />
        ) : isChordChartContent(final.content) ? (
          <ChartPreview
            text={final.content.text}
            active={null}
            onChord={noop}
            large={false}
            header={
              <div className="chart-status">
                <span className="chip-static">{t('chart.writtenKey', { key: final.key })}</span>
                {final.content.meta?.originalKey && <span className="chip-static">{t('chart.songKey', { key: final.content.meta.originalKey })}</span>}
                {final.content.capo ? (
                  <span className="chip-static on">{t('chart.capoInfo', { capo: final.content.capo, shape: final.key, sound: transposeKey(final.key, final.content.capo) })}</span>
                ) : null}
              </div>
            }
          />
        ) : null}
      </section>
      {isChordChartContent(final.content) ? (
        <ChartTidyDialog open={tidyOpen} onClose={() => setTidyOpen(false)} chart={final.content} onApply={(c) => setTidied({ from: converted.content, content: c })} />
      ) : (
        <TidyDialog
          open={tidyOpen}
          onClose={() => setTidyOpen(false)}
          content={final.content}
          timeSignature={final.timeSignature}
          overlaps={tidied ? undefined : boundaries}
          overlapsOnly
          onApply={(c) => setTidied({ from: converted.content, content: c })}
        />
      )}
    </div>
  )
}
