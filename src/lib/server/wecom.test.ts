import { afterEach, describe, expect, it, vi } from "vitest";
import { buildEntryWecomMessage, buildSignalWecomMessage, sendEntryWecom, sendWecomMessage } from "./wecom";
import { buildSignalMail, KIND_SUBJECT } from "./mail";
import { NOW, ssConfirmedMaterialized } from "./test-fixtures";

const HOOK = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abcdef123456";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("enterprise wechat entry notification", () => {
  it("renders entry, stop, targets, the first-recognised clock and a link", () => {
    const { page } = ssConfirmedMaterialized();
    if (page.live.signal) page.live.signal.entryFirstAt = "2026-12-07 10:00";
    const text = buildEntryWecomMessage([page], new Date(NOW));
    expect(text).toContain("入场确认");
    expect(text).toContain("不锈钢");
    expect(text).toContain("入场：13795");
    expect(text).toContain("扫描台首次识别：2026-12-07 10:00");
    expect(text).toContain("/instruments/fut.SS?contract=SS2701");
    expect(text).not.toContain("undefined");
  });

  it("uses the same stage wording as the mail subject", () => {
    const { page } = ssConfirmedMaterialized();
    const now = new Date(NOW);
    for (const kind of ["硬信号", "入场确认"] as const) {
      const heading = buildSignalWecomMessage([page], now, kind).split("\n")[0];
      expect(heading).toContain(kind);
      // Identical stage label on both channels; no emoji or tail decorations.
      expect(KIND_SUBJECT[kind]).toBe(kind);
      expect(heading).toBe(`## 流动性扫描台 · ${kind}`);
      expect(buildSignalMail([page], now, kind).subject).toContain(`[Keyshot] ${kind} ·`);
    }
  });

  it("escapes markup from a symbol name", () => {
    const { page } = ssConfirmedMaterialized();
    const text = buildEntryWecomMessage([{ ...page, symbol: "<b>坏</b>" }], new Date(NOW));
    expect(text).not.toContain("<b>坏</b>");
    expect(text).toContain("&lt;b&gt;");
  });

  it("refuses an unconfigured or invalid webhook", async () => {
    expect((await sendWecomMessage("test", "")).ok).toBe(false);
    expect((await sendWecomMessage("test", "https://evil.example.com/?key=x")).ok).toBe(false);
  });

  it("posts markdown to the robot and reports upstream errors", async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => ({
      ok: true,
      status: 200,
      url,
      body: String(init.body),
      json: async () => ({ errcode: 0 }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { page } = ssConfirmedMaterialized();
    expect((await sendEntryWecom([page], new Date(NOW), HOOK)).ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(HOOK);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body)).msgtype).toBe("markdown");
    expect(JSON.parse(String(init.body)).markdown.content).toContain("入场确认");

    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ errcode: 40058, errmsg: "invalid webhook" }) })));
    const failed = await sendEntryWecom([page], new Date(NOW), HOOK);
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("invalid webhook");
  });
});
