import { createStore } from "@/lib/server/store";

export const dynamic = "force-dynamic";

/** Attempted notifications (sent / stale-skipped / failed), newest first. */
export async function GET(request: Request) {
  const raw = Number(new URL(request.url).searchParams.get("limit") ?? 50);
  const limit = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 1), 200) : 50;
  const entries = await createStore().getNotifyLog(limit).catch(() => []);
  return Response.json({ entries });
}
