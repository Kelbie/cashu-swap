import { useEffect, useState } from 'react'
import { Check, HelpCircle, RotateCcw, X } from 'lucide-react'
import { cn } from '@/lib/utils'

type OptionKey = 'A' | 'B' | 'C' | 'D'
const KEYS: OptionKey[] = ['A', 'B', 'C', 'D']

interface QuizQuestion {
  id: string
  prompt: string
  options: Record<OptionKey, string>
  correct: OptionKey
  onWrong: Partial<Record<OptionKey, string>>
  onWrongPair?: Record<string, string>
  onCorrectByHistory?: Record<string, string>
}

interface QuizData {
  chapter: number
  title: string
  questions: QuizQuestion[]
}

interface QuestionProgress {
  wrong: OptionKey[]
  solved: boolean
  lastPicked: OptionKey | null
}

const quizCache = new Map<string, QuizData>()

function feedbackFor(q: QuizQuestion, p: QuestionProgress): { kind: 'pass' | 'fail'; text: string } | null {
  if (!p.lastPicked) return null
  if (p.solved) {
    const key = [...p.wrong].sort().join(',')
    const text = q.onCorrectByHistory?.[key] ?? q.onCorrectByHistory?.[''] ?? 'Correct!'
    return { kind: 'pass', text }
  }
  if (p.wrong.length === 2) {
    const pairKey = [...p.wrong].sort().join(',')
    const pairText = q.onWrongPair?.[pairKey]
    if (pairText) return { kind: 'fail', text: pairText }
  }
  const text = q.onWrong[p.lastPicked] ?? 'Not quite — try another option.'
  return { kind: 'fail', text }
}

/** Renders simple inline `code` and *emphasis* inside quiz strings without raw markup. */
function InlineText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`|\*[^*]+\*)/g)
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
          return (
            <code key={i} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.88em] text-foreground">
              {part.slice(1, -1)}
            </code>
          )
        }
        if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
          return <em key={i}>{part.slice(1, -1)}</em>
        }
        return <span key={i}>{part}</span>
      })}
    </>
  )
}

export function ChapterQuiz({ chapterId }: { chapterId: string }) {
  const [quiz, setQuiz] = useState<QuizData | null>(() => quizCache.get(chapterId) ?? null)
  const [progress, setProgress] = useState<Record<string, QuestionProgress>>({})

  useEffect(() => {
    let live = true
    const cached = quizCache.get(chapterId)
    if (cached) {
      setQuiz(cached)
      return
    }
    setQuiz(null)
    fetch(`/book/quizzes/${chapterId}.json`)
      .then((r) => (r.ok ? (r.json() as Promise<QuizData>) : null))
      .then((data) => {
        if (!data) return
        quizCache.set(chapterId, data)
        if (live) setQuiz(data)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [chapterId])

  if (!quiz || quiz.questions.length === 0) return null

  const total = quiz.questions.length
  const solvedCount = quiz.questions.filter((q) => progress[q.id]?.solved).length
  const anyTried = quiz.questions.some((q) => {
    const p = progress[q.id]
    return p && (p.solved || p.wrong.length > 0)
  })

  const pick = (q: QuizQuestion, opt: OptionKey) => {
    setProgress((prev) => {
      const cur = prev[q.id] ?? { wrong: [], solved: false, lastPicked: null }
      if (cur.solved) return prev
      if (opt === q.correct) {
        return { ...prev, [q.id]: { ...cur, solved: true, lastPicked: opt } }
      }
      const wrong = cur.wrong.includes(opt) ? cur.wrong : [...cur.wrong, opt]
      return { ...prev, [q.id]: { ...cur, wrong, lastPicked: opt } }
    })
  }

  const resetAll = () => {
    setProgress((prev) => {
      const next = { ...prev }
      for (const q of quiz.questions) delete next[q.id]
      return next
    })
  }

  return (
    <section aria-labelledby="chapter-quiz-heading" className="mt-12 border-t pt-8">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-[12px] font-medium text-muted-foreground">
            <HelpCircle className="size-3.5" aria-hidden />
            <span>Interactive check</span>
          </div>
          <h2 id="chapter-quiz-heading" className="mt-0.5 text-[20px] font-semibold tracking-[-0.015em] text-foreground">
            Chapter {quiz.chapter} Review Quiz
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-semibold tabular-nums',
              solvedCount === total
                ? 'border-pass/40 bg-pass/10 text-pass'
                : 'border-pill-line bg-pill text-muted-foreground',
            )}
          >
            {solvedCount === total && <Check className="size-3.5" aria-hidden />}
            {solvedCount} / {total} solved
          </span>
          {anyTried && (
            <button
              type="button"
              onClick={resetAll}
              className="inline-flex h-7 items-center gap-1 rounded-full border border-pill-line bg-pill px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-pill-hover hover:text-foreground"
            >
              <RotateCcw className="size-3" aria-hidden />
              Reset
            </button>
          )}
        </div>
      </div>

      <div className="space-y-4">
        {quiz.questions.map((q, idx) => {
          const p = progress[q.id] ?? { wrong: [], solved: false, lastPicked: null }
          const fb = feedbackFor(q, p)
          return (
            <div key={q.id} className="rounded-2xl border bg-card p-5">
              <div className="flex items-baseline gap-2.5">
                <span className="inline-flex h-5 shrink-0 items-center rounded-md bg-muted px-1.5 text-[11px] font-semibold text-muted-foreground tabular-nums">
                  Q{idx + 1}
                </span>
                <p className="text-[15px] leading-snug font-semibold text-foreground">
                  <InlineText text={q.prompt} />
                </p>
              </div>

              <div className="mt-4 grid gap-2" role="group" aria-label={`Question ${idx + 1} options`}>
                {KEYS.map((key) => {
                  const text = q.options[key]
                  if (!text) return null
                  const isCorrect = p.solved && key === q.correct
                  const isWrong = p.wrong.includes(key)
                  const disabled = p.solved || isWrong
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={disabled}
                      onClick={() => pick(q, key)}
                      className={cn(
                        'group flex w-full items-start gap-3 rounded-xl border px-3.5 py-2.5 text-left text-[14px] leading-snug transition-colors',
                        isCorrect
                          ? 'border-pass/50 bg-pass/10 text-foreground'
                          : isWrong
                            ? 'border-fail/40 bg-fail/8 text-muted-foreground line-through decoration-fail/40'
                            : p.solved
                              ? 'border-border/60 bg-background/40 text-muted-foreground opacity-60'
                              : 'cursor-pointer border-pill-line bg-pill text-foreground hover:border-muted-ink hover:bg-pill-hover active:bg-pill-press',
                      )}
                    >
                      <span
                        className={cn(
                          'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border text-[11px] font-semibold',
                          isCorrect
                            ? 'border-pass bg-pass text-background'
                            : isWrong
                              ? 'border-fail bg-fail text-background'
                              : 'border-pill-line bg-card text-muted-foreground group-hover:border-muted-ink group-hover:text-foreground',
                        )}
                      >
                        {isCorrect ? <Check className="size-3" strokeWidth={2.5} aria-hidden /> : isWrong ? <X className="size-3" strokeWidth={2.5} aria-hidden /> : key}
                      </span>
                      <span className="min-w-0 flex-1">
                        <InlineText text={text} />
                      </span>
                    </button>
                  )
                })}
              </div>

              {fb && (
                <div
                  role="status"
                  className={cn(
                    'mt-3.5 rounded-xl border px-3.5 py-2.5 text-[13.5px] leading-relaxed',
                    fb.kind === 'pass'
                      ? 'border-pass/30 bg-pass/8 text-foreground'
                      : 'border-fail/30 bg-fail/8 text-foreground',
                  )}
                >
                  <span className={cn('mr-1.5 font-semibold', fb.kind === 'pass' ? 'text-pass' : 'text-fail')}>
                    {fb.kind === 'pass' ? 'Correct.' : 'Not quite.'}
                  </span>
                  <InlineText text={fb.text} />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
