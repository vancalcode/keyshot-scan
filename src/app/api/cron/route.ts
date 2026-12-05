import { COLUMN_ORDER } from "@/lib/format";
import { runScan } from "@/lib/market/present";
import type { ColumnStatus } from "@/lib/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Optional. Not scheduled unless you add a Vercel cron and CRON_SECRET. See README. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return Response.json({ error: "未配置 CRON_SECRET，定时扫描没有开启" }, { status: 501 });
  }
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const board = await runScan(new Date());
  const counts = Object.fromEntries(COLUMN_ORDER.map((column) => [column, 0])) as Record<ColumnStatus, number>;
  for (const row of board.rows) counts[row.column] += 1;
  return Response.json({ scannedAt: board.scannedAt, counts, errors: board.errors });
}
