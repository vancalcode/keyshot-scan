import { mailConfigured } from "@/lib/server/mail";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  envWebhookConfigured,
  maskWebhook,
  resolveWebhook,
  sanitizeNotificationSettings,
  webhookIsMasked,
  type NotificationSettings,
} from "@/lib/server/settings";
import { createStore } from "@/lib/server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function view(settings: NotificationSettings, storeKind: "redis" | "memory" | "file") {
  return {
    ...settings,
    wecomWebhook: maskWebhook(settings.wecomWebhook),
    emailConfigured: mailConfigured(),
    wecomConfigured: Boolean(resolveWebhook(settings)),
    envWebhookConfigured: envWebhookConfigured(),
    // Tell the panel whether a save survives a restart/redeploy.
    store: storeKind,
  };
}

/** The webhook carries a key, so the browser only ever sees a masked value. */
export async function GET() {
  const store = createStore();
  const settings = await store.getNotifySettings().catch(() => ({ ...DEFAULT_NOTIFICATION_SETTINGS }));
  return Response.json(view(settings, store.kind));
}

export async function PUT(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "请求不是有效的 JSON" }, { status: 400 });
  }
  const clean = sanitizeNotificationSettings(body);
  if (!clean) return Response.json({ error: "通知设置没有通过校验" }, { status: 400 });
  const store = createStore();
  const current = await store.getNotifySettings().catch(() => ({ ...DEFAULT_NOTIFICATION_SETTINGS }));
  // A masked value means "keep the saved webhook": the panel never receives
  // the full secret, so it cannot send it back unchanged.
  const webhook = webhookIsMasked(clean.wecomWebhook) ? current.wecomWebhook : clean.wecomWebhook;
  const stored = { ...clean, wecomWebhook: webhook, updatedAt: Date.now() };
  try {
    await store.setNotifySettings(stored);
  } catch (error) {
    const message = error instanceof Error ? error.message : "设置没有保存";
    return Response.json({ error: message }, { status: 503 });
  }
  return Response.json(view(stored, store.kind));
}
