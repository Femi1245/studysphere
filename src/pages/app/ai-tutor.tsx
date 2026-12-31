import { Bot, FileText, FileUp, Languages, Mic, Plus, RefreshCw, Square, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { SupabaseSetupBanner } from '@/components/app/supabase-setup-banner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { useAuth } from '@/contexts/auth-context'
import { readStudyPdf, type ParsedStudyPdf } from '@/lib/pdf-study'
import { trySupabase } from '@/lib/supabase/client'
import type { AiConversation, AiMessage } from '@/types/database'

const documentStudyPrompt = (fileName: string) =>
  `Study the attached document "${fileName}" and teach it back with a direct, accurate, student-friendly answer. Use only supported information. Organize the response with: (1) a short summary, (2) a section-by-section breakdown, (3) key terms/formulas explained simply, (4) two worked examples, (5) one analogy, (6) a text diagram or process flow, and (7) five practice questions with an answer key. Distinguish facts from assumptions and state clearly if a scan, image, or diagram could not be read.`
const MAX_AI_CONTEXT_CHARACTERS = 120_000

export function AiTutorPage() {
  const { user, profile, session } = useAuth()
  const supabase = trySupabase()
  const [conversations, setConversations] = useState<AiConversation[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<AiMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [setupRequired, setSetupRequired] = useState(false)
  const [lastFailedMessage, setLastFailedMessage] = useState<string | null>(null)
  const [lastFailedDocumentContext, setLastFailedDocumentContext] = useState<string | null>(null)
  const [studyPdf, setStudyPdf] = useState<ParsedStudyPdf | null>(null)
  const [readingPdf, setReadingPdf] = useState(false)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [recording, setRecording] = useState(false)
  const [processingRecording, setProcessingRecording] = useState(false)
  const [recordingSeconds, setRecordingSeconds] = useState(0)
  const [targetLanguage, setTargetLanguage] = useState('English')
  const [lectureTranscript, setLectureTranscript] = useState<string | null>(null)
  const [recordingError, setRecordingError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const recordingChunksRef = useRef<Blob[]>([])
  const recordingTimerRef = useRef<number | null>(null)

  const loadConversations = useCallback(async () => {
    if (!supabase || !user) return
    try {
      const { data, error: loadError } = await supabase
        .from('ai_conversations')
        .select('*')
        .eq('user_id', user.id)
        .order('updated_at', { ascending: false })
      if (loadError) throw loadError
      setConversations((data as AiConversation[]) ?? [])
    } catch (e) {
      setError(e instanceof Error ? `Could not load conversations: ${e.message}` : 'Could not load conversations.')
    } finally {
      setLoading(false)
    }
  }, [supabase, user])

  const loadMessages = useCallback(
    async (conversationId: string) => {
      if (!supabase) return
      const { data, error: loadError } = await supabase
        .from('ai_messages')
        .select('*')
        .eq('conversation_id', conversationId)
        .order('created_at')
      if (loadError) {
        setError(`Could not load this conversation: ${loadError.message}`)
        return
      }
      setMessages((data as AiMessage[]) ?? [])
    },
    [supabase],
  )

  useEffect(() => {
    void loadConversations()
  }, [loadConversations])

  useEffect(() => {
    if (activeId) void loadMessages(activeId)
  }, [activeId, loadMessages])

  const newConversation = async () => {
    if (!supabase || !user) return
    setError(null)
    const { data, error: createError } = await supabase
      .from('ai_conversations')
      .insert({ user_id: user.id, title: 'New chat' })
      .select('*')
      .single()
    if (createError || !data) {
      setError(`Could not start a new conversation: ${createError?.message ?? 'No conversation was returned.'}`)
      return
    }
    setConversations((c) => [data as AiConversation, ...c])
    setActiveId(data.id)
    setMessages([])
    setStudyPdf(null)
    setPdfError(null)
  }

  const askTutor = async (
    userContent: string,
    convId: string,
    history: AiMessage[],
    contextNote?: string,
  ) => {
    const token = session?.access_token
    if (!token) throw new Error('Not signed in')

    const payload = {
      message: userContent,
      conversation_id: convId,
      education_level: profile?.education_level ?? null,
      context_note: contextNote || undefined,
      history: history
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({ role: m.role, content: m.content })),
    }

    // Prefer local/Vercel /api/ai-tutor (Groq). Fall back to Supabase Edge Function.
    const res = await fetch('/api/ai-tutor', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    })

    if (res.status !== 404) {
      const data = (await res.json()) as {
        reply?: string
        configured?: boolean
        error?: string
        detail?: string
      }
      if (res.status === 503 || data.configured === false) {
        setSetupRequired(true)
        throw new Error(
          data.error ||
            'Add GROQ_API_KEY to .env.local (free key at console.groq.com), then restart npm run dev.',
        )
      }
      if (!res.ok) {
        throw new Error(
          [data.error, data.detail].filter(Boolean).join(': ') ||
            `AI request failed (${res.status})`,
        )
      }
      return data.reply || 'No response'
    }

    if (!supabase) throw new Error('Supabase not configured')
    const { data: fnData, error: fnError } = await supabase.functions.invoke('ai-tutor', {
      body: payload,
    })
    if (fnError) {
      const ctx = fnData as { configured?: boolean; error?: string } | null
      if (ctx?.configured === false) {
        setSetupRequired(true)
        throw new Error(ctx.error || 'AI not configured')
      }
      throw new Error(fnError.message)
    }
    const reply =
      typeof fnData === 'object' && fnData && 'reply' in fnData
        ? String((fnData as { reply: string }).reply)
        : null
    if (!reply) throw new Error('No response from AI')
    return reply
  }

  const send = async (overrideMessage?: string, overrideDocumentContext?: string) => {
    if (!supabase || !user || sending) return
    const userContent = (overrideMessage ?? input).trim()
    if (!userContent) return
    const documentContext =
      overrideDocumentContext !== undefined ? overrideDocumentContext : studyPdf?.text

    setSending(true)
    setError(null)
    setSetupRequired(false)
    setLastFailedMessage(null)
    setLastFailedDocumentContext(null)
    if (!overrideMessage) setInput('')

    let convId = activeId
    if (!convId) {
      const { data, error: createError } = await supabase
        .from('ai_conversations')
        .insert({ user_id: user.id, title: userContent.slice(0, 40) })
        .select('id')
        .single()
      convId = data?.id ?? null
      setActiveId(convId)
      if (createError || !convId) {
        setError(`Could not start a conversation: ${createError?.message ?? 'No conversation was returned.'}`)
        setSending(false)
        return
      }
    }
    if (!convId) {
      setSending(false)
      return
    }

    const { error: saveQuestionError } = await supabase.from('ai_messages').insert({
      conversation_id: convId,
      user_id: user.id,
      role: 'user',
      content: userContent,
    })
    if (saveQuestionError) {
      setError(`Could not save your question: ${saveQuestionError.message}`)
      setSending(false)
      return
    }

    const optimisticUser: AiMessage = {
      id: crypto.randomUUID(),
      conversation_id: convId,
      user_id: user.id,
      role: 'user',
      content: userContent,
      created_at: new Date().toISOString(),
    }
    setMessages([...messages, optimisticUser])

    try {
      const reply = await askTutor(userContent, convId, messages, documentContext)
      const { error: saveReplyError } = await supabase.from('ai_messages').insert({
        conversation_id: convId,
        user_id: user.id,
        role: 'assistant',
        content: reply,
      })
      if (saveReplyError) throw new Error(`Could not save the tutor's reply: ${saveReplyError.message}`)
      const { error: updateConversationError } = await supabase
        .from('ai_conversations')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', convId)
      if (updateConversationError) throw new Error(`Could not update conversation: ${updateConversationError.message}`)
      await loadMessages(convId)
      await loadConversations()
    } catch (e) {
      setLastFailedMessage(userContent)
      setLastFailedDocumentContext(documentContext ?? null)
      setError(e instanceof Error ? e.message : 'AI request failed')
    } finally {
      setSending(false)
    }
  }

  const handlePdfUpload = async (file: File | undefined) => {
    if (!file || readingPdf) return
    setStudyPdf(null)
    setPdfError(null)
    setReadingPdf(true)
    try {
      const parsed = await readStudyPdf(file)
      setStudyPdf(parsed)
      if (!parsed.text) {
        setPdfError(
          'No selectable text was found. This may be a scanned or image-only PDF. The preview is available, but OCR is not enabled.',
        )
      }
    } catch (e) {
      setPdfError(e instanceof Error ? e.message : 'Could not read this document.')
    } finally {
      setReadingPdf(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const clearStudyPdf = () => {
    setStudyPdf(null)
    setPdfError(null)
  }

  useEffect(() => {
    return () => {
      if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current)
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop())
    }
  }, [])

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current?.state === 'recording') {
      mediaRecorderRef.current.stop()
    }
  }, [])

  const startRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      setRecordingError('Voice recording is not supported in this browser. Use HTTPS or a modern browser.')
      return
    }

    setRecordingError(null)
    setLectureTranscript(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      mediaStreamRef.current = stream
      recordingChunksRef.current = []
      const recorder = new MediaRecorder(stream)
      mediaRecorderRef.current = recorder
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordingChunksRef.current.push(event.data)
      }
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop())
        if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current)
        setRecording(false)

        const blob = new Blob(recordingChunksRef.current, { type: recorder.mimeType || 'audio/webm' })
        if (blob.size < 1_000) {
          setRecordingError('The recording was too short. Please record for at least a few seconds.')
          return
        }
        if (blob.size > 15 * 1024 * 1024) {
          setRecordingError('The recording is too large. Please record a shorter lecture segment.')
          return
        }

        setProcessingRecording(true)
        let storagePath: string | null = null
        let recordingUploaded = false
        try {
          const token = session?.access_token
          if (!token || !user) throw new Error('Sign in again before processing this recording.')
          if (!supabase) throw new Error('Supabase is not configured.')

          const extension = blob.type.includes('mp4')
            ? 'm4a'
            : blob.type.includes('ogg')
              ? 'ogg'
              : blob.type.includes('wav')
                ? 'wav'
                : 'webm'
          storagePath = `${user.id}/lecture-recordings/${crypto.randomUUID()}.${extension}`
          const { error: uploadError } = await supabase.storage
            .from('learning-resources')
            .upload(storagePath, blob, {
              contentType: blob.type || 'audio/webm',
              upsert: false,
            })
          if (uploadError) {
            throw new Error(`Could not upload recording: ${uploadError.message}`)
          }
          recordingUploaded = true

          const res = await fetch('/api/lecture-recording', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              storagePath,
              mimeType: blob.type,
              targetLanguage,
            }),
          })
          const data = (await res.json().catch(() => ({}))) as {
            text?: string
            error?: string
            detail?: string
          }
          if (!res.ok) throw new Error([data.error, data.detail].filter(Boolean).join(': ') || 'Could not process the recording')
          const transcript = data.text?.trim()
          if (!transcript) throw new Error('No speech was detected in the recording.')
          setLectureTranscript(transcript)
        } catch (e) {
          setRecordingError(e instanceof Error ? e.message : 'Could not process the recording')
        } finally {
          if (recordingUploaded && storagePath && supabase) {
            const { error: cleanupError } = await supabase.storage
              .from('learning-resources')
              .remove([storagePath])
            if (cleanupError) {
              setRecordingError((current) =>
                current
                  ? `${current} The temporary recording could not be removed: ${cleanupError.message}`
                  : `Transcript ready, but the temporary recording could not be removed: ${cleanupError.message}`,
              )
            }
          }
          setProcessingRecording(false)
        }
      }
      recorder.start(1_000)
      setRecording(true)
      setRecordingSeconds(0)
      recordingTimerRef.current = window.setInterval(() => {
        setRecordingSeconds((seconds) => seconds + 1)
      }, 1_000)
    } catch (e) {
      setRecordingError(e instanceof Error ? e.message : 'Microphone permission was not granted')
    }
  }

  const explainLecture = () => {
    if (!lectureTranscript) return
    if (lectureTranscript.length > MAX_AI_CONTEXT_CHARACTERS) {
      setRecordingError(
        'This transcript is too long to explain in one request. Record a shorter segment or use a shorter transcript.',
      )
      return
    }
    void send(
      `Explain the attached lecture transcript in ${targetLanguage} in deeper, simple, student-friendly detail. Preserve important facts, translate terms clearly, add a short summary, define key terms, explain cause-and-effect or processes step by step, give two practical examples or analogies, and finish with five review questions and answers.`,
      lectureTranscript,
    )
  }

  if (!supabase) return <SupabaseSetupBanner />
  if (loading) return <Skeleton className="h-96 rounded-2xl" />

  return (
    <div className="flex h-[calc(100dvh-8rem)] flex-col gap-4 lg:flex-row">
      <aside className="w-full shrink-0 space-y-2 lg:w-56">
        <Button className="w-full" size="sm" onClick={() => void newConversation()}>
          <Plus className="h-4 w-4" />
          New chat
        </Button>
        <div className="max-h-48 overflow-y-auto lg:max-h-none">
          {conversations.length === 0 ? (
            <p className="text-xs text-ink-muted">No conversations yet</p>
          ) : (
            conversations.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`mb-1 w-full rounded-lg px-2 py-2 text-left text-sm ${
                  activeId === c.id ? 'bg-primary-100 dark:bg-primary-900/40' : 'hover:bg-primary-50'
                }`}
                onClick={() => {
                  setActiveId(c.id)
                  setStudyPdf(null)
                  setPdfError(null)
                }}
              >
                {c.title}
              </button>
            ))
          )}
        </div>
      </aside>

      <div className="flex min-h-0 flex-1 flex-col rounded-2xl border border-border bg-surface-elevated">
        {studyPdf ? (
          <Card className="m-3 mb-0 rounded-xl">
            <CardContent className="space-y-3 p-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2">
                  <FileText className="mt-0.5 h-5 w-5 shrink-0 text-primary-600" />
                  <div>
                    <p className="font-medium">{studyPdf.fileName}</p>
                    <p className="text-xs text-ink-muted">
                      {studyPdf.pageCount ? `${studyPdf.pageCount} pages · ` : ''}
                      {studyPdf.format} · {studyPdf.text.length.toLocaleString()} text characters
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={sending || !studyPdf.text}
                    onClick={() => void send(documentStudyPrompt(studyPdf.fileName), studyPdf.text)}
                  >
                    Summarize &amp; explain
                  </Button>
                  <Button type="button" size="sm" variant="ghost" aria-label="Remove document" onClick={clearStudyPdf}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              </div>
              {pdfError ? (
                <p role="status" className="text-sm text-amber-700 dark:text-amber-300">{pdfError}</p>
              ) : null}
              <p className="text-xs text-ink-muted">
                This document is read in your browser and is not uploaded or stored. PDF pages with no selectable text and scanned images cannot be OCR-read yet. Extracted text is sent to the AI provider only when you ask for an explanation.
              </p>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {studyPdf.previews.map((preview) => (
                  <figure key={preview.page} className="overflow-hidden rounded-lg border border-border bg-surface">
                    <img
                      src={preview.imageUrl}
                      alt={`Preview of page ${preview.page} in ${studyPdf.fileName}`}
                      className="h-36 w-full object-contain"
                    />
                    <figcaption className="border-t border-border px-2 py-1 text-center text-xs text-ink-muted">
                      Page {preview.page}
                    </figcaption>
                  </figure>
                ))}
              </div>
            </CardContent>
          </Card>
        ) : null}

        {pdfError && !studyPdf ? (
          <p role="alert" className="mx-4 mt-3 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
            {pdfError}
          </p>
        ) : null}

        <Card className="m-3 mb-0 rounded-xl">
          <CardContent className="space-y-3 p-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="flex items-center gap-2 font-medium">
                  <Mic className="h-4 w-4 text-primary-600" />
                  Lecture recorder
                </p>
                <p className="text-xs text-ink-muted">
                  Record the lecturer, transcribe the speech, and get a deeper explanation.
                </p>
              </div>
              <label className="flex items-center gap-2 text-xs text-ink-muted">
                <Languages className="h-4 w-4" />
                Explain in
                <select
                  className="rounded-md border border-border bg-surface px-2 py-1 text-sm text-ink"
                  value={targetLanguage}
                  onChange={(event) => setTargetLanguage(event.target.value)}
                  disabled={recording || processingRecording}
                >
                  <option>English</option>
                  <option>French</option>
                  <option>Spanish</option>
                  <option>Hausa</option>
                  <option>Igbo</option>
                  <option>Yoruba</option>
                </select>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!recording ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={sending || processingRecording}
                  onClick={() => void startRecording()}
                >
                  <Mic className="h-4 w-4" />
                  Start recording
                </Button>
              ) : (
                <Button type="button" variant="danger" onClick={stopRecording}>
                  <Square className="h-4 w-4" />
                  Stop · {Math.floor(recordingSeconds / 60)}:{String(recordingSeconds % 60).padStart(2, '0')}
                </Button>
              )}
              {lectureTranscript ? (
                <Button
                  type="button"
                  disabled={sending || lectureTranscript.length > MAX_AI_CONTEXT_CHARACTERS}
                  onClick={explainLecture}
                >
                  <Languages className="h-4 w-4" />
                  Translate &amp; explain deeply
                </Button>
              ) : null}
              {processingRecording ? (
                <span className="flex items-center gap-2 text-sm text-ink-muted">
                  <Spinner className="h-4 w-4" />
                  Transcribing recording…
                </span>
              ) : null}
            </div>
            {lectureTranscript ? (
              <div className="rounded-lg border border-border bg-surface p-3">
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-ink-muted">Transcript</p>
                <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-sm text-ink">{lectureTranscript}</p>
                {lectureTranscript.length > MAX_AI_CONTEXT_CHARACTERS ? (
                  <p className="mt-2 text-xs text-danger">
                    This transcript is too long to explain at once. Record a shorter lecture segment.
                  </p>
                ) : null}
              </div>
            ) : null}
            {recordingError ? (
              <p role="alert" className="text-sm text-danger">{recordingError}</p>
            ) : null}
          </CardContent>
        </Card>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {messages.length === 0 ? (
            <EmptyState
              icon={Bot}
              title="Ask your AI tutor"
              description="Powered by Groq when GROQ_API_KEY is set. Responses are AI-generated and not guaranteed accurate."
            />
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`max-w-[85%] rounded-2xl px-4 py-2 text-sm ${
                  m.role === 'user'
                    ? 'ml-auto bg-primary-600 text-white'
                    : 'bg-primary-50 dark:bg-primary-900/30'
                }`}
                style={{ whiteSpace: 'pre-wrap' }}
              >
                {m.content}
              </div>
            ))
          )}
          {sending ? (
            <div className="flex items-center gap-2 text-sm text-ink-muted">
              <Spinner className="h-4 w-4" />
              Thinking…
            </div>
          ) : null}
        </div>

        {setupRequired ? (
          <Card className="m-4 rounded-xl border-accent-200 bg-accent-50 dark:bg-accent-900/20">
            <CardContent className="space-y-2 py-3 text-sm">
              <p className="font-medium">Connect free Groq AI</p>
              <ol className="list-decimal space-y-1 pl-4 text-ink-muted">
                <li>
                  Get a key at{' '}
                  <a
                    className="text-accent-600 underline"
                    href="https://console.groq.com/keys"
                    target="_blank"
                    rel="noreferrer"
                  >
                    console.groq.com/keys
                  </a>
                </li>
                <li>
                  Add <code className="text-xs">GROQ_API_KEY=gsk_...</code> to{' '}
                  <code className="text-xs">.env.local</code>
                </li>
                <li>Restart the dev server, then try again</li>
              </ol>
            </CardContent>
          </Card>
        ) : null}

        {error && !setupRequired ? (
          <div className="mx-4 mb-2 flex items-center justify-between gap-2 rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
            <span>{error}</span>
            {lastFailedMessage ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void send(lastFailedMessage, lastFailedDocumentContext ?? '')}
              >
                <RefreshCw className="h-4 w-4" />
                Retry
              </Button>
            ) : null}
          </div>
        ) : null}

        <p className="px-4 text-xs text-ink-muted">
          AI-generated content may be incorrect. Not a substitute for professional instruction.
        </p>

        <form
          className="flex gap-2 border-t border-border p-4"
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
        >
          <input
            ref={fileInputRef}
            className="sr-only"
            type="file"
            accept=".pdf,.docx,.txt,.md,.csv,.json,.rtf,.html,.htm,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown,text/csv,application/json,text/html"
            aria-label="Choose a document for study"
            onChange={(event) => void handlePdfUpload(event.currentTarget.files?.[0])}
          />
          <Button
            type="button"
            variant="outline"
            disabled={sending || readingPdf}
            onClick={() => fileInputRef.current?.click()}
            aria-label="Choose a document"
          >
            <FileUp className="h-4 w-4" />
            {readingPdf ? 'Reading document…' : 'Choose document'}
          </Button>
          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask a study question…"
            disabled={sending}
          />
          <Button type="submit" disabled={sending || !input.trim()}>
            Send
          </Button>
        </form>
      </div>
    </div>
  )
}
