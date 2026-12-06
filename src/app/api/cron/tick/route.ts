import { checkCron } from "@/lib/server/auth";
import { createStore } from "@/lib/server/store";
import { runTick } from "@/lib/server/tick";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Hobby allows 300s with Fluid Compute; the tick keeps itself well under that. */
export const maxDuration = 300;

/**
 * Background scan entrypoint. A scheduler (Cloudflare Worker cron) calls this
 * every five minutes with `Authorization: Bearer <CRON_SECRET>`.
 *
 * The endpoint decides which market groups are in session, so the same tick
 * covers A-shares, US cash hours, OKX 24×7 and the futures day/night sessions.
 * Duplicate calls are cheap: the scan lock and the signal keys make it a no-op.
 */
export async function GET(request: Request) {
  const auth = checkCron(request);
  if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status });

  let now = new Date();
  const at = new URL(request.url).searchParams.get("at");
  if (process.env.CRON_DEBUG === "1" && at) {
    const parsed = new Date(at);
    if (!Number.isNaN(parsed.getTime())) now = parsed;
  }

  try {
    const record = await runTick({ now, store: createStore() });
    return Response.json({ ok: true, ...record });
  } catch (error) {
    const message = error instanceof Error ? error.message : "后台扫描失败";
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
