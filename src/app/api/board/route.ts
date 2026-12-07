import { stampEntryRows } from "@/lib/server/entry-first";
import { createStore } from "@/lib/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The last board this server wrote, plus its age. The workbench calls this when
 * it is mounted again (Back from a symbol page): a board younger than
 * BOARD_MAX_AGE_MS is painted as-is, so returning never waits for a rescan.
 * `null` means "nothing usable, scan yourself".
 */
const BOARD_MAX_AGE_MS = 5 * 60 * 1000;

export async function GET() {
  const store = createStore();
  const stored = await store.getBoard().catch(() => null);
  if (!stored) return Response.json({ board: null, savedAt: null });
  const ageMs = Date.now() - stored.savedAt;
  // A stale board is still returned, with its timestamp, so the client can show
  // it while scanning instead of an empty screen.
  await stampEntryRows(stored.board.rows, store);
  return Response.json({
    board: stored.board,
    savedAt: stored.savedAt,
    ageMs,
    fresh: Number.isFinite(ageMs) && ageMs < BOARD_MAX_AGE_MS,
  });
}
