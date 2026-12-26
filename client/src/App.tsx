import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Bot, FileSpreadsheet, History, MessageSquare, RefreshCw, Sparkles, Target, WifiOff, X } from 'lucide-react';
import type { ExternalMatchesResponse, ExternalMatchSummary } from '@krikbuzz/shared';
import { useAuth } from './hooks/useAuth.js';
import { useMatchSocket } from './hooks/useMatchSocket.js';
import { usePwa } from './hooks/usePwa.js';
import { useTheme } from './hooks/useTheme.js';
import { api } from './lib/api.js';
import { Navbar } from './components/Navbar.js';
import { MatchSelectorStrip, type MatchTabCategory } from './components/MatchSelectorStrip.js';
import { ExternalMatchView } from './components/ExternalMatchView.js';
import { DetailedScorecard } from './components/DetailedScorecard.js';
import { DemoHistoryDetailView, RecentDemoResults } from './components/RecentDemoResults.js';
import { AuthModal } from './components/AuthModal.js';
import { ScoreboardCard } from './components/ScoreboardCard.js';
import { MatchInsights } from './components/MatchInsights.js';
import { WhatYouMissedBanner } from './components/WhatYouMissedBanner.js';
import { CommentaryFeed } from './components/CommentaryFeed.js';
import { PredictionsPanel } from './components/PredictionsPanel.js';
import { FanChatPanel } from './components/FanChatPanel.js';
import { AskMatchPanel } from './components/AskMatchPanel.js';
import { AdminControlsBar } from './components/AdminControlsBar.js';

type ActiveTab = 'live' | 'scorecard' | 'predictions' | 'ask';
const DEMO_MATCH_ID = 'demo';

export default function App() {
  const { user, logout } = useAuth();
  const { canInstall, installApp } = usePwa();
  const { theme, setTheme } = useTheme();
  const {
    match,
    balls,
    chatMessages,
    leaderboard,
    connectionStatus,
    lastSeq,
    initialLoading,
    error,
    reconnectAttempt,
    isOffline,
    isUsingCachedData,
    lastSavedAt,
    missedSummary,
    dismissMissedSummary,
    retryNow
  } = useMatchSocket(DEMO_MATCH_ID);

  const offlineMode = isOffline || isUsingCachedData;
  const formattedLastSaved = lastSavedAt
    ? new Date(lastSavedAt).toLocaleString([], {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
    : null;

  const [activeTab, setActiveTab] = useState<ActiveTab>('live');
  const [activeCategory, setActiveCategory] = useState<MatchTabCategory>('demo');
  const [selectedExternal, setSelectedExternal] = useState<ExternalMatchSummary | null>(null);
  const [viewingArchivedCycle, setViewingArchivedCycle] = useState<{
    cycleId: string;
    initialTab: 'scorecard' | 'commentary';
  } | null>(null);
  const [previousResultBanner, setPreviousResultBanner] = useState<{
    cycleId: string;
    cycleNumber: number;
    resultText: string;
  } | null>(null);
  const lastCompletedRef = useRef<{
    cycleId: string;
    cycleNumber: number;
    resultText: string;
  } | null>(null);
  const [externalResponse, setExternalResponse] = useState<ExternalMatchesResponse | null>(null);
  const [externalLoading, setExternalLoading] = useState(false);
  const [externalError, setExternalError] = useState<string | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');

  // Track completed Demo cycles so automatic rollover shows a smooth dismissible banner
  // without reloading, resetting tabs/forms, or pulling users off real/archived matches.
  useEffect(() => {
    if (!match) return;
    if (match.status === 'completed' && match.resultText) {
      lastCompletedRef.current = {
        cycleId: match.matchCycleId,
        cycleNumber: match.cycleNumber,
        resultText: match.resultText
      };
      return;
    }
    const prev = lastCompletedRef.current;
    if (prev && prev.cycleId !== match.matchCycleId) {
      setPreviousResultBanner(prev);
      lastCompletedRef.current = null;
    }
  }, [match]);

  const fetchExternalMatches = useCallback(async () => {
    setExternalLoading(true);
    setExternalError(null);
    try {
      const res = await api.getExternalMatches();
      setExternalResponse(res);
    } catch (err) {
      setExternalError(err instanceof Error ? err.message : 'Unable to reach real cricket data provider.');
    } finally {
      setExternalLoading(false);
    }
  }, []);

  const handleSelectCategory = useCallback(
    (cat: MatchTabCategory) => {
      setActiveCategory(cat);
      if (cat === 'demo') {
        setSelectedExternal(null);
        return;
      }
      if (!offlineMode && !externalResponse && !externalLoading) {
        void fetchExternalMatches();
      }
    },
    [offlineMode, externalResponse, externalLoading, fetchExternalMatches]
  );

  const handleSelectDemo = useCallback(() => {
    setActiveCategory('demo');
    setSelectedExternal(null);
    setViewingArchivedCycle(null);
  }, []);

  const handleSelectExternal = useCallback((ext: ExternalMatchSummary) => {
    setSelectedExternal(ext);
    setViewingArchivedCycle(null);
  }, []);

  const handleOpenArchivedCycle = useCallback(
    (cycleId: string, initialTab: 'scorecard' | 'commentary' = 'scorecard') => {
      setActiveCategory('demo');
      setSelectedExternal(null);
      setViewingArchivedCycle({ cycleId, initialTab });
    },
    []
  );

  const openAuth = useCallback((mode: 'login' | 'signup' = 'login') => {
    setAuthMode(mode);
    setAuthModalOpen(true);
  }, []);

  const closeAuth = useCallback(() => {
    setAuthModalOpen(false);
  }, []);

  return (
    <div className="min-h-screen bg-navy-950 text-slate-100 flex flex-col">
      {/* Keyboard skip link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-emerald-500 focus:px-4 focus:py-2 focus:text-xs focus:font-bold focus:text-navy-950"
      >
        Skip to live match centre
      </a>

      <Navbar
        user={user}
        connectionStatus={connectionStatus}
        lastSeq={lastSeq}
        reconnectAttempt={reconnectAttempt}
        theme={theme}
        onThemeChange={setTheme}
        canInstall={canInstall}
        onInstall={() => void installApp()}
        onOpenAuth={openAuth}
        onLogout={logout}
        onRetryConnection={retryNow}
      />

      <main id="main-content" className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6 space-y-5">
        {/* Dual-match selector strip: Demo (default) + on-demand Real Cricket categories */}
        <MatchSelectorStrip
          activeCategory={activeCategory}
          selectedMatchId={selectedExternal ? selectedExternal.id : DEMO_MATCH_ID}
          demoMatch={match}
          externalResponse={externalResponse}
          externalLoading={externalLoading}
          externalError={externalError}
          isOffline={offlineMode}
          onSelectCategory={handleSelectCategory}
          onSelectDemo={handleSelectDemo}
          onSelectExternal={handleSelectExternal}
          onRefreshExternal={() => void fetchExternalMatches()}
        />

        {selectedExternal ? (
          <ExternalMatchView
            match={selectedExternal}
            isOffline={offlineMode}
            onBackToDemo={handleSelectDemo}
          />
        ) : viewingArchivedCycle ? (
          <DemoHistoryDetailView
            matchId={DEMO_MATCH_ID}
            cycleId={viewingArchivedCycle.cycleId}
            initialTab={viewingArchivedCycle.initialTab}
            onBackToLiveDemo={handleSelectDemo}
          />
        ) : (
          <>
            {/* Dismissible previous match result banner after seamless cycle rollover */}
            {!offlineMode && previousResultBanner && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-100"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <History className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                  <span className="truncate">
                    <strong className="text-white">Cycle #{previousResultBanner.cycleNumber} finished:</strong>{' '}
                    {previousResultBanner.resultText}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleOpenArchivedCycle(previousResultBanner.cycleId, 'scorecard')}
                    className="rounded-lg bg-emerald-500 px-3 py-1 text-[11px] font-bold text-navy-950 transition hover:bg-emerald-400"
                  >
                    View Previous Match
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviousResultBanner(null)}
                    aria-label="Dismiss previous match result"
                    className="rounded-lg p-1 text-slate-300 transition hover:bg-navy-800 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
            {/* Offline cached scorecard notice */}
            {offlineMode && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-100"
              >
                <div className="flex items-start gap-2">
                  <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">
                      {match
                        ? "You're offline. Showing the last saved scorecard."
                        : "You're offline. No saved scorecard is available yet."}
                    </p>
                    {match && (
                      <p className="text-[11px] text-amber-200/80 tabular-nums">
                        {formattedLastSaved ? `Last updated: ${formattedLastSaved}` : 'Saved locally'} · Match cycle: {match.matchCycleId}
                      </p>
                    )}
                  </div>
                </div>
                {!isOffline && (
                  <button
                    type="button"
                    onClick={retryNow}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/20 px-3 py-1.5 font-semibold text-amber-100 transition hover:bg-amber-500/30"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Retry sync
                  </button>
                )}
              </div>
            )}

            {/* Error banner with retry */}
            {error && !offlineMode && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
              >
                <span className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                  {error}
                </span>
                <button
                  type="button"
                  onClick={retryNow}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500/20 px-3 py-1.5 font-semibold text-rose-100 transition hover:bg-rose-500/30"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Reconnect
                </button>
              </div>
            )}

            {/* What You Missed — cricket summary after genuine reconnect */}
            {!offlineMode && missedSummary && (
              <WhatYouMissedBanner summary={missedSummary} onDismiss={dismissMissedSummary} />
            )}

            {/* Admin controls (visible only to authenticated admins) */}
            {user?.role === 'admin' && <AdminControlsBar matchId={DEMO_MATCH_ID} isOffline={offlineMode} />}

            {/* Prominent live / saved offline scoreboard */}
            <ScoreboardCard
              match={match}
              recentBalls={balls}
              loading={initialLoading}
              isOffline={offlineMode}
              lastSavedAt={lastSavedAt}
            />

            {/* Compact collapsible Match Insights (Explain Score · Chase · Momentum, zero AI) */}
            <MatchInsights match={match} balls={balls} isOffline={offlineMode} />

            {/* Section tabs (mobile-first, accessible) */}
            <div
              className="flex flex-wrap items-center gap-2 border-b border-slate-800/80 pb-3"
              role="tablist"
              aria-label="Match centre sections"
            >
              {(
                [
                  { id: 'live', label: 'Commentary & Chat', Icon: Sparkles },
                  { id: 'scorecard', label: 'Scorecard', Icon: FileSpreadsheet },
                  { id: 'predictions', label: 'Predictions & Board', Icon: Target },
                  { id: 'ask', label: 'Ask the Match', Icon: Bot }
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(id)}
                    className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition ${
                      active
                        ? 'bg-emerald-500 text-navy-950 shadow-lg shadow-emerald-950/50'
                        : 'bg-navy-900 text-slate-300 border border-slate-800 hover:border-slate-600 hover:text-white'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {/* Tab panels — AskMatchPanel stays mounted (hidden via CSS) so tab switches never wipe Q&A history */}
            {activeTab === 'live' && (
              <div className="grid gap-4 lg:grid-cols-[1.25fr_1fr]" role="tabpanel" aria-label="Commentary and Fan Chat">
                <CommentaryFeed balls={balls} loading={initialLoading} isOffline={offlineMode} />
                <FanChatPanel
                  matchId={DEMO_MATCH_ID}
                  messages={chatMessages}
                  onOpenAuth={() => openAuth('login')}
                  isOffline={offlineMode}
                />
              </div>
            )}

            {activeTab === 'scorecard' && (
              <div role="tabpanel" aria-label="Detailed Scorecard">
                <DetailedScorecard match={match} isOffline={offlineMode} />
              </div>
            )}

            {activeTab === 'predictions' && (
              <div role="tabpanel" aria-label="Predictions and Leaderboard">
                <PredictionsPanel
                  matchId={DEMO_MATCH_ID}
                  match={match}
                  leaderboard={leaderboard}
                  onOpenAuth={() => openAuth('login')}
                  isOffline={offlineMode}
                />
              </div>
            )}

            <div
              role="tabpanel"
              aria-label="Ask the Match"
              className={activeTab === 'ask' ? '' : 'hidden'}
            >
              <AskMatchPanel
                matchId={DEMO_MATCH_ID}
                matchCycleId={match?.matchCycleId ?? null}
                isOffline={offlineMode}
                currentSnapshotLabel={
                  match
                    ? (() => {
                        const activeInn =
                          match.currentInnings === 2 && match.innings[1]
                            ? match.innings[1]
                            : match.innings[0];
                        return `Inn ${match.currentInnings} · ${activeInn.runs}/${activeInn.wickets} (${activeInn.overs})`;
                      })()
                    : null
                }
              />
            </div>

            {/* Recent completed Demo cycles (strictly separate from real CricketData.org results) */}
            <RecentDemoResults
              matchId={DEMO_MATCH_ID}
              currentCycleId={match?.matchCycleId ?? null}
              isOffline={offlineMode}
              onOpenCycle={handleOpenArchivedCycle}
            />
          </>
        )}
      </main>

      <footer className="mt-8 border-t border-slate-800/70 bg-navy-950/80 py-4 text-center text-[11px] text-slate-500">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4">
          <span>Krikbuzz Live · India AI Open Round 2</span>
          <span className="hidden sm:inline" aria-hidden="true">•</span>
          <span className="inline-flex items-center gap-1">
            <MessageSquare className="h-3 w-3" aria-hidden="true" />
            Real-time WebSocket hub + MongoDB persistence + Gemini AI
          </span>
        </div>
      </footer>

      <AuthModal
        isOpen={authModalOpen}
        initialMode={authMode}
        onClose={closeAuth}
        isOffline={offlineMode}
      />
    </div>
  );
}
