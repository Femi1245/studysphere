import { BookMarked, Search } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { SupabaseSetupBanner } from '@/components/app/supabase-setup-banner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useToast } from '@/components/ui/toast'
import { useAuth } from '@/contexts/auth-context'
import { fetchCatalogueCourses, fetchEducationLevels } from '@/lib/academic'
import { syncEnrolmentsFromAcademicProfile } from '@/lib/academic-sync'
import { submitCatalogueRequest } from '@/lib/catalogue-request'
import { trySupabase } from '@/lib/supabase/client'
import type {
  CatalogueCourse,
  EducationLevelRow,
  StudentAcademicProfile,
  StudentCourseEnrolment,
} from '@/types/database'

type EnrolmentRow = StudentCourseEnrolment & { catalogue_courses: CatalogueCourse | null }

export function CoursesLibraryPage() {
  const { user } = useAuth()
  const { toast } = useToast()
  const supabase = trySupabase()
  const [loading, setLoading] = useState(true)
  const [enrolments, setEnrolments] = useState<EnrolmentRow[]>([])
  const [browse, setBrowse] = useState<CatalogueCourse[]>([])
  const [browseLoading, setBrowseLoading] = useState(false)
  const [browseError, setBrowseError] = useState<string | null>(null)
  const [levels, setLevels] = useState<EducationLevelRow[]>([])
  const [academicProfile, setAcademicProfile] = useState<StudentAcademicProfile | null>(null)
  const [levelFilter, setLevelFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [requestTitle, setRequestTitle] = useState('')

  const load = useCallback(async () => {
    if (!supabase || !user) return
    setLoading(true)
    try {
      await syncEnrolmentsFromAcademicProfile(supabase, user.id)
      const [enr, lv, profileRes] = await Promise.all([
        supabase
          .from('student_course_enrolments')
          .select('*, catalogue_courses(*)')
          .eq('user_id', user.id)
          .eq('status', 'active')
          .order('enrolled_at', { ascending: false }),
        fetchEducationLevels(supabase),
        supabase
          .from('student_academic_profiles')
          .select('*')
          .eq('user_id', user.id)
          .maybeSingle(),
      ])
      if (enr.error) throw enr.error
      if (profileRes.error) throw profileRes.error
      const profile = profileRes.data as StudentAcademicProfile | null
      setAcademicProfile(profile)
      setLevelFilter((current) =>
        current === 'all' && profile?.education_level_id ? profile.education_level_id : current,
      )
      setEnrolments((enr.data as EnrolmentRow[]) ?? [])
      setLevels(lv)
    } catch (e) {
      toast({
        title: 'Could not load course library',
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

  useEffect(() => {
    if (!supabase) return
    let active = true
    setBrowseLoading(true)
    setBrowseError(null)
    void fetchCatalogueCourses(supabase, {
      educationLevelId: levelFilter === 'all'
        ? undefined
        : levelFilter || academicProfile?.education_level_id || undefined,
      institutionId: academicProfile?.institution_id ?? undefined,
      programmeId: academicProfile?.programme_id ?? undefined,
      classLevelId: academicProfile?.class_level_id ?? undefined,
      semesterTerm: academicProfile?.semester_term ?? undefined,
      search,
    })
      .then((rows) => {
        if (active) setBrowse(rows)
      })
      .catch((e: unknown) => {
        if (!active) return
        setBrowseError(e instanceof Error ? e.message : 'Could not load the course catalogue.')
        setBrowse([])
      })
      .finally(() => {
        if (active) setBrowseLoading(false)
      })
    return () => {
      active = false
    }
  }, [supabase, levelFilter, search, academicProfile])

  const enrolledIds = useMemo(
    () => new Set(enrolments.map((e) => e.catalogue_course_id)),
    [enrolments],
  )

  const enrollFromBrowse = async (courseId: string) => {
    if (!supabase || !user) return
    const { error } = await supabase.from('student_course_enrolments').insert({
      user_id: user.id,
      catalogue_course_id: courseId,
      status: 'active',
    })
    if (error) toast({ title: 'Enrol failed', description: error.message, kind: 'error' })
    else await load()
  }

  const submitRequest = async () => {
    if (!supabase || !user || !requestTitle.trim()) return
    const { error } = await submitCatalogueRequest(supabase, {
      userId: user.id,
      requestType: 'course',
      title: requestTitle.trim(),
      educationLevelId: levelFilter || null,
    })
    if (error) toast({ title: 'Request failed', description: error, kind: 'error' })
    else {
      toast({ title: 'Request submitted', kind: 'success' })
      setRequestTitle('')
    }
  }

  if (!supabase) return <SupabaseSetupBanner />
  if (loading) return <Skeleton className="h-64 rounded-2xl" />

  return (
    <div className="space-y-6">
      <Tabs defaultValue="enrolled">
        <TabsList className="rounded-xl">
          <TabsTrigger value="enrolled">My courses</TabsTrigger>
          <TabsTrigger value="browse">Browse catalogue</TabsTrigger>
        </TabsList>
        <TabsContent value="enrolled" className="space-y-4">
          {enrolments.length === 0 ? (
            <EmptyState
              icon={BookMarked}
              title="No enrolled courses"
              description="Complete academic profile setup or browse the catalogue to enrol."
              action={
                <Button asChild variant="outline" size="sm">
                  <Link to="/app/academic-profile">Academic profile</Link>
                </Button>
              }
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {enrolments.map((e) => {
                const c = e.catalogue_courses
                if (!c) return null
                return (
                  <Card key={e.id} className="rounded-2xl">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-base">
                        <Link to={`/app/courses/${c.id}`} className="hover:text-primary-600">
                          {c.code} — {c.title}
                        </Link>
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <Badge variant="outline">{e.status}</Badge>
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          )}
        </TabsContent>
        <TabsContent value="browse" className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-ink-muted" />
              <Input
                className="pl-9"
                placeholder="Search courses…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Select value={levelFilter || 'all'} onValueChange={setLevelFilter}>
              <SelectTrigger className="sm:w-48">
                <SelectValue placeholder="Education level" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All levels</SelectItem>
                {levels.map((l) => (
                  <SelectItem key={l.id} value={l.id}>
                    {l.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {academicProfile?.course_of_study ? (
            <p className="text-sm text-ink-muted">
              Showing published courses for {academicProfile.course_of_study}
              {academicProfile.semester_term ? ` · ${academicProfile.semester_term} term` : ''}.
            </p>
          ) : null}
          {browseError ? (
            <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
              Course catalogue unavailable: {browseError}
            </p>
          ) : null}
          {browseLoading ? <Skeleton className="h-32 rounded-2xl" /> : null}
          {!browseLoading && !browseError && browse.length === 0 ? (
            <EmptyState
              icon={BookMarked}
              title="No matching published courses"
              description="Try another education level or search. If your course is missing, request it below."
              action={
                <Button asChild size="sm" variant="outline">
                  <Link to="/app/academic-profile">Review academic profile</Link>
                </Button>
              }
            />
          ) : null}
          {!browseLoading && browse.length > 0 ? <div className="grid gap-3 sm:grid-cols-2">
            {browse.map((c) => (
              <Card key={c.id} className="rounded-2xl">
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">{c.code} — {c.title}</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2">
                  <Button asChild size="sm" variant="outline">
                    <Link to={`/app/courses/${c.id}`}>View</Link>
                  </Button>
                  {enrolledIds.has(c.id) ? (
                    <Badge>Enrolled</Badge>
                  ) : (
                    <Button size="sm" onClick={() => void enrollFromBrowse(c.id)}>
                      Enrol
                    </Button>
                  )}
                </CardContent>
              </Card>
            ))}
          </div> : null}
          <Card className="rounded-2xl">
            <CardHeader>
              <CardTitle className="text-base">Missing a course?</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 sm:flex-row">
              <Input
                placeholder="Course name or code"
                value={requestTitle}
                onChange={(e) => setRequestTitle(e.target.value)}
              />
              <Button type="button" variant="outline" onClick={() => void submitRequest()}>
                Request course
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  )
}
