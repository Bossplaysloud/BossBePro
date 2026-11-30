import { describe, expect, it } from 'vitest'
import { detectTab, type Gray } from './tabDetect'

/** A white page with a 6-line TAB, bar lines and "digits" (small dark blocks with a hole). */
function page(opts: { hideLine?: number; digits: [number, number][]; between?: number; stems?: { x: number; from: number; beamTo?: number; beams?: number }[] }): Gray {
  const width = 800
  const height = 300
  const data = new Uint8Array(width * height).fill(255)
  const set = (x: number, y: number, v = 60) => (data[y * width + x] = v)
  const lines = [60, 84, 108, 132, 156, 180]
  lines.forEach((y, i) => {
    if (i === opts.hideLine) return
    for (let x = 40; x < 760; x++) set(x, y, 150)
  })
  for (const bx of [40, 400, 759]) for (let y = 60; y <= 180; y++) set(bx, y, 60)
  // Each digit: a 12×18 block with a white hole, centred on its string's line, white around it.
  for (const [x, string] of opts.digits) {
    const cy = lines[string - 1]
    for (let y = cy - 12; y <= cy + 12; y++) for (let xx = x - 9; xx <= x + 9; xx++) set(xx, y, 255)
    for (let y = cy - 9; y <= cy + 9; y++) for (let xx = x - 6; xx <= x + 6; xx++) set(xx, y, Math.abs(y - cy) < 4 && Math.abs(xx - x) < 3 ? 255 : 40)
  }
  // Rhythm under the TAB: stems down to y = 240, beams at their feet.
  for (const st of opts.stems ?? []) {
    for (let y = st.from; y <= 240; y++) for (let d = 0; d <= 1; d++) set(st.x + d, y, 30)
    for (let k = 0; k < (st.beams ?? 0); k++) for (let y = 236 - k * 7; y <= 240 - k * 7; y++) for (let x = st.x; x <= (st.beamTo ?? st.x); x++) set(x, y, 30)
  }
  // A digit drawn halfway between strings 3 and 4.
  if (opts.between) {
    const cy = 120
    const x = opts.between
    for (let y = cy - 12; y <= cy + 12; y++) for (let xx = x - 9; xx <= x + 9; xx++) set(xx, y, 255)
    for (let y = cy - 9; y <= cy + 9; y++) for (let xx = x - 6; xx <= x + 6; xx++) set(xx, y, Math.abs(y - cy) < 4 && Math.abs(xx - x) < 3 ? 255 : 40)
  }
  return { width, height, data }
}

describe('TAB detection', () => {
  const digits: [number, number][] = [[120, 2], [120, 3], [120, 4], [120, 6], [200, 6], [280, 1], [480, 5], [560, 2], [560, 5]]

  it('finds the lines, bar lines, and each number with its string, column and measure', () => {
    const d = detectTab(page({ digits }))
    const tab = d.staves.find((s) => s.kind === 'tab')!
    expect(tab.lines.map(Math.round)).toEqual([60, 84, 108, 132, 156, 180])
    expect(tab.barLines.map(Math.round)).toEqual([40, 400, 759])
    expect(tab.columns).toHaveLength(5)
    expect(tab.numbers.map((n) => `${n.measure}:${n.column}:${n.string}`)).toEqual(['1:0:2', '1:0:3', '1:0:4', '1:0:6', '1:1:6', '1:2:1', '2:3:5', '2:4:2', '2:4:5'])
  })

  it('confirms strings beside each number and flags one between two lines', () => {
    const tab = detectTab(page({ digits, between: 640 })).staves.find((s) => s.kind === 'tab')!
    expect(tab.numbers.filter((n) => n.uncertain).map((n) => Math.round((n.box.x0 + n.box.x1) / 2))).toEqual([640])
  })

  it('reads the rhythm printed under the TAB: stems, beams, and stems crossing the TAB are not bar lines', () => {
    const tab = detectTab(
      page({
        digits: [[120, 1], [200, 6], [280, 3], [330, 3]],
        stems: [{ x: 120, from: 72 }, { x: 200, from: 192 }, { x: 280, from: 120, beamTo: 330, beams: 1 }, { x: 330, from: 120, beams: 1, beamTo: 280 }],
      }),
    ).staves.find((s) => s.kind === 'tab')!
    expect(tab.barLines.map(Math.round)).toEqual([40, 400, 759])
    expect(tab.rhythm?.map((r) => r && r.duration)).toEqual([4, 4, 8, 8])
  })

  it('fills in a line hidden by digits', () => {
    const tab = detectTab(page({ digits, hideLine: 3 })).staves.find((s) => s.kind === 'tab')!
    expect(tab.lines).toHaveLength(6)
    expect(tab.numbers.find((n) => n.column === 0 && n.string === 4)).toBeTruthy()
  })
})

describe('tuplet bracket numbers', () => {
  const GLYPHS: Record<number, string[]> = {
    3: [' ######  ', '##    ## ', '      ## ', '      ## ', '     ##  ', '  ####   ', '     ##  ', '      ## ', '      ## ', '      ## ', '##    ## ', ' ######  ', '         '],
    5: ['######## ', '##       ', '##       ', '##       ', '######   ', '     ##  ', '      ## ', '      ## ', '      ## ', '##    ## ', ' ######  ', '         ', '         '],
    6: ['  #####  ', ' ##      ', '##       ', '##       ', '##       ', '## ####  ', '###   ## ', '##     ##', '##     ##', '##     ##', ' ##   ## ', '  #####  ', '         '],
  }
  /** A five-line staff (spacing 12) with "⌐— n —¬" brackets above it. */
  function staffPage(numbers: number[]): Gray {
    const width = 800
    const height = 300
    const data = new Uint8Array(width * height).fill(255)
    const set = (x: number, y: number, v = 40) => (data[y * width + x] = v)
    const lines = [150, 162, 174, 186, 198]
    for (const y of lines) for (let x = 40; x < 760; x++) set(x, y, 60)
    for (const bx of [40, 759]) for (let y = 150; y <= 198; y++) set(bx, y, 40)
    numbers.forEach((n, i) => {
      const cx = 160 + i * 200
      const top = 112
      GLYPHS[n].forEach((row, r) => [...row].forEach((c, k) => c === '#' && set(cx - 4 + k, top + r)))
      const cy = top + 6
      for (let x = cx - 50; x <= cx - 8; x++) set(x, cy)
      for (let x = cx + 8; x <= cx + 50; x++) set(x, cy)
      for (let y = cy; y <= cy + 8; y++) (set(cx - 50, y), set(cx + 50, y))
    })
    return { width, height, data }
  }

  it('reads the number on a bracket under the TAB rhythm (the digit wins over the stem count)', () => {
    // Six beamed eighths in measure 2, under a bracket marked "3" (two triplets written as one bracket).
    const xs = [440, 490, 540, 590, 640, 690]
    const g = page({ digits: xs.map((x) => [x, 3] as [number, number]), stems: xs.map((x) => ({ x, from: 120, beams: 1, beamTo: x === 690 ? 690 : x + 50 })) })
    const set = (x: number, y: number) => (g.data[y * g.width + x] = 30)
    const cy = 262
    for (let x = 430; x <= 545; x++) set(x, cy)
    for (let x = 585; x <= 700; x++) set(x, cy)
    GLYPHS[3].forEach((row, r) => [...row].forEach((c, k) => c === '#' && [0, 1].forEach((dx) => [0, 1].forEach((dy) => set(556 + k * 2 + dx, cy - 12 + r * 2 + dy)))))
    const tab = detectTab(g).staves.find((s) => s.kind === 'tab')!
    expect(tab.rhythm?.map((r) => r && [r.duration, r.tuplet ?? 0])).toEqual(xs.map(() => [8, 3]))
  })

  it('reads 3, 5 and 6 on the brackets', () => {
    const staff = detectTab(staffPage([3, 6, 5])).staves.find((s) => s.kind === 'staff')!
    expect(staff.tuplets).toHaveLength(3)
    expect(staff.tupletNumbers).toEqual([3, 6, 5])
  })
})

describe('the TAB letters and the time signature at the start of a line', () => {
  /** A 6-line TAB (spacing 20) with a row of beams two spacings under it, optionally with "T A B" and 4/4 at its start. */
  function sheet(opts: { letters?: boolean; timeSig?: boolean; fadeTop?: boolean }): Gray {
    const width = 900
    const height = 400
    const data = new Uint8Array(width * height).fill(255)
    const fill = (x0: number, y0: number, x1: number, y1: number, v = 30) => {
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) data[y * width + x] = v
    }
    const lines = [100, 120, 140, 160, 180, 200]
    lines.forEach((y, i) => {
      for (let x = 40; x < 860; x++) if (!(i === 0 && opts.fadeTop && x % 10 < 5)) data[y * width + x] = i === 0 && opts.fadeTop ? 190 : 60
    })
    for (const bx of [40, 450, 859]) fill(bx, 100, bx + 1, 200)
    // Beams under the TAB: short thick bars along one row, two spacings below the last line.
    for (let x = 140; x < 820; x += 60) fill(x, 238, x + 40, 242)
    // Fret numbers with stems down to the beams.
    for (let x = 140; x < 820; x += 30) {
      if (x > 430 && x < 470) continue
      fill(x - 5, 113, x + 5, 127)
      fill(x, 205, x + 1, 240)
    }
    if (opts.letters) for (const y of [112, 137, 162]) fill(55, y, 68, y + 20) // T, A, B
    if (opts.timeSig) {
      fill(80, 102, 96, 146) // 4
      fill(80, 154, 96, 198) // 4
    }
    return { width, height, data }
  }
  const linesOf = (g: Gray) => detectTab(g).staves.filter((s) => s.kind === 'tab').map((s) => s.lines.length)

  it('takes the row of beams as two more lines when nothing marks the staff (as before)', () => {
    expect(linesOf(sheet({}))).toEqual([8])
  })
  it('keeps six lines when the TAB letters show where the staff is', () => {
    expect(linesOf(sheet({ letters: true }))).toEqual([6])
  })
  it('keeps six lines when the time signature shows the middle of the staff', () => {
    expect(linesOf(sheet({ timeSig: true }))).toEqual([6])
  })
  it('finds a faint, broken top line the letters need', () => {
    const d = detectTab(sheet({ letters: true, timeSig: true, fadeTop: true }))
    expect(d.staves.filter((s) => s.kind === 'tab').map((s) => [s.lines.length, Math.round(s.lines[0])])).toEqual([[6, 100]])
  })
})

describe('telling TAB from staff by what is on the lines', () => {
  const DIGITS: Record<number, string[]> = {
    3: [' ######  ', '##    ## ', '      ## ', '      ## ', '     ##  ', '  ####   ', '     ##  ', '      ## ', '      ## ', '      ## ', '##    ## ', ' ######  '],
    5: ['######## ', '##       ', '##       ', '##       ', '######   ', '     ##  ', '      ## ', '      ## ', '      ## ', '##    ## ', ' ######  ', '         '],
    7: ['######## ', '      ## ', '     ##  ', '     ##  ', '    ##   ', '    ##   ', '   ##    ', '   ##    ', '  ##     ', '  ##     ', '  ##     ', '         '],
  }
  /** Five lines (spacing 20) with either fret numbers on the lines (a 5-string bass TAB) or note heads on stems. */
  function fiveLines(what: 'numbers' | 'notes'): Gray {
    const width = 900
    const height = 300
    const data = new Uint8Array(width * height).fill(255)
    const set = (x: number, y: number, v = 30) => (data[y * width + x] = v)
    const lines = [100, 120, 140, 160, 180]
    for (const y of lines) for (let x = 40; x < 860; x++) set(x, y, 60)
    for (const bx of [40, 450, 859]) for (let y = 100; y <= 180; y++) set(bx, y, 40)
    for (let i = 0; i < 12; i++) {
      const cx = 80 + i * 60 + (i >= 6 ? 30 : 0)
      const line = lines[i % 5]
      if (what === 'numbers') {
        // A TAB number: the line is broken around it, the digit sits on the line.
        for (let y = line - 9; y <= line + 9; y++) for (let x = cx - 8; x <= cx + 8; x++) data[y * width + x] = 255
        const d = DIGITS[[3, 5, 7][i % 3]]
        d.forEach((row, r) => [...row].forEach((c, k) => c === '#' && set(cx - 4 + k, line - 6 + r)))
      } else {
        // A filled note head (an oval a spacing wide) with a stem going up from its right side.
        const cy = line - (i % 2 ? 10 : 0)
        for (let y = -8; y <= 8; y++) for (let x = -12; x <= 12; x++) if ((x / 12) ** 2 + (y / 8) ** 2 <= 1) set(cx + x, cy + y, 20)
        for (let y = cy - 62; y <= cy; y++) {
          set(cx + 11, y, 20)
          set(cx + 12, y, 20)
        }
      }
    }
    return { width, height, data }
  }

  it('takes five lines with numbers on them as TAB (a 5-string bass), not as a staff', () => {
    expect(detectTab(fiveLines('numbers')).staves.map((s) => [s.kind, s.lines.length])).toEqual([['tab', 5]])
  })
  it('keeps five lines with note heads on stems a staff', () => {
    expect(detectTab(fiveLines('notes')).staves.map((s) => [s.kind, s.lines.length])).toEqual([['staff', 5]])
  })
})

describe('chords printed large, and strum arrows', () => {
  /**
   * A 6-line TAB (spacing 24) with digits 26 px tall (taller than the spacing: neighbours on
   * stacked strings touch), and a down-strum arrow through the chord's strings.
   */
  function chordPage(opts: { chord: number[]; arrow?: boolean; measure?: boolean; split?: boolean; barArrow?: boolean; singles: [number, number][] }): Gray {
    const width = 800
    const height = 300
    const data = new Uint8Array(width * height).fill(255)
    const set = (x: number, y: number, v = 40) => (data[y * width + x] = v)
    const lines = [60, 84, 108, 132, 156, 180]
    for (const y of lines) for (let x = 40; x < 760; x++) set(x, y, 150)
    for (const bx of [40, 759]) for (let y = 60; y <= 180; y++) set(bx, y, 60)
    const digit = (x: number, string: number) => {
      const cy = lines[string - 1]
      for (let y = cy - 13; y <= cy + 12; y++) for (let xx = x - 6; xx <= x + 6; xx++) set(xx, y, Math.abs(y - cy) < 5 && Math.abs(xx - x) < 3 ? 255 : 40)
    }
    for (const string of opts.chord) digit(300, string)
    for (const [x, string] of opts.singles) digit(x, string)
    // A number on the top line whose only stroke across the line lies on it: erasing the line cuts it
    // into an upper and a lower half, together taller than the line spacing.
    if (opts.split) {
      for (let y = 46; y <= 58; y++) for (let x = 614; x <= 626; x++) set(x, y)
      for (let y = 62; y <= 74; y++) for (let x = 614; x <= 626; x++) set(x, y)
      for (let y = 59; y <= 61; y++) for (let x = 614; x <= 626; x++) set(x, y)
    }
    // An up-strum arrow from the bottom line to above the top line, its head above the TAB.
    if (opts.barArrow) {
      for (let y = 36; y <= 180; y++) for (let x = 360; x <= 361; x++) set(x, y)
      for (let y = 30; y <= 44; y++) {
        const half = Math.round(((y - 30) / 14) * 4)
        for (let x = 360 - half; x <= 361 + half; x++) set(x, y)
      }
    }
    // A measure number printed just above the top line: only its lower part reaches the TAB's band.
    if (opts.measure) for (let y = 26; y <= 50; y++) for (let x = 440; x <= 452; x++) set(x, y, Math.abs(y - 38) < 5 && Math.abs(x - 446) < 3 ? 255 : 40)
    if (opts.arrow) {
      // Shaft from above the TAB down to y 150, head: a solid triangle pointing down, tip at y 150.
      for (let y = 30; y <= 150; y++) for (let x = 270; x <= 271; x++) set(x, y)
      for (let y = 134; y <= 150; y++) {
        const half = Math.round(((150 - y) / 16) * 7)
        for (let x = 270 - half; x <= 271 + half; x++) set(x, y)
      }
    }
    return { width, height, data }
  }
  const singles: [number, number][] = [[120, 2], [180, 5], [420, 3], [500, 1], [580, 6], [660, 4]]
  const chordAt = (g: Gray) => {
    const tab = detectTab(g).staves.find((s) => s.kind === 'tab')!
    const col = tab.columns.findIndex((x) => Math.abs(x - 300) < 8)
    return { tab, strings: tab.numbers.filter((n) => n.column === col && !n.stroke).map((n) => n.string) }
  }

  it('gives each string of a chord its own box when the stacked numbers touch', () => {
    expect(chordAt(chordPage({ chord: [1, 2, 3], singles })).strings).toEqual([1, 2, 3])
    expect(chordAt(chordPage({ chord: [3, 4], singles })).strings).toEqual([3, 4])
  })

  it('finds a strum arrow and its direction, and boxes no number for it', () => {
    const { tab, strings } = chordAt(chordPage({ chord: [1, 2, 3, 4], arrow: true, singles }))
    expect(strings).toEqual([1, 2, 3, 4])
    expect(tab.strums?.map((a) => [Math.round(a.x), a.dir])).toEqual([[271, 'down']])
    expect(tab.numbers.filter((n) => Math.abs((n.box.x0 + n.box.x1) / 2 - 271) < 12)).toEqual([])
  })

  it('boxes no measure number printed above the TAB, and keeps the numbers on the top line', () => {
    const { tab } = chordAt(chordPage({ chord: [1, 2, 3], measure: true, singles }))
    expect(tab.numbers.filter((n) => Math.abs((n.box.x0 + n.box.x1) / 2 - 446) < 12)).toEqual([])
    expect(tab.numbers.some((n) => n.string === 1 && Math.abs((n.box.x0 + n.box.x1) / 2 - 500) < 4)).toBe(true)
  })

  it('joins a number cut in two by the line it sits on, even when it is taller than the spacing', () => {
    const { tab } = chordAt(chordPage({ chord: [1, 2, 3], split: true, singles }))
    const at = tab.numbers.filter((n) => Math.abs((n.box.x0 + n.box.x1) / 2 - 620) < 8)
    expect(at.map((n) => [n.string, n.box.y0, n.box.y1, !!n.small])).toEqual([[1, 46, 74, false]])
  })

  it('takes an arrow running past the top line for a strum, not a bar line with its number', () => {
    const { tab, strings } = chordAt(chordPage({ chord: [1, 2, 3], barArrow: true, singles }))
    expect(tab.barLines.some((b) => Math.abs(b - 360) < 5)).toBe(false)
    expect(tab.strums?.map((a) => [Math.round(a.x), a.dir])).toEqual([[361, 'up']])
    expect(strings).toEqual([1, 2, 3])
  })

  it('takes no arrow where there is none', () => {
    expect(chordAt(chordPage({ chord: [1, 2, 3], singles })).tab.strums).toBeUndefined()
  })
})
