import type { SignalOutcome } from "../types";
import type { TickStore } from "./store";

/**
 * A finished (or still-open) signal as shown in the detail page's history list.
 * The journal stores the price plan and the outcome; the first-recognised-entry
 * clock lives in the entryFirst hash, so we join the two by the signal key.
 */
export interface SignalHistoryItem {
  key: string;
  side: string;
  layer: string;
  signalTime?: string;
  entry?: number;
  stop?: number;
  targets: { price: number; label: string }[];
  openedAt: string;
  openedAtMs: number;
  closedAt?: string;
  closedAtMs?: number;
  outcome?: SignalOutcome;
  status: "active" | "closed";
  score: number;
  /** Shanghai wall clock when the scanner first saw this signal in ENTRY. */
  entryFirstAt?: string;
  entryFirstAtMs?: number;
}

/**
 * Signals this instrument has had, newest first. `skipKey` removes the signal
 * that is currently on the board so the history list never repeats the live
 * card. Everything is best-effort: an empty journal simply hides the section.
 */
export async function loadSignalHistory(
  id: string,
  store: TickStore,
  options: { skipKey?: string; limit?: number } = {},
): Promise<SignalHistoryItem[]> {
  const { skipKey, limit = 5 } = options;
  const journal = await store.getJournal().catch(() => []);
  const mine = journal
    .filter((record) => record.id === id && record.key !== skipKey)
    .sort((a, b) => b.openedAtMs - a.openedAtMs)
    .slice(0, limit);
  if (mine.length === 0) return [];

  const firsts = await store
    .getEntryFirst(mine.map((record) => record.key))
    .catch((): Record<string, { at: string; atMs: number }> => ({}));
  return mine.map((record) => {
    const first = firsts[record.key];
    return {
      key: record.key,
      side: record.side,
      layer: record.layer,
      signalTime: record.signalTime,
      entry: record.entry,
      stop: record.stop,
      targets: record.targets,
      openedAt: record.openedAt,
      openedAtMs: record.openedAtMs,
      closedAt: record.closedAt,
      closedAtMs: record.closedAtMs,
      outcome: record.outcome,
      status: record.status,
      score: record.score,
      entryFirstAt: first?.at,
      entryFirstAtMs: first?.atMs,
    };
  });
}

const OUTCOME_LABEL: Record<SignalOutcome, string> = {
  stopped: "打到止损",
  target: "目标达成",
  invalidated: "结构作废",
  broken: "真破位",
  demoted: "降级回观察",
};

/** Short, factual end-of-signal line; never claims a P&L we did not track. */
export function historyOutcomeLabel(item: SignalHistoryItem): string {
  if (item.status === "active") return "进行中";
  return item.outcome ? OUTCOME_LABEL[item.outcome] : "已结束";
}
