import { clientKey, consumeScanBudget, MAX_BODY_CHARS } from "@/lib/rate-limit";
import { runScan } from "@/lib/market/present";
import { resolveScanUniverse } from "@/lib/watchlist-edit";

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
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) {
      return Response.json({ error: "请求太大，没有扫描" }, { status: 413 });
    }
    if (!text.trim()) {
      const board = await runScan(new Date());
      return Response.json(board);
    }
    const body = JSON.parse(text) as { ids?: unknown; instruments?: unknown };
    const resolved = resolveScanUniverse(body.instruments, body.ids);
    const board = await runScan(new Date(), resolved.ids, resolved.instruments);
    if (resolved.rejected > 0) {
      board.errors = [...board.errors, `${resolved.rejected} 条标的没有通过校验，没有扫描`];
    }
    return Response.json(board);
  } catch (error) {
    const message = error instanceof Error ? error.message : "扫描失败";
    return Response.json({ error: message }, { status: 500 });
  }
}
