import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_PAGES = 80
const MAX_TEXT_CHARACTERS = 120_000
const MAX_PREVIEWS = 4
const MAX_PREVIEW_WIDTH = 900

export interface PdfPagePreview {
  page: number
  imageUrl: string
}

export interface ParsedStudyPdf {
  fileName: string
  pageCount: number | null
  text: string
  previews: PdfPagePreview[]
  format: string
}

export async function readStudyPdf(file: File): Promise<ParsedStudyPdf> {
  const name = file.name.toLowerCase()
  const extension = name.split('.').pop() ?? ''
  const supported = new Set(['pdf', 'txt', 'md', 'csv', 'json', 'docx', 'rtf', 'html', 'htm'])
  if (!supported.has(extension)) {
    throw new Error('Unsupported file type. Choose PDF, DOCX, TXT, MD, CSV, JSON, RTF, or HTML.')
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`This file is larger than 20 MB. Choose a smaller ${extension.toUpperCase()} file.`)
  }
  if (file.size === 0) {
    throw new Error('This file is empty.')
  }

  if (extension === 'txt' || extension === 'md' || extension === 'csv' || extension === 'json' || extension === 'rtf' || extension === 'html' || extension === 'htm') {
    const text = await file.text()
    const cleaned = extension === 'rtf'
      ? text
          .replace(/\\par[d]?/gi, '\n')
          .replace(/\\'[0-9a-f]{2}/gi, '')
          .replace(/[{}]/g, '')
          .replace(/\\[a-z]+\d* ?/gi, '')
      : extension === 'html' || extension === 'htm'
        ? text.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim()
        : text
    return validateTextFile(file.name, cleaned, extension)
  }

  if (extension === 'docx') {
    try {
      const mammoth = await import('mammoth')
      const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })
      return validateTextFile(file.name, result.value, 'DOCX')
    } catch {
      throw new Error('Could not read this DOCX file. It may be damaged or password-protected. Save it as PDF or TXT and try again.')
    }
  }

  if (extension !== 'pdf') {
    throw new Error('Choose a PDF or another supported text/document format.')
  }

  return readPdfFile(file)
}

function validateTextFile(fileName: string, text: string, format: string): ParsedStudyPdf {
  const cleaned = text.trim()
  if (!cleaned) {
    throw new Error(`No readable text was found in ${format}.`)
  }
  if (cleaned.length > MAX_TEXT_CHARACTERS) {
    throw new Error(`This ${format} contains more than ${MAX_TEXT_CHARACTERS.toLocaleString()} characters. Split it into smaller files to study it.`)
  }
  return { fileName, pageCount: null, text: cleaned, previews: [], format }
}

async function readPdfFile(file: File): Promise<ParsedStudyPdf> {
  const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist')
  GlobalWorkerOptions.workerSrc = pdfWorkerUrl
  let loadingTask
  try {
    loadingTask = getDocument({ data: await file.arrayBuffer(), useSystemFonts: true })
  } catch (error) {
    throw readablePdfError(error)
  }

  let document
  try {
    document = await loadingTask.promise
  } catch (error) {
    await loadingTask.destroy().catch(() => undefined)
    throw readablePdfError(error)
  }
  try {
    if (document.numPages > MAX_PAGES) {
      throw new Error(`This PDF has ${document.numPages} pages. The current limit is ${MAX_PAGES} pages.`)
    }

    const textPages: string[] = []
    const previews: PdfPagePreview[] = []
    let characterCount = 0

    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber)
      const content = await page.getTextContent()
      const pageText = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .filter(Boolean)
        .join(' ')
        .trim()

      if (pageText) {
        characterCount += pageText.length
        if (characterCount > MAX_TEXT_CHARACTERS) {
          throw new Error(
            `This PDF contains more than ${MAX_TEXT_CHARACTERS.toLocaleString()} characters of text. Split it into smaller files to study it.`,
          )
        }
        textPages.push(`[Page ${pageNumber}]\n${pageText}`)
      }

      if (pageNumber <= MAX_PREVIEWS) {
        const baseViewport = page.getViewport({ scale: 1 })
        const scale = Math.min(1.25, MAX_PREVIEW_WIDTH / baseViewport.width)
        const viewport = page.getViewport({ scale })
        const canvas = window.document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        const context = canvas.getContext('2d')
        if (!context) throw new Error('Could not render a preview of this PDF page.')
        await page.render({ canvas, canvasContext: context, viewport }).promise
        previews.push({ page: pageNumber, imageUrl: canvas.toDataURL('image/jpeg', 0.78) })
        canvas.width = 0
        canvas.height = 0
      }
    }

    return {
      fileName: file.name,
      pageCount: document.numPages,
      text: textPages.join('\n\n'),
      previews,
      format: 'PDF',
    }
  } finally {
    await loadingTask.destroy()
  }
}

function readablePdfError(error: unknown): Error {
  const message = error instanceof Error ? error.message : ''
  if (/password/i.test(message)) {
    return new Error('This PDF is password-protected. Remove the password or upload an unlocked copy.')
  }
  if (/invalid|not.*pdf|format/i.test(message)) {
    return new Error('This file is not a valid PDF. Re-export or resave it, then try again.')
  }
  return new Error(
    'The PDF could not be read by the browser. Check file permissions, avoid a downloaded temporary copy, or save/export it as a new PDF and try again.',
  )
}
