import { checkCron } from "@/lib/server/auth";
import { sendTestMail } from "@/lib/server/mail";
import { resolveWebhook } from "@/lib/server/settings";
import { createStore } from "@/lib/server/store";
import { sendWecomMessage } from "@/lib/server/wecom";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * One-click channel check. Same bearer secret as the tick endpoint.
 *   GET /api/notify/test             → SMTP test mail
 *   GET /api/notify/test?channel=wecom → Enterprise WeChat test message
 */
export async function GET(request: Request) {
  const auth = checkCron(request);
  if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status });

  if (new URL(request.url).searchParams.get("channel") === "wecom") {
    const settings = await createStore()
      .getNotifySettings()
      .catch(() => null);
    const webhook = settings
      ? resolveWebhook(settings)
      : process.env.WECOM_WEBHOOK_URL?.trim() || process.env.WECOM_WEBHOOK?.trim() || "";
    if (!webhook) return Response.json({ ok: false, error: "没有配置企业微信 webhook" }, { status: 502 });
    const result = await sendWecomMessage(
      "## 流动性扫描台 · 测试\n> 收到这条说明企业微信机器人配置好了。",
      webhook,
    );
    return Response.json(result, { status: result.ok ? 200 : 502 });
  }

  const result = await sendTestMail(new Date());
  return Response.json(result, { status: result.ok ? 200 : 502 });
}
