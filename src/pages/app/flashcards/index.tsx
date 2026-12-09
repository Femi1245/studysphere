import { BookOpenCheck, Layers, Plus, Shuffle } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { SupabaseSetupBanner } from '@/components/app/supabase-setup-banner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { useToast } from '@/components/ui/toast'
import { useAuth } from '@/contexts/auth-context'
import { reviewCard } from '@/lib/spaced-repetition'
import { trySupabase } from '@/lib/supabase/client'
import type {
  BankQuestion,
  CatalogueCourse,
  Flashcard,
  FlashcardDeck,
  QuestionBank,
  StudentCourseEnrolment,
} from '@/types/database'

type BankTemplate = {
  bank: QuestionBank
  course: CatalogueCourse
  questions: BankQuestion[]
}

type EnrolmentWithCourse = StudentCourseEnrolment & {
  catalogue_courses: CatalogueCourse | CatalogueCourse[] | null
}

export function FlashcardsPage() {
  const { user } = useAuth()
  const { toast } = useToast()
  const supabase = trySupabase()
  const [decks, setDecks] = useState<FlashcardDeck[]>([])
  const [cards, setCards] = useState<Flashcard[]>([])
  const [bankTemplates, setBankTemplates] = useState<BankTemplate[]>([])
  const [loading, setLoading] = useState(true)
  const [deckOpen, setDeckOpen] = useState(false)
  const [cardOpen, setCardOpen] = useState(false)
  const [deckTitle, setDeckTitle] = useState('')
  const [selectedDeck, setSelectedDeck] = useState<string | null>(null)
  const [front, setFront] = useState('')
  const [back, setBack] = useState('')
  const [studyDeckId, setStudyDeckId] = useState<string | null>(null)
  const [studyQueue, setStudyQueue] = useState<Flashcard[]>([])
  const [flipped, setFlipped] = useState(false)
  const [studyIndex, setStudyIndex] = useState(0)

  const load = useCallback(async () => {
    if (!supabase || !user) return
    setLoading(true)
    try {
      const [dRes, cRes, enrolmentRes] = await Promise.all([
        supabase.from('flashcard_decks').select('*').eq('user_id', user.id).order('title'),
        supabase.from('flashcards').select('*').eq('user_id', user.id),
        supabase
          .from('student_course_enrolments')
          .select('*, catalogue_courses(*)')
          .eq('user_id', user.id)
          .eq('status', 'active'),
      ])
      if (dRes.error) throw dRes.error
      if (cRes.error) throw cRes.error
      if (enrolmentRes.error) throw enrolmentRes.error
      setDecks((dRes.data as FlashcardDeck[]) ?? [])
      setCards((cRes.data as Flashcard[]) ?? [])

      const courses = ((enrolmentRes.data as EnrolmentWithCourse[]) ?? [])
        .map((row) => Array.isArray(row.catalogue_courses) ? row.catalogue_courses[0] : row.catalogue_courses)
        .filter((course): course is CatalogueCourse => Boolean(course))
      const courseIds = [...new Set(courses.map((course) => course.id))]
      if (!courseIds.length) {
        setBankTemplates([])
        return
      }

      const { data: banks, error: banksError } = await supabase
        .from('question_banks')
        .select('*')
        .in('catalogue_course_id', courseIds)
        .eq('is_published', true)
      if (banksError) throw banksError
      const courseById = new Map(courses.map((course) => [course.id, course]))
      const templates = await Promise.all(
        ((banks as QuestionBank[]) ?? []).map(async (bank) => {
          const { data, error } = await supabase
            .from('bank_questions')
            .select('*')
            .eq('bank_id', bank.id)
            .eq('is_verified', true)
            .order('order_index')
            .limit(100)
          if (error) throw error
          const course = bank.catalogue_course_id
            ? courseById.get(bank.catalogue_course_id)
            : undefined
          return course && data?.length
            ? { bank, course, questions: data as BankQuestion[] }
            : null
        }),
      )
      setBankTemplates(templates.filter((template): template is BankTemplate => Boolean(template)))
    } catch (e) {
      toast({
        title: 'Could not load flashcards',
        description: e instanceof Error ? e.message : 'Please try again.',
        kind: 'error',
      })
    } finally {
      setLoading(false)
    }
  }, [supabase, user, toast])

  useEffect(() => {
    void load()
  }, [load])

  const dueCount = useMemo(
    () => cards.filter((c) => new Date(c.next_review_at) <= new Date()).length,
    [cards],
  )

  const createDeck = async () => {
    if (!supabase || !user || !deckTitle.trim()) return
    const { error } = await supabase.from('flashcard_decks').insert({
      user_id: user.id,
      title: deckTitle.trim(),
    })
    if (error) {
      toast({ title: 'Could not create deck', description: error.message, kind: 'error' })
      return
    }
    setDeckOpen(false)
    setDeckTitle('')
    await load()
  }

  const addCard = async () => {
    if (!supabase || !user || !selectedDeck || !front.trim() || !back.trim()) return
    const { error } = await supabase.from('flashcards').insert({
      deck_id: selectedDeck,
      user_id: user.id,
      front: front.trim(),
      back: back.trim(),
      ease_factor: 2.5,
      interval_days: 0,
      repetitions: 0,
      next_review_at: new Date().toISOString(),
    })
    if (error) {
      toast({ title: 'Could not save flashcard', description: error.message, kind: 'error' })
      return
    }
    setCardOpen(false)
    setFront('')
    setBack('')
    await load()
  }

  const importBankTemplate = async (template: BankTemplate) => {
    if (!supabase || !user) return
    const title = `${template.course.code} — ${template.bank.title}`
    if (decks.some((deck) => deck.title === title)) {
      toast({ title: 'This question-bank deck is already in your library', kind: 'error' })
      return
    }
    const { data: deck, error: deckError } = await supabase
      .from('flashcard_decks')
      .insert({ user_id: user.id, title })
      .select('id')
      .single()
    if (deckError || !deck) {
      toast({ title: 'Could not create deck', description: deckError?.message, kind: 'error' })
      return
    }
    const { error } = await supabase.from('flashcards').insert(
      template.questions.map((question) => ({
        deck_id: deck.id,
        user_id: user.id,
        front: question.prompt,
        back: [
          question.correct_answer,
          question.explanation?.trim() || '',
        ].filter(Boolean).join('\n\n'),
        ease_factor: 2.5,
        interval_days: 0,
        repetitions: 0,
        next_review_at: new Date().toISOString(),
      })),
    )
    if (error) {
      const { error: cleanupError } = await supabase.from('flashcard_decks').delete().eq('id', deck.id)
      toast({
        title: 'Could not import question-bank cards',
        description: cleanupError
          ? `${error.message}. The empty deck also could not be removed: ${cleanupError.message}`
          : error.message,
        kind: 'error',
      })
      return
    }
    toast({
      title: 'Question bank imported',
      description: `${template.questions.length} verified questions added as flashcards.`,
      kind: 'success',
    })
    await load()
  }

  const deleteDeck = async (id: string) => {
    if (!supabase || !confirm('Delete deck and cards?')) return
    const { error: cardsError } = await supabase.from('flashcards').delete().eq('deck_id', id)
    if (cardsError) {
      toast({ title: 'Could not delete deck cards', description: cardsError.message, kind: 'error' })
      return
    }
    const { error: deckError } = await supabase.from('flashcard_decks').delete().eq('id', id)
    if (deckError) {
      toast({ title: 'Could not delete deck', description: deckError.message, kind: 'error' })
      return
    }
    await load()
  }

  const startStudy = (deckId: string) => {
    const deckCards = cards.filter(
      (c) => c.deck_id === deckId && new Date(c.next_review_at) <= new Date(),
    )
    const queue = deckCards.length > 0 ? deckCards : cards.filter((c) => c.deck_id === deckId)
    const shuffled = [...queue].sort(() => Math.random() - 0.5)
    setStudyDeckId(deckId)
    setStudyQueue(shuffled)
    setStudyIndex(0)
    setFlipped(false)
  }

  const rate = async (quality: number) => {
    const card = studyQueue[studyIndex]
    if (!supabase || !user || !card) return
    const next = reviewCard(
      {
        ease_factor: card.ease_factor,
        interval_days: card.interval_days,
        repetitions: card.repetitions,
      },
      quality,
    )
    const { error: updateError } = await supabase
      .from('flashcards')
      .update({
        ease_factor: next.ease_factor,
        interval_days: next.interval_days,
        repetitions: next.repetitions,
        next_review_at: next.next_review_at,
      })
      .eq('id', card.id)
    if (updateError) {
      toast({ title: 'Could not save review', description: updateError.message, kind: 'error' })
      return
    }
    const { error: reviewError } = await supabase.from('flashcard_reviews').insert({
      flashcard_id: card.id,
      user_id: user.id,
      quality,
    })
    if (reviewError) {
      toast({ title: 'Review saved without history', description: reviewError.message, kind: 'error' })
    }
    setFlipped(false)
    if (studyIndex >= studyQueue.length - 1) {
      setStudyDeckId(null)
      setStudyQueue([])
      await load()
      toast({ title: 'Study session complete', kind: 'success' })
    } else {
      setStudyIndex((i) => i + 1)
    }
  }

  const studyCard = studyQueue[studyIndex]

  if (!supabase) return <SupabaseSetupBanner />

  if (studyDeckId && studyCard) {
    return (
      <div className="mx-auto max-w-lg space-y-4">
        <Badge variant="accent">{studyIndex + 1} / {studyQueue.length}</Badge>
        <Card
          className="min-h-48 cursor-pointer rounded-2xl"
          onClick={() => setFlipped((f) => !f)}
        >
          <CardContent className="flex min-h-48 items-center justify-center p-8 text-center">
            {flipped ? studyCard.back : studyCard.front}
          </CardContent>
        </Card>
        {flipped ? (
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" onClick={() => void rate(1)}>
              Needs revision
            </Button>
            <Button variant="outline" onClick={() => void rate(3)}>
              Okay
            </Button>
            <Button className="col-span-2" onClick={() => void rate(5)}>
              Known well
            </Button>
          </div>
        ) : (
          <p className="text-center text-sm text-ink-muted">Tap card to flip</p>
        )}
        <Button variant="ghost" onClick={() => setStudyDeckId(null)}>
          Exit study
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge variant="warning">{dueCount} due for review</Badge>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => setDeckOpen(true)}>
            <Plus className="h-4 w-4" />
            Deck
          </Button>
        </div>
      </div>

      {bankTemplates.length > 0 ? (
        <Card className="rounded-2xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <BookOpenCheck className="h-4 w-4" />
              Verified course question-bank templates
            </CardTitle>
            <p className="text-sm text-ink-muted">
              Build flashcards from published, verified questions matched to your enrolled courses.
            </p>
          </CardHeader>
          <CardContent className="space-y-2">
            {bankTemplates.map((template) => {
              const title = `${template.course.code} — ${template.bank.title}`
              const imported = decks.some((deck) => deck.title === title)
              return (
                <div
                  key={template.bank.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-3"
                >
                  <div>
                    <p className="font-medium">{title}</p>
                    <p className="text-xs text-ink-muted">
                      {template.course.title} · {template.questions.length} verified questions
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={imported}
                    onClick={() => void importBankTemplate(template)}
                  >
                    {imported ? 'Already imported' : 'Create flashcard deck'}
                  </Button>
                </div>
              )
            })}
          </CardContent>
        </Card>
      ) : null}

      {loading ? (
        <Skeleton className="h-40 rounded-2xl" />
      ) : decks.length === 0 ? (
        <EmptyState icon={Layers} title="No decks" action={<Button onClick={() => setDeckOpen(true)}>Create deck</Button>} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {decks.map((d) => {
            const count = cards.filter((c) => c.deck_id === d.id).length
            const due = cards.filter(
              (c) => c.deck_id === d.id && new Date(c.next_review_at) <= new Date(),
            ).length
            return (
              <Card key={d.id} className="rounded-2xl">
                <CardHeader>
                  <CardTitle className="text-base">{d.title}</CardTitle>
                  <p className="text-sm text-ink-muted">
                    {count} cards · {due} due
                  </p>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => startStudy(d.id)}>
                    <Shuffle className="h-4 w-4" />
                    Study
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSelectedDeck(d.id)
                      setCardOpen(true)
                    }}
                  >
                    Add card
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void deleteDeck(d.id)}>
                    Delete
                  </Button>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      <Dialog open={deckOpen} onOpenChange={setDeckOpen}>
        <DialogContent className="rounded-2xl">
          <DialogHeader><DialogTitle>New deck</DialogTitle></DialogHeader>
          <Label>Title</Label>
          <Input value={deckTitle} onChange={(e) => setDeckTitle(e.target.value)} />
          <Button className="mt-3 w-full" onClick={() => void createDeck()}>
            Create
          </Button>
        </DialogContent>
      </Dialog>

      <Dialog open={cardOpen} onOpenChange={setCardOpen}>
        <DialogContent className="rounded-2xl">
          <DialogHeader><DialogTitle>New card</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Front</Label>
              <Input value={front} onChange={(e) => setFront(e.target.value)} />
            </div>
            <div>
              <Label>Back</Label>
              <Input value={back} onChange={(e) => setBack(e.target.value)} />
            </div>
            <Button className="w-full" onClick={() => void addCard()}>
              Save card
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
