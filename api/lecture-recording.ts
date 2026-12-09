import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createUserClient } from './lib/run-grade-quiz.ts'

const MAX_AUDIO_BYTES = 15 * 1024 * 1024

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type')

  if (req.method === 'OPTIONS') return res.status(204).end()
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const apiKey = process.env.GROQ_API_KEY
  if (!apiKey) {
    return res.status(503).json({
      configured: false,
      error: 'AI not configured. Set GROQ_API_KEY in server environment.',
    })
  }

  const auth = req.headers.authorization
  if (!auth?.startsWith('Bearer ')) return res.status(401).json({ error: 'Sign in required' })

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY
  if (!supabaseUrl || !supabaseAnonKey) {
    return res.status(503).json({ error: 'Supabase authentication is not configured on the server' })
  }

  const supabase = createUserClient(supabaseUrl, supabaseAnonKey, auth)
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return res.status(401).json({ error: 'Unauthorized' })

  const body = req.body as { audio?: string; mimeType?: string; targetLanguage?: string } | undefined
  if (!body?.audio) return res.status(400).json({ error: 'audio is required' })

  let audio: Buffer
  try {
    audio = Buffer.from(body.audio, 'base64')
  } catch {
    return res.status(400).json({ error: 'audio must be base64 encoded' })
  }
  if (audio.length < 1_000) return res.status(400).json({ error: 'Recording is too short' })
  if (audio.length > MAX_AUDIO_BYTES) return res.status(413).json({ error: 'Recording is too large' })

  const mimeType = body.mimeType?.startsWith('audio/') ? body.mimeType : 'audio/webm'
  const extension = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('mpeg') ? 'mp3' : mimeType.includes('ogg') ? 'ogg' : mimeType.includes('wav') ? 'wav' : 'webm'
  const endpoint =
    body.targetLanguage?.toLowerCase() === 'english'
      ? 'https://api.groq.com/openai/v1/audio/translations'
      : 'https://api.groq.com/openai/v1/audio/transcriptions'

  try {
    const form = new FormData()
    form.append('file', new Blob([audio], { type: mimeType }), `lecture.${extension}`)
    form.append('model', 'whisper-large-v3')
    form.append('response_format', 'text')

    const transcriptionRes = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    })
    if (!transcriptionRes.ok) {
      const detail = (await transcriptionRes.text()).slice(0, 300)
      console.error('Groq transcription error', transcriptionRes.status, detail)
      return res.status(502).json({ error: 'Transcription provider error', detail })
    }

    const text = await transcriptionRes.text()
    const transcript = text.trim()
    if (!transcript) return res.status(422).json({ error: 'No speech was detected' })
    return res.status(200).json({ text: transcript })
  } catch (e) {
    console.error(e)
    return res.status(500).json({ error: 'Recording transcription failed' })
  }
}
