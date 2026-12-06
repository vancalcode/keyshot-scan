import { createStore } from "@/lib/server/store";
import { emptyWatchlistPatch, sanitizeWatchlistPatch } from "@/lib/watchlist-edit";

export const dynamic = "force-dynamic";

/**
 * The background tick can only scan what the server knows about. The browser
 * keeps its copy for instant paint, but this is the source of truth.
 */
export async function GET() {
  const store = createStore();
  const patch = await store.getWatchlist().catch(() => null);
  return Response.json({ patch: patch ?? emptyWatchlistPatch(), store: store.kind });
}

export async function PUT(request: Request) {
  const text = await request.text();
  if (text.length > 100_000) return Response.json({ error: "名单太大" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "请求不是有效的 JSON" }, { status: 400 });
  }
  const patch = sanitizeWatchlistPatch(body);
  if (!patch) return Response.json({ error: "名单没有通过校验" }, { status: 400 });
  const stored = { ...patch, updatedAt: Date.now() };
  const store = createStore();
  try {
    await store.setWatchlist(stored);
  } catch (error) {
    const message = error instanceof Error ? error.message : "名单没有保存";
    return Response.json({ error: message }, { status: 503 });
  }
  return Response.json({ patch: stored });
}
