import type { VercelRequest, VercelResponse } from '@vercel/node'
import { createUserClient } from './lib/run-grade-quiz.ts'
import {
  LectureTranscriptionError,
  transcribeLectureRecording,
} from './lib/transcribe-lecture.ts'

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

  const body = req.body as {
    storagePath?: string
    mimeType?: string
    targetLanguage?: string
  } | undefined
  if (!body?.storagePath) return res.status(400).json({ error: 'storagePath is required' })
  try {
    const transcript = await transcribeLectureRecording({
      supabase,
      apiKey,
      userId: user.id,
      storagePath: body.storagePath,
      mimeType: body.mimeType,
      targetLanguage: body.targetLanguage,
    })
    return res.status(200).json({ text: transcript })
  } catch (e) {
    console.error(e)
    if (e instanceof LectureTranscriptionError) {
      return res.status(e.statusCode).json({ error: e.message })
    }
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Recording transcription failed',
    })
  }
}
