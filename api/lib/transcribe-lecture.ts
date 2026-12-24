import type { SupabaseClient } from '@supabase/supabase-js'

const MAX_AUDIO_BYTES = 15 * 1024 * 1024

export class LectureTranscriptionError extends Error {
  readonly statusCode: number

  constructor(message: string, statusCode: number) {
    super(message)
    this.statusCode = statusCode
  }
}

export async function transcribeLectureRecording(input: {
  supabase: SupabaseClient
  apiKey: string
  userId: string
  storagePath: string
  mimeType?: string
  targetLanguage?: string
}): Promise<string> {
  const { supabase, apiKey, userId, storagePath } = input
  const pathParts = storagePath.split('/')
  if (
    pathParts.length !== 3 ||
    pathParts[0] !== userId ||
    pathParts[1] !== 'lecture-recordings' ||
    pathParts.some((part) => !part || part === '.' || part === '..')
  ) {
    throw new LectureTranscriptionError('Invalid recording storage path', 400)
  }

  const { data: audioFile, error: downloadError } = await supabase.storage
    .from('learning-resources')
    .download(storagePath)
  if (downloadError || !audioFile) {
    throw new LectureTranscriptionError(
      `Could not read the uploaded recording${downloadError ? `: ${downloadError.message}` : ''}`,
      422,
    )
  }

  const audio = Buffer.from(await audioFile.arrayBuffer())
  if (audio.length < 1_000) throw new LectureTranscriptionError('Recording is too short', 400)
  if (audio.length > MAX_AUDIO_BYTES) throw new LectureTranscriptionError('Recording is too large', 413)

  const mimeType = input.mimeType?.startsWith('audio/') ? input.mimeType : 'audio/webm'
  const extension = mimeType.includes('mp4')
    ? 'm4a'
    : mimeType.includes('mpeg')
      ? 'mp3'
      : mimeType.includes('ogg')
        ? 'ogg'
        : mimeType.includes('wav')
          ? 'wav'
          : 'webm'
  const endpoint =
    input.targetLanguage?.toLowerCase() === 'english'
      ? 'https://api.groq.com/openai/v1/audio/translations'
      : 'https://api.groq.com/openai/v1/audio/transcriptions'

  const form = new FormData()
  form.append('file', new Blob([audio], { type: mimeType }), `lecture.${extension}`)
  form.append('model', 'whisper-large-v3')
  form.append('response_format', 'text')

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  })
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300)
    console.error('Groq transcription error', response.status, detail)
    throw new LectureTranscriptionError(
      `Transcription provider error (${response.status}): ${detail}`,
      502,
    )
  }

  const transcript = (await response.text()).trim()
  if (!transcript) throw new LectureTranscriptionError('No speech was detected', 422)
  return transcript
}
