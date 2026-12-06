import { checkCron } from "@/lib/server/auth";
import { sendTestMail } from "@/lib/server/mail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** One-click SMTP check. Same bearer secret as the tick endpoint. */
export async function GET(request: Request) {
  const auth = checkCron(request);
  if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status });
  const result = await sendTestMail(new Date());
  return Response.json(result, { status: result.ok ? 200 : 502 });
}
