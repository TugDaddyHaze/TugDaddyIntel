"use client";

import React, { useEffect, useState } from "react";
import { AlertTriangle, RefreshCw, Terminal } from "lucide-react";
import { Button, TelemetryPanel, cn } from "@/design-system";
import {
  getActiveDataMode,
  setRuntimeDataMode,
  subscribeDataMode,
} from "./api";
import { emitTelemetryRefresh } from "./telemetryBus";

export interface TelemetrySkeletonProps {
  lines?: number;
  heightClass?: string;
  className?: string;
}

export function TelemetrySkeleton({
  lines = 3,
  heightClass = "min-h-[180px]",
  className,
}: TelemetrySkeletonProps) {
  return (
    <TelemetryPanel
      variant="obsidian"
      className={cn("animate-pulse", heightClass, className)}
      aria-busy="true"
      aria-label="Loading telemetry data"
    >
      <div className="space-y-3">
        <div className="h-3 w-28 rounded bg-white/[0.07]" />
        <div className="h-6 w-3/4 rounded bg-white/[0.08]" />
        {Array.from({ length: lines }).map((_, idx) => (
          <div
            key={idx}
            className="h-3 rounded bg-white/[0.05]"
            style={{ width: `${92 - idx * 14}%` }}
          />
        ))}
      </div>
    </TelemetryPanel>
  );
}

export interface TelemetryErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  className?: string;
}

export function TelemetryErrorState({
  title = "Telemetry Feed Unavailable",
  message,
  onRetry,
  className,
}: TelemetryErrorStateProps) {
  const [activeMode, setActiveMode] = useState(() => getActiveDataMode());

  useEffect(() => {
    setActiveMode(getActiveDataMode());
    return subscribeDataMode(() => setActiveMode(getActiveDataMode()));
  }, []);

  const handleToggleMode = () => {
    const nextMode = activeMode === "api" ? "static" : "api";
    setRuntimeDataMode(nextMode);
    emitTelemetryRefresh();
    onRetry?.();
  };

  return (
    <TelemetryPanel
      variant="obsidian"
      className={cn("flex flex-col items-center justify-center py-12 text-center", className)}
      role="alert"
    >
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-400">
        <AlertTriangle className="h-5 w-5" aria-hidden="true" />
      </div>
      <h2 className="font-display text-xl text-[var(--text-primary)]">{title}</h2>
      <p className="mt-1.5 max-w-md text-sm text-[var(--text-secondary)]">{message}</p>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        {onRetry && (
          <Button
            variant="primary"
            size="sm"
            onClick={onRetry}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Retry Feed
          </Button>
        )}
        <button
          type="button"
          onClick={handleToggleMode}
          data-testid="error-data-mode-toggle"
          title={
            activeMode === "api"
              ? "Switch to Static Snapshot mode (/data)"
              : "Switch back to Live API mode (/api/v1)"
          }
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-inset)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
        >
          <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
          Mode: {activeMode === "api" ? "LIVE API" : "STATIC"}
          <span className="text-[var(--text-muted)]">
            · Switch to {activeMode === "api" ? "STATIC" : "LIVE API"}
          </span>
        </button>
      </div>
    </TelemetryPanel>
  );
}
