import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, MessageSquare, Send, ShieldCheck } from 'lucide-react';
import type { ChatMessagePayload } from '@krikbuzz/shared';
import { api, ApiError } from '../lib/api.js';
import { useAuth } from '../hooks/useAuth.js';

interface FanChatPanelProps {
  matchId: string;
  messages: ChatMessagePayload[];
  onOpenAuth: () => void;
  isOffline?: boolean;
}

export function FanChatPanel({ matchId, messages, onOpenAuth, isOffline = false }: FanChatPanelProps) {
  const { user } = useAuth();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ status?: number; text: string } | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isOffline) return;
    if (!user) {
      onOpenAuth();
      return;
    }
    const clean = text.trim();
    if (!clean) return;

    setSending(true);
    setError(null);
    try {
      await api.sendChatMessage(matchId, clean);
      setText('');
    } catch (err) {
      if (err instanceof ApiError) {
        setError({ status: err.status, text: err.message });
      } else {
        setError({ text: err instanceof Error ? err.message : 'Unable to send message.' });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="glass-card flex h-[480px] flex-col rounded-2xl overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-800/80 px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          <h2 className="text-sm font-bold text-white">Live Fan Chat</h2>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
          AI Moderated
        </span>
      </div>

      <div
        className="custom-scroll flex-1 overflow-y-auto p-3 sm:p-4 space-y-2.5"
        role="log"
        aria-live="polite"
        aria-label="Fan chat messages"
      >
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center px-4">
            <MessageSquare className="h-8 w-8 text-slate-600 mb-2" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-300">No messages yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Start cheering! Max 5 messages per 10 seconds. Abusive messages are blocked by AI.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = user?.id === msg.userId;
            return (
              <div
                key={msg.id}
                className={`rounded-xl border px-3 py-2 text-xs animate-slide-in ${
                  isMine
                    ? 'border-emerald-500/30 bg-emerald-500/10'
                    : 'border-slate-800/80 bg-navy-950/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-bold text-slate-200 truncate">
                    {msg.userName}
                    {msg.userRole === 'admin' && (
                      <span className="ml-1.5 rounded bg-amber-500/20 px-1 py-0.5 text-[9px] font-bold uppercase text-amber-300">
                        Admin
                      </span>
                    )}
                  </span>
                  <time className="shrink-0 text-[10px] text-slate-500" dateTime={msg.createdAt}>
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit'
                    })}
                  </time>
                </div>
                <p className="mt-1 break-words text-slate-100 leading-relaxed">{msg.text}</p>
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>

      <div className="border-t border-slate-800/80 bg-navy-950/70 p-3">
        {error && (
          <div
            role="alert"
            className={`mb-2 flex items-start gap-2 rounded-lg border px-2.5 py-2 text-[11px] ${
              error.status === 422
                ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                : error.status === 429
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                  : 'border-slate-700 bg-navy-850 text-slate-300'
            }`}
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{error.text}</span>
          </div>
        )}

        <form onSubmit={handleSend} className="flex items-center gap-2">
          <input
            type="text"
            value={text}
            maxLength={300}
            disabled={isOffline}
            onChange={(e) => setText(e.target.value)}
            placeholder={
              isOffline
                ? 'Fan chat is unavailable while offline.'
                : user
                  ? 'Cheer your team...'
                  : 'Sign in to join fan chat...'
            }
            aria-label="Chat message"
            className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-navy-900 px-3 py-2 text-xs text-white placeholder-slate-500 transition focus:border-emerald-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={isOffline || sending || (Boolean(user) && !text.trim())}
            aria-label="Send message"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500 text-navy-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
        <p className="mt-1.5 text-[10px] text-slate-500">
          {isOffline
            ? 'Offline — reconnect to send moderated fan chat messages.'
            : `Limit: 5 messages / 10s · ${text.length}/300 chars`}
        </p>
      </div>
    </section>
  );
}
