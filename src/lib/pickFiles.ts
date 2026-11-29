/**
 * Opens the file picker (or, with `capture`, the camera). The input is kept in the page until a
 * choice is made: an input that is not in the page can be thrown away while the picker is open,
 * and the chosen files are then lost (most often on iPhone, right after leaving a heavy page).
 */
export function pickFiles(opts: { accept: string; multiple: boolean; capture?: boolean }, onFiles: (files: File[]) => void) {
  // Only one picker is open at a time: inputs left behind by a cancel that sent no event go now.
  document.querySelectorAll('input[data-file-picker]').forEach((el) => el.remove())
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = opts.accept
  input.multiple = opts.multiple
  if (opts.capture) input.setAttribute('capture', 'environment')
  input.dataset.filePicker = ''
  input.style.display = 'none'
  document.body.append(input)
  input.onchange = () => {
    const files = [...(input.files ?? [])]
    input.remove()
    if (files.length) onFiles(files)
  }
  input.oncancel = () => input.remove()
  input.click()
}

/** Opens the file picker for images and PDFs (several at once). */
export function pickSheetFiles(onFiles: (files: File[]) => void) {
  pickFiles({ accept: 'image/*,application/pdf', multiple: true }, onFiles)
}

/** iPhone and iPad (iPads report themselves as a Mac with a touch screen). */
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

/**
 * Opens the file picker for one Guitar Pro / MusicXML file.
 * iOS greys out files whose extension it doesn't know (.gp, .gp5, .gpx…) when a filter is set, so there
 * every file can be chosen and a wrong one is caught when it's read.
 */
export function pickScoreFile(accept: string[], onFile: (file: File) => void) {
  const input = document.createElement('input')
  input.type = 'file'
  if (!isIOS()) input.accept = accept.join(',')
  // Kept in the page until a file is chosen: iOS can drop the change event of a detached input.
  input.style.display = 'none'
  document.body.append(input)
  input.onchange = () => {
    const file = input.files?.[0]
    input.remove()
    if (file) onFile(file)
  }
  input.click()
}
