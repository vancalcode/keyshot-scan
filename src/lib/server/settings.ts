/**
 * Notification preferences are stored on the server because the background
 * tick (not the browser) is the process that sends them. The browser keeps a
 * copy only to paint the settings panel instantly.
 */
export interface NotificationSettings {
  email: boolean;
  wecom: boolean;
  /**
   * Also notify when a signal first lands on the hard board (next bar still
   * unconfirmed). Turning this off keeps only the entry-stage notification.
   * Optional so settings saved before this stage existed stay valid: undefined
   * means on.
   */
  hardSignal?: boolean;
  /** Enterprise WeChat group-robot webhook. Empty means "use the env var". */
  wecomWebhook: string;
  updatedAt?: number;
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  email: true,
  wecom: true,
  hardSignal: true,
  wecomWebhook: "",
};

/** Reject anything that is not a qyapi webhook, so a pasted token cannot post elsewhere. */
export function validWebhook(value: string): boolean {
  if (!value) return true;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "qyapi.weixin.qq.com" &&
      url.pathname === "/cgi-bin/webhook/send" &&
      Boolean(url.searchParams.get("key"))
    );
  } catch {
    return false;
  }
}

export function sanitizeNotificationSettings(raw: unknown): NotificationSettings | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<NotificationSettings> & { webhook?: unknown };
  if (typeof item.email !== "boolean" || typeof item.wecom !== "boolean") return null;
  // Missing means "on": older saved settings predate the hard-signal stage.
  const hardSignal = typeof item.hardSignal === "boolean" ? item.hardSignal : true;
  const rawWebhook = typeof item.wecomWebhook === "string" ? item.wecomWebhook.trim() : "";
  if (!validWebhook(rawWebhook)) return null;
  return {
    email: item.email,
    wecom: item.wecom,
    hardSignal,
    wecomWebhook: rawWebhook,
    updatedAt: typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : undefined,
  };
}

/** env is a fallback: pasting a webhook in the panel overrides it. */
export function resolveWebhook(settings: NotificationSettings): string {
  // Accept both names: the local .env.local files use WECOM_WEBHOOK, while the
  // first version of this code only read WECOM_WEBHOOK_URL.
  const env =
    process.env.WECOM_WEBHOOK_URL?.trim() || process.env.WECOM_WEBHOOK?.trim() || "";
  return settings.wecomWebhook.trim() || env;
}

/** True when a webhook is configured in the panel or either env name. */
export function envWebhookConfigured(): boolean {
  return Boolean(process.env.WECOM_WEBHOOK_URL?.trim() || process.env.WECOM_WEBHOOK?.trim());
}

/** The webhook carries a secret key; never echo it in full to the browser. */
export function maskWebhook(value: string): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    const key = url.searchParams.get("key") ?? "";
    const tail = key.slice(-6);
    return `${url.origin}${url.pathname}?key=****${tail}`;
  } catch {
    return "****";
  }
}

export function webhookIsMasked(value: string): boolean {
  return value.includes("****");
}
