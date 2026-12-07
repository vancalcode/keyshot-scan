import { describe, expect, it } from "vitest";
import { GET, PUT } from "./route";
import { createStore } from "@/lib/server/store";

const HOOK = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcdef123456";

function put(body: unknown): Request {
  return new Request("http://localhost/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("settings API", () => {
  it("saves toggles and never sends the webhook key back in full", async () => {
    const saved = await (await PUT(put({ email: false, wecom: true, wecomWebhook: HOOK }))).json();
    expect(saved.email).toBe(false);
    expect(saved.wecom).toBe(true);
    expect(saved.wecomWebhook).not.toContain("abcdef");

    const view = await (await GET()).json();
    expect(view.wecomConfigured).toBe(true);
    expect(view.email).toBe(false);

    // Saving the masked value from the panel must keep the secret on the server.
    await PUT(put({ email: false, wecom: true, wecomWebhook: view.wecomWebhook }));
    expect((await createStore().getNotifySettings()).wecomWebhook).toBe(HOOK);
  });

  it("rejects a webhook outside qyapi", async () => {
    const response = await PUT(put({ email: true, wecom: true, wecomWebhook: "https://evil.example.com/?key=x" }));
    expect(response.status).toBe(400);
  });
});
