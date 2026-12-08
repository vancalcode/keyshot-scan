import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  maskWebhook,
  resolveWebhook,
  sanitizeNotificationSettings,
  validWebhook,
  webhookIsMasked,
} from "./settings";

const HOOK = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcdef123456";

afterEach(() => {
  delete process.env.WECOM_WEBHOOK_URL;
  delete process.env.WECOM_WEBHOOK;
});

describe("notification settings", () => {
  it("defaults to both channels with no saved webhook", () => {
    expect(DEFAULT_NOTIFICATION_SETTINGS.email).toBe(true);
    expect(DEFAULT_NOTIFICATION_SETTINGS.wecom).toBe(true);
    expect(DEFAULT_NOTIFICATION_SETTINGS.wecomWebhook).toBe("");
  });

  it("reads a missing hard-signal flag as on, so old settings keep notifying", () => {
    expect(DEFAULT_NOTIFICATION_SETTINGS.hardSignal).toBe(true);
    // Settings saved before the hard-signal stage existed have no flag.
    expect(sanitizeNotificationSettings({ email: true, wecom: true, wecomWebhook: "" })?.hardSignal).toBe(true);
    expect(
      sanitizeNotificationSettings({ email: true, wecom: true, hardSignal: false, wecomWebhook: "" })?.hardSignal,
    ).toBe(false);
  });

  it("only accepts a qyapi group-robot webhook", () => {
    expect(validWebhook(HOOK)).toBe(true);
    expect(validWebhook("")).toBe(true);
    expect(validWebhook("http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x")).toBe(false);
    expect(validWebhook("https://evil.example.com/cgi-bin/webhook/send?key=x")).toBe(false);
    expect(validWebhook("https://qyapi.weixin.qq.com/cgi-bin/webhook/send")).toBe(false);
  });

  it("sanitises toggles and rejects a foreign webhook", () => {
    expect(sanitizeNotificationSettings({ email: false, wecom: true, wecomWebhook: HOOK })).toMatchObject({
      email: false,
      wecom: true,
      wecomWebhook: HOOK,
    });
    expect(sanitizeNotificationSettings({ email: "yes", wecom: true, wecomWebhook: "" })).toBeNull();
    expect(
      sanitizeNotificationSettings({ email: true, wecom: true, wecomWebhook: "https://evil.example.com/?key=x" }),
    ).toBeNull();
  });

  it("masks the key but keeps a recognisable prefix", () => {
    const masked = maskWebhook(HOOK);
    expect(masked).toContain("qyapi.weixin.qq.com");
    expect(masked).not.toContain("abcdef");
    expect(webhookIsMasked(masked)).toBe(true);
    expect(webhookIsMasked("")).toBe(false);
  });

  it("falls back to the env webhook when the panel has none", () => {
    process.env.WECOM_WEBHOOK_URL = HOOK;
    expect(resolveWebhook({ email: true, wecom: true, wecomWebhook: "" })).toBe(HOOK);
    expect(resolveWebhook({ email: true, wecom: true, wecomWebhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=override" })).toContain("override");
  });

  it("also reads the legacy WECOM_WEBHOOK name used by local env files", () => {
    delete process.env.WECOM_WEBHOOK_URL;
    process.env.WECOM_WEBHOOK = HOOK;
    expect(resolveWebhook({ email: true, wecom: true, wecomWebhook: "" })).toBe(HOOK);
  });
});
