import { timingSafeEqual } from "node:crypto";

export type CronAuth = { ok: true } | { ok: false; status: number; error: string };

/** Constant-time bearer check shared by the cron and notify-test endpoints. */
export function checkCron(request: Request): CronAuth {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return { ok: false, status: 501, error: "没有配置 CRON_SECRET，后台扫描没有开启" };
  }
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, status: 401, error: "unauthorized" };
  }
  return { ok: true };
}
