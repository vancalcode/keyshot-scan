import { loadInstrumentPage } from "@/lib/market/present";
import { recordEntryPage, stampEntryPage } from "@/lib/server/entry-first";
import { readCachedPage, writeCachedPage } from "@/lib/server/pages";
import { createStore } from "@/lib/server/store";
import type { Instrument } from "@/lib/types";
import { sanitizeInstrument } from "@/lib/watchlist-edit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CACHE_HEADERS: Record<string, string> = {
  "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
};

export async function GET(request: Request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  if (!id) return Response.json({ error: "缺少品种" }, { status: 400 });
  const contract = url.searchParams.get("contract") ?? undefined;
  const store = createStore();
  if (url.searchParams.get("refresh") !== "1") {
    const cached = await readCachedPage(id, contract, store);
    if (cached) {
      await stampEntryPage(cached.page, store);
      return Response.json(cached.page, {
        headers: { ...CACHE_HEADERS, "X-Keyshot-Cache": cached.stale ? "stale" : "hit" },
      });
    }
  }
  const data = await loadInstrumentPage(id, contract);
  if (!data) return Response.json({ error: "没有这只品种" }, { status: 404 });
  await recordEntryPage(data, store, new Date());
  await writeCachedPage(data, store);
  return Response.json(data, { headers: { ...CACHE_HEADERS, "X-Keyshot-Cache": "miss" } });
}

export async function POST(request: Request) {
  let body: { instrument?: unknown; contract?: string; refresh?: boolean };
  try {
    body = (await request.json()) as { instrument?: unknown; contract?: string; refresh?: boolean };
  } catch {
    return Response.json({ error: "请求不是有效的 JSON" }, { status: 400 });
  }
  const instrument = sanitizeInstrument(body.instrument);
  if (!instrument) return Response.json({ error: "这只标的没有通过校验" }, { status: 400 });
  const store = createStore();
  if (body.refresh !== true) {
    const cached = await readCachedPage(instrument.id, body.contract, store);
    if (cached) {
      await stampEntryPage(cached.page, store);
      return Response.json(cached.page, { headers: { "X-Keyshot-Cache": cached.stale ? "stale" : "hit" } });
    }
  }
  const now = new Date();
  const data = await loadInstrumentPage(instrument.id, body.contract, now, instrument as Instrument);
  if (!data) return Response.json({ error: "没有这只品种" }, { status: 404 });
  await recordEntryPage(data, store, now);
  await writeCachedPage(data, store);
  return Response.json(data, { headers: { "X-Keyshot-Cache": "miss" } });
}
