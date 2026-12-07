import { Workbench } from "@/components/workbench";
import { openGroups } from "@/lib/sessions";
import { SNAPSHOT_BOARD } from "@/lib/snapshot";
import { stampEntryRows } from "@/lib/server/entry-first";
import { createStore } from "@/lib/server/store";
import { WATCHLIST } from "@/lib/watchlist";

export const dynamic = "force-dynamic";

/** Stale enough that the header should say the background scanner stopped. */
const BACKGROUND_STALE_MS = 15 * 60 * 1000;

export default async function HomePage() {
  const store = createStore();
  const [stored, tick] = await Promise.all([
    store.getBoard().catch(() => null),
    store.getTick().catch(() => null),
  ]);
  // A board older than this is not worth showing as "live"; the client rescans.
  const bootBoard = stored && Date.now() - stored.savedAt < BACKGROUND_STALE_MS ? stored.board : undefined;
  if (bootBoard) await stampEntryRows(bootBoard.rows, store);

  return (
    <Workbench
      initial={SNAPSHOT_BOARD}
      bootBoard={bootBoard}
      serverBoardAt={bootBoard ? (stored?.savedAt ?? null) : null}
      background={
        tick
          ? {
              atMs: tick.atMs,
              stale:
                Date.now() - tick.atMs > BACKGROUND_STALE_MS && openGroups(new Date(), WATCHLIST).length > 0,
            }
          : null
      }
    />
  );
}
