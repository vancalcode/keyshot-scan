import { clientKey, consumeScanBudget, MAX_BODY_CHARS } from "@/lib/rate-limit";
import { runScanDetailed } from "@/lib/market/present";
import { recordEntryRows } from "@/lib/server/entry-first";
import { createStore } from "@/lib/server/store";
import { resolveScanUniverse } from "@/lib/watchlist-edit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  const budget = consumeScanBudget(clientKey(request));
  if (!budget.allowed) {
    return Response.json(
      { error: "扫描太频繁，请稍后再试" },
      { status: 429, headers: { "Retry-After": String(budget.retryAfterSec) } },
    );
  }
  try {
    const store = createStore();
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) {
      return Response.json({ error: "请求太大，没有扫描" }, { status: 413 });
    }
    const now = new Date();
    if (!text.trim()) {
      const { board, pages } = await runScanDetailed(now);
      await recordEntryRows(board.rows, store, now);
      await store.putPages(pages).catch(() => {});
      // Without a background tick the browser is the only scanner. Persist its
      // board so leaving a symbol and coming back reads the cache instead of
      // paying for a full rescan.
      await store.setBoard(board).catch(() => {});
      return Response.json(board);
    }
    const body = JSON.parse(text) as { ids?: unknown; instruments?: unknown };
    const resolved = resolveScanUniverse(body.instruments, body.ids);
    const { board, pages } = await runScanDetailed(now, resolved.ids, resolved.instruments);
    await recordEntryRows(board.rows, store, now);
    // An interactive scan already paid for the bars; the next click on a symbol
    // should not pay for them again.
    await store.putPages(pages).catch(() => {});
    // Only a whole-pool pass may replace the stored board: a partial refresh
    // covers a few symbols and would otherwise wipe the rest of the board.
    const wholePool = !body.ids || (Array.isArray(body.ids) && body.ids.length >= resolved.instruments.length);
    if (wholePool) await store.setBoard(board).catch(() => {});
    if (resolved.rejected > 0) {
      board.errors = [...board.errors, `${resolved.rejected} 条标的没有通过校验，没有扫描`];
    }
    return Response.json(board);
  } catch (error) {
    const message = error instanceof Error ? error.message : "扫描失败";
    return Response.json({ error: message }, { status: 500 });
  }
}
