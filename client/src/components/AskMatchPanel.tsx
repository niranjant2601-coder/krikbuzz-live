import React, { useEffect, useRef, useState } from 'react';
import { Bot, Loader2, Send, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api.js';

interface AskEntry {
  id: string;
  question: string;
  answer: string;
  provider: string;
  refused: boolean;
  snapshotLabel: string;
}

interface AskMatchPanelProps {
  matchId: string;
  matchCycleId?: string | null;
  currentSnapshotLabel?: string | null;
  isOffline?: boolean;
}

const SUGGESTIONS = [
  'Who is the current top scorer?',
  'What is the current score?',
  'How many boundaries were scored?',
  'What happened in the last over?',
  'Who is the best-performing bowler?',
  'What is the current run rate?'
];

export function AskMatchPanel({
  matchId,
  matchCycleId = null,
  currentSnapshotLabel = null,
  isOffline = false
}: AskMatchPanelProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<AskEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [cycleResetNotice, setCycleResetNotice] = useState(false);

  const activeCycleRef = useRef<string | null>(matchCycleId);
  const activeReqIdRef = useRef<number>(0);

  // Clear stale answers ONLY when a new match cycle genuinely starts (never on delivery ticks or tab switches)
  useEffect(() => {
    const prevCycle = activeCycleRef.current;
    activeCycleRef.current = matchCycleId;

    if (prevCycle && matchCycleId && prevCycle !== matchCycleId) {
      activeReqIdRef.current += 1; // Invalidate any in-flight request from previous cycle
      setHistory([]);
      setLoading(false);
      setError(null);
      setCycleResetNotice(true);
    }
  }, [matchCycleId]);

  const ask = async (q: string) => {
    const clean = q.trim();
    if (!clean || loading || isOffline) return;

    const requestCycleId = activeCycleRef.current;
    const requestId = ++activeReqIdRef.current;
    const askedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const snapshotLabel = currentSnapshotLabel
      ? `Snapshot ${askedAt} · ${currentSnapshotLabel}`
      : `Snapshot ${askedAt}`;

    setLoading(true);
    setError(null);
    setCycleResetNotice(false);
    try {
      const res = await api.askMatch(matchId, clean);
      // Ignore delayed response if a new match cycle began while waiting
      if (requestId !== activeReqIdRef.current || requestCycleId !== activeCycleRef.current) {
        return;
      }
      setHistory((prev) => [
        {
          id: `${Date.now()}-${requestId}`,
          question: clean,
          answer: res.answer,
          provider: res.provider,
          refused: res.refused,
          snapshotLabel
        },
        ...prev
      ]);
      setQuestion('');
    } catch (err) {
      if (requestId !== activeReqIdRef.current || requestCycleId !== activeCycleRef.current) {
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to ask match right now.');
    } finally {
      if (requestId === activeReqIdRef.current && requestCycleId === activeCycleRef.current) {
        setLoading(false);
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void ask(question);
  };

  return (
    <section className="glass-card rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Bot className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          <h2 className="text-sm font-bold text-white">Ask the Match</h2>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/10 px-2.5 py-0.5 text-[10px] font-semibold text-sky-300">
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          Grounded in live MongoDB stats
        </span>
      </div>

      <p className="mt-2 text-xs text-slate-400">
        Answers are verified against deterministic match stats. Unsupported questions are politely refused.
      </p>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            disabled={loading || isOffline}
            onClick={() => void ask(s)}
            className="rounded-full border border-slate-700 bg-navy-950/70 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-50"
          >
            {s}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="mt-4 flex gap-2">
        <input
          type="text"
          value={question}
          maxLength={400}
          disabled={isOffline}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={
            isOffline
              ? 'Ask the Match requires an internet connection.'
              : 'Ask about score, run rate, top scorer, last over...'
          }
          aria-label="Ask the match question"
          className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-navy-950 px-3.5 py-2.5 text-xs text-white placeholder-slate-500 transition focus:border-emerald-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
        />
        <button
          type="submit"
          disabled={isOffline || loading || !question.trim()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-navy-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Send className="h-4 w-4" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">Ask</span>
        </button>
      </form>

      {error && (
        <p role="alert" className="mt-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
          {error}
        </p>
      )}

      {cycleResetNotice && (
        <p role="status" className="mt-3 rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-200">
          A new match cycle has started. Previous match Q&amp;A was cleared so answers always reflect the current match.
        </p>
      )}

      <div className="mt-4 space-y-2.5">
        {history.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
            Click a quick question above or type your own to query the live match.
          </div>
        ) : (
          history.map((item) => (
            <article
              key={item.id}
              className="rounded-xl border border-slate-800/80 bg-navy-950/70 p-3.5 animate-slide-in"
            >
              <p className="text-xs font-semibold text-emerald-300">{item.question}</p>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-100">{item.answer}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                <span className="rounded bg-navy-800 px-1.5 py-0.5 font-semibold text-slate-300">
                  {item.refused
                    ? 'Grounded refusal'
                    : item.provider === 'gemini'
                      ? 'Gemini (verified facts)'
                      : 'Deterministic DB stats'}
                </span>
                <span className="tabular-nums text-slate-400">{item.snapshotLabel}</span>
              </div>
            </article>
          ))
        )}
      </div>
    </section>
  );
}
