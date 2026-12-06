import { loadInstrumentPage } from "@/lib/market/present";
import type { Instrument } from "@/lib/types";
import { sanitizeInstrument } from "@/lib/watchlist-edit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  if (!id) return Response.json({ error: "缺少品种" }, { status: 400 });
  const data = await loadInstrumentPage(id, url.searchParams.get("contract") ?? undefined);
  if (!data) return Response.json({ error: "没有这只品种" }, { status: 404 });
  return Response.json(data);
}

export async function POST(request: Request) {
  let body: { instrument?: unknown; contract?: string };
  try {
    body = (await request.json()) as { instrument?: unknown; contract?: string };
  } catch {
    return Response.json({ error: "请求不是有效的 JSON" }, { status: 400 });
  }
  const instrument = sanitizeInstrument(body.instrument);
  if (!instrument) return Response.json({ error: "这只标的没有通过校验" }, { status: 400 });
  const data = await loadInstrumentPage(instrument.id, body.contract, new Date(), instrument as Instrument);
  if (!data) return Response.json({ error: "没有这只品种" }, { status: 404 });
  return Response.json(data);
}
