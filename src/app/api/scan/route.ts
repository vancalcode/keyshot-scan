import { runScan } from "@/lib/market/present";
import { resolveScanUniverse } from "@/lib/watchlist-edit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const text = await request.text();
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
