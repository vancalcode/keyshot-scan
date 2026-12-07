import type { InstrumentPageData } from "../market/present";
import { formatShanghai } from "../time";
import type { WorkbenchRow } from "../types";
import type { TickStore } from "./store";

/**
 * "First recognised entry" is a scanner-side timestamp, not the signal K time.
 * The key is the signal key, so the clock starts when we first saw THAT signal
 * on the entry board and never moves on later scans. A re-armed signal has a
 * different signal time and therefore gets its own clock.
 */
function entryRows(rows: WorkbenchRow[]): WorkbenchRow[] {
  return rows.filter((row) => row.column === "ENTRY" && row.signalKey);
}

function entryPage(page: InstrumentPageData): boolean {
  return page.live.column === "ENTRY" && Boolean(page.live.signal);
}

export async function stampEntryRows(rows: WorkbenchRow[], store: TickStore): Promise<void> {
  const candidates = entryRows(rows);
  if (candidates.length === 0) return;
  try {
    const found = await store.getEntryFirst(candidates.map((row) => row.signalKey as string));
    for (const row of candidates) {
      const record = found[row.signalKey as string];
      if (!record) continue;
      row.entryFirstAt = record.at;
      row.entryFirstAtMs = record.atMs;
    }
  } catch {
    // A missing clock must never blank the board.
  }
}

export async function stampEntryPage(page: InstrumentPageData, store: TickStore): Promise<void> {
  if (!entryPage(page)) return;
  const key = page.live.signal?.key;
  if (!key) return;
  try {
    const found = await store.getEntryFirst([key]);
    const record = found[key];
    if (record && page.live.signal) {
      page.live.signal.entryFirstAt = record.at;
      page.live.signal.entryFirstAtMs = record.atMs;
    }
  } catch {
    // Same as above: decoration is best-effort.
  }
}

/** Record first, then stamp, so a brand-new entry already carries its clock. */
export async function recordEntryRows(rows: WorkbenchRow[], store: TickStore, now: Date): Promise<void> {
  const candidates = entryRows(rows);
  if (candidates.length === 0) return;
  const at = formatShanghai(now, false);
  try {
    await store.markEntryFirst(candidates.map((row) => ({ key: row.signalKey as string, at, atMs: now.getTime() })));
  } catch {
    // The board is still usable without a persisted clock.
  }
  await stampEntryRows(rows, store);
}

export async function recordEntryPage(page: InstrumentPageData, store: TickStore, now: Date): Promise<void> {
  if (!entryPage(page)) return;
  const key = page.live.signal?.key;
  if (!key) return;
  try {
    await store.markEntryFirst([{ key, at: formatShanghai(now, false), atMs: now.getTime() }]);
  } catch {
    // Best-effort, see above.
  }
  await stampEntryPage(page, store);
}
