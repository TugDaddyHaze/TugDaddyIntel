"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AnimatePresence, m } from "motion/react";
import {
  Activity,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  GitBranch,
  KeyRound,
  Play,
  RefreshCw,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";
import type {
  OpsStatusResponse,
  PipelineMode,
  PipelineRunLog,
  SportFilter,
} from "@contracts/types";
import {
  BRAND,
  Badge,
  Button,
  SPORT_META,
  SPORT_ORDER,
  cn,
  formatPct,
} from "@/design-system";
import {
  STATIC_DATA_BASE_URL,
  getActiveDataMode,
  getOpsStatus,
  setRuntimeDataMode,
  subscribeDataMode,
  triggerOpsRefresh,
} from "./api";
import { emitTelemetryRefresh } from "./telemetryBus";

export interface OpsDrawerProps {
  open: boolean;
  onClose: () => void;
  status: OpsStatusResponse | null;
  onStatusUpdated: (next: OpsStatusResponse) => void;
}

function formatUtcTimestamp(iso: string | null): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }) + " UTC";
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function getRunStatusVariant(
  status: PipelineRunLog["status"]
): "positive" | "warning" | "negative" | "info" {
  switch (status) {
    case "succeeded":
      return "positive";
    case "partial":
      return "warning";
    case "failed":
      return "negative";
    case "running":
      return "info";
  }
}

export function OpsDrawer({
  open,
  onClose,
  status,
  onStatusUpdated,
}: OpsDrawerProps) {
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [triggering, setTriggering] = useState(false);
  const [triggerSport, setTriggerSport] = useState<SportFilter>("all");
  const [triggerMode, setTriggerMode] = useState<PipelineMode>("auto");
  const [opsKey, setOpsKey] = useState("");
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const fetchLatestStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const next = await getOpsStatus();
      onStatusUpdated(next);
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to load pipeline telemetry",
      });
    } finally {
      setLoadingStatus(false);
    }
  }, [onStatusUpdated]);

  useEffect(() => {
    if (!open) return;
    void fetchLatestStatus();
  }, [open, fetchLatestStatus]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const handleTriggerRefresh = async () => {
    setTriggering(true);
    setFeedback(null);
    try {
      const res = await triggerOpsRefresh(
        { sport: triggerSport, mode: triggerMode },
        opsKey || undefined
      );
      setFeedback({
        kind: "success",
        text: `Cycle ${res.run.run_id.slice(0, 8)} ${res.run.status} in ${formatDurationMs(res.run.duration_ms)} (${res.run.records_ingested} records, ${res.run.articles_published} stories, ${res.run.cards_published} cards).`,
      });
      await fetchLatestStatus();
      emitTelemetryRefresh();
    } catch (err) {
      setFeedback({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to trigger refresh cycle",
      });
    } finally {
      setTriggering(false);
    }
  };

  const handleStaticReload = async () => {
    setFeedback(null);
    await fetchLatestStatus();
    emitTelemetryRefresh();
    setFeedback({
      kind: "success",
      text: "Reloaded latest static JSON snapshots from feed.",
    });
  };

  const [activeMode, setActiveMode] = useState(() => getActiveDataMode());

  useEffect(() => {
    setActiveMode(getActiveDataMode());
    return subscribeDataMode(() => setActiveMode(getActiveDataMode()));
  }, []);

  const handleToggleDataMode = async () => {
    const nextMode = activeMode === "api" ? "static" : "api";
    setRuntimeDataMode(nextMode);
    setActiveMode(nextMode);
    setFeedback({
      kind: "success",
      text:
        nextMode === "static"
          ? `Switched to STATIC mode (${STATIC_DATA_BASE_URL} + Browser Web Worker).`
          : "Switched to LIVE API mode (/api/v1 proxy).",
    });
    emitTelemetryRefresh();
    try {
      const next = await getOpsStatus();
      onStatusUpdated(next);
    } catch {
      // Allow UI to continue smoothly if switching modes.
    }
  };

  const apiEnabled = activeMode === "api";
  const actionsUrl = status?.github_actions_url || BRAND.defaultGithubActionsUrl;
  const passRatePct = status ? status.total_fact_audit_pass_rate : 100;

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="Autonomous Pipeline Operations Drawer"
          data-testid="ops-drawer"
        >
          {/* Backdrop */}
          <m.button
            type="button"
            aria-label="Close pipeline operations drawer"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/70 backdrop-blur-sm"
          />

          {/* Slide-Over Panel */}
          <m.aside
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 360, damping: 36 }}
            className="telemetry-scrollbar relative z-10 flex h-full w-full max-w-lg flex-col overflow-x-hidden overflow-y-auto border-l border-[var(--border-strong)] bg-[#0A0E17] shadow-2xl"
          >
            {/* Header */}
            <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] bg-[#0A0E17]/95 px-5 py-4 backdrop-blur-md">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Activity
                    className="h-4 w-4 text-[var(--accent-primary)]"
                    aria-hidden="true"
                  />
                  <h2 className="font-display text-xl text-[var(--text-primary)]">
                    Autonomous Ops Telemetry
                  </h2>
                </div>
                <p className="mt-0.5 font-mono text-[10px] uppercase tracking-widest text-[var(--text-muted)]">
                  {BRAND.name} {BRAND.version} · DuckDB Lakehouse &amp; Grounding Audit
                </p>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close Ops Drawer"
                data-testid="ops-drawer-close"
                className="telemetry-focus inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex flex-1 flex-col gap-5 p-5">
              {/* Top Health & Mode Telemetry */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3">
                  <div className="telemetry-kicker">DATA FEED MODE</div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleToggleDataMode()}
                      data-testid="ops-data-mode-toggle"
                      title="Click to switch between LIVE API and STATIC snapshot mode"
                      className="telemetry-focus rounded-full transition-opacity hover:opacity-85"
                    >
                      <Badge
                        variant={apiEnabled ? "info" : "positive"}
                        size="sm"
                        data-testid="ops-data-mode-badge"
                      >
                        {apiEnabled ? "Mode: LIVE API" : "Mode: STATIC ($0/mo)"}
                      </Badge>
                    </button>
                  </div>
                  <div className="mt-1.5 truncate font-mono text-[10px] text-[var(--text-muted)]">
                    {apiEnabled
                      ? "Tap badge to switch → STATIC"
                      : `Tap badge to switch → LIVE API (${STATIC_DATA_BASE_URL})`}
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3">
                  <div className="telemetry-kicker">FACT GROUNDING GATE</div>
                  <div className="mt-1.5 flex items-baseline gap-1.5">
                    <ShieldCheck
                      className="h-4 w-4 shrink-0 text-emerald-400"
                      aria-hidden="true"
                    />
                    <span className="font-mono text-lg font-bold tabular-nums text-emerald-400">
                      {formatPct(passRatePct, 1)}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-[var(--text-muted)]">
                    Health:{" "}
                    <span className="uppercase text-[var(--text-secondary)]">
                      {status?.health ?? "checking"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Dual-Mode Refresh Control */}
              {apiEnabled ? (
                <div className="rounded-xl border border-[var(--accent-border)] bg-[var(--bg-surface)] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="telemetry-kicker text-[var(--text-secondary)]">
                      MANUAL PIPELINE DISPATCH
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowKeyInput((prev) => !prev)}
                      className="telemetry-focus inline-flex items-center gap-1 font-mono text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      <KeyRound className="h-3 w-3" />
                      {showKeyInput ? "Hide Key" : "X-Ops-Key"}
                    </button>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="font-mono text-[10px] uppercase text-[var(--text-muted)]">
                        League Scope
                      </span>
                      <select
                        value={triggerSport}
                        onChange={(e) => setTriggerSport(e.target.value as SportFilter)}
                        className="telemetry-focus h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-inset)] px-2.5 font-mono text-xs text-[var(--text-primary)]"
                      >
                        {SPORT_ORDER.map((s) => (
                          <option key={s} value={s}>
                            {SPORT_META[s].label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="flex flex-col gap-1">
                      <span className="font-mono text-[10px] uppercase text-[var(--text-muted)]">
                        Ingest Mode
                      </span>
                      <select
                        value={triggerMode}
                        onChange={(e) => setTriggerMode(e.target.value as PipelineMode)}
                        className="telemetry-focus h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-inset)] px-2.5 font-mono text-xs text-[var(--text-primary)]"
                      >
                        <option value="auto">Auto (Live + Fallback)</option>
                        <option value="replay">Replay (Deterministic)</option>
                        <option value="live">Live Only</option>
                      </select>
                    </label>
                  </div>

                  {showKeyInput && (
                    <label className="mt-2.5 flex flex-col gap-1">
                      <span className="font-mono text-[10px] uppercase text-[var(--text-muted)]">
                        Optional X-Ops-Key Header
                      </span>
                      <input
                        type="password"
                        value={opsKey}
                        onChange={(e) => setOpsKey(e.target.value)}
                        placeholder="Leave blank if OPS_API_KEY is unset"
                        autoComplete="off"
                        className="telemetry-focus h-9 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-inset)] px-3 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                      />
                    </label>
                  )}

                  <div className="mt-3 flex min-w-0 items-center gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      loading={triggering}
                      onClick={handleTriggerRefresh}
                      data-testid="ops-trigger-btn"
                      leftIcon={<Play className="h-3.5 w-3.5" />}
                      className="min-w-0 flex-1"
                    >
                      Run Refresh Cycle
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={loadingStatus}
                      onClick={() => void fetchLatestStatus()}
                      aria-label="Reload ops status"
                      className="shrink-0"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ) : (
                <div
                  data-testid="ops-static-banner"
                  className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <GitBranch
                        className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400"
                        aria-hidden="true"
                      />
                      <div>
                        <div className="font-mono text-xs font-semibold text-emerald-300">
                          Automated via GitHub Actions ($0/mo Static Feed)
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                          Scheduled workflows ingest NFL, NBA, MLB &amp; NHL data, build 70/30
                          portfolios, validate 100% fact-grounding, and publish static JSON
                          snapshots with zero server cost.
                        </p>
                      </div>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <a
                      href={actionsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="telemetry-focus inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 font-mono text-xs font-medium text-emerald-300 transition-colors hover:bg-emerald-500/25"
                    >
                      <span>View Workflow Runs</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={loadingStatus}
                      onClick={() => void handleStaticReload()}
                      leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                    >
                      Reload Snapshots
                    </Button>
                  </div>
                </div>
              )}

              {feedback && (
                <div
                  role="status"
                  className={cn(
                    "flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs",
                    feedback.kind === "success"
                      ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
                      : "border-rose-500/35 bg-rose-500/10 text-rose-300"
                  )}
                >
                  {feedback.kind === "success" ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                  ) : (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  )}
                  <span>{feedback.text}</span>
                </div>
              )}

              {/* Per-League Warehouse Counts */}
              <div>
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="telemetry-kicker flex items-center gap-1.5">
                    <Database className="h-3.5 w-3.5" aria-hidden="true" />
                    PER-LEAGUE WAREHOUSE FRESHNESS
                  </span>
                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                    4 LEAGUES
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {(status?.leagues ?? []).map((league) => {
                    const meta = SPORT_META[league.league_id];
                    return (
                      <div
                        key={league.league_id}
                        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <Badge variant="league" league={league.league_id} size="xs">
                            {meta.shortLabel}
                          </Badge>
                          <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                            {formatUtcTimestamp(league.last_updated_utc)}
                          </span>
                        </div>
                        <div className="mt-2.5 grid grid-cols-3 gap-1.5 font-mono text-[10px] tabular-nums">
                          <div className="rounded bg-[var(--bg-inset)] px-2 py-1">
                            <div className="text-[9px] text-[var(--text-muted)]">GAMES</div>
                            <div className="font-semibold text-[var(--text-primary)]">
                              {league.games_count}
                            </div>
                          </div>
                          <div className="rounded bg-[var(--bg-inset)] px-2 py-1">
                            <div className="text-[9px] text-[var(--text-muted)]">STORIES</div>
                            <div className="font-semibold text-[var(--text-primary)]">
                              {league.articles_published}
                            </div>
                          </div>
                          <div className="rounded bg-[var(--bg-inset)] px-2 py-1">
                            <div className="text-[9px] text-[var(--text-muted)]">CARDS</div>
                            <div className="font-semibold text-[var(--text-primary)]">
                              {league.cards_published}
                            </div>
                          </div>
                        </div>
                        <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                          <span>{league.player_stats_count.toLocaleString()} stat rows</span>
                          <span>{league.anomalies_count} anomalies</span>
                        </div>
                      </div>
                    );
                  })}
                  {(!status || status.leagues.length === 0) && (
                    <div className="col-span-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-center font-mono text-xs text-[var(--text-muted)]">
                      {loadingStatus
                        ? "Fetching warehouse counts..."
                        : "No league freshness telemetry reported yet."}
                    </div>
                  )}
                </div>
              </div>

              {/* Recent Pipeline Run Logs */}
              <div>
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="telemetry-kicker flex items-center gap-1.5">
                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    RECENT PIPELINE EXECUTIONS
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                    {status?.recent_runs.length ?? 0} RUNS
                  </span>
                </div>

                <div className="space-y-2">
                  {(status?.recent_runs ?? []).slice(0, 8).map((run) => (
                    <div
                      key={run.run_id}
                      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <Badge variant={getRunStatusVariant(run.status)} size="xs">
                            {run.status.toUpperCase()}
                          </Badge>
                          <Badge variant="league" league={run.league_scope} size="xs">
                            {run.league_scope.toUpperCase()}
                          </Badge>
                          <span className="font-mono text-[10px] text-[var(--text-muted)]">
                            {run.mode} · {run.triggered_by}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)]">
                          {formatDurationMs(run.duration_ms)}
                        </span>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]">
                        <span>{run.records_ingested.toLocaleString()} ingested</span>
                        <span>{run.portfolios_built} portfolios</span>
                        <span>{run.articles_published} stories</span>
                        <span>{run.cards_published} cards</span>
                        <span className="text-emerald-400">
                          {formatPct(run.fact_audit_pass_rate, 0)} grounded
                        </span>
                      </div>

                      <div className="mt-1.5 font-mono text-[10px] text-[var(--text-muted)]">
                        {formatUtcTimestamp(run.started_at_utc)}
                      </div>

                      {run.error_message && (
                        <p className="mt-1.5 rounded bg-rose-500/10 px-2 py-1 font-mono text-[10px] text-rose-300">
                          {run.error_message}
                        </p>
                      )}
                    </div>
                  ))}
                  {(!status || status.recent_runs.length === 0) && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-center font-mono text-xs text-[var(--text-muted)]">
                      No pipeline runs recorded yet.
                    </div>
                  )}
                </div>
              </div>
            </div>
          </m.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
