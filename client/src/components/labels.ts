import type { IssueSeverity, SegmentStatus } from "../../../shared/types.ts";

export const STATUS_LABEL: Record<SegmentStatus, string> = {
  verified: "Verified",
  incomplete: "Depends on an unproven step",
  sorry: "Not proven",
  error: "Lean error",
  unchecked: "Not checked",
  assumed: "Assumed, not proved",
};

export const SEVERITY_LABEL: Record<IssueSeverity, string> = {
  error: "Error",
  gap: "Gap",
  note: "Note",
};

export const SEVERITY_ORDER: Record<IssueSeverity, number> = { error: 0, gap: 1, note: 2 };

export function lineLabel(start: number, end: number): string {
  if (!start) return "whole document";
  return start === end ? `line ${start}` : `lines ${start}–${end}`;
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

export function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);
}

export function formatCost(usd: number): string {
  return usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`;
}
