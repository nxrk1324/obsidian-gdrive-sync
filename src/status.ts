// Pure status-bar state + formatting (unit-testable, no Obsidian imports).
import type { Translator } from "./i18n";

export type SyncPhase = "idle" | "syncing" | "error" | "not-signed-in";

export interface SyncStatus {
  phase: SyncPhase;
  /** Epoch ms of last successful sync, 0 = never. */
  lastSyncAt: number;
  /** Human-readable last result line. */
  lastResult: string;
  lastError: string;
  conflictCount: number;
}

export const initialStatus: SyncStatus = {
  phase: "idle",
  lastSyncAt: 0,
  lastResult: "",
  lastError: "",
  conflictCount: 0,
};

export function formatClock(epochMs: number): string {
  const d = new Date(epochMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** One-line status bar text. Conflicts outrank the synced timestamp. */
export function statusBarText(status: SyncStatus, t: Translator): string {
  if (status.phase === "syncing") return t("statusSyncing");
  if (status.phase === "not-signed-in") return t("statusNotSignedIn");
  if (status.conflictCount > 0)
    return t("statusConflicts", { count: status.conflictCount });
  if (status.phase === "error") return t("statusError");
  if (status.lastSyncAt > 0)
    return t("statusSynced", { time: formatClock(status.lastSyncAt) });
  return t("statusIdle");
}
