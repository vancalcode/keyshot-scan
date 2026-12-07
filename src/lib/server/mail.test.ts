import { afterEach, describe, expect, it } from "vitest";
import { buildSignalMail, sendSignalMail } from "./mail";
import { NOW, ssConfirmedMaterialized } from "./test-fixtures";

const page = ssConfirmedMaterialized().page;

afterEach(() => {
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
});

describe("signal mail", () => {
  it("summarises the signal with entry, stop, invalidation and a link", () => {
    const content = buildSignalMail([page], new Date(NOW));
    expect(content.subject).toContain("不锈钢");
    expect(content.subject).toContain(page.live.sideLabel);
    expect(content.text).toContain("等点");
    expect(content.text).toContain("入场：13795");
    expect(content.text).toContain("止损");
    expect(content.text).toContain("作废");
    expect(content.text).toContain("/instruments/fut.SS?contract=SS2701");
    expect(content.html).toContain("打开 K 线");
    expect(content.text).not.toContain("undefined");
  });

  it("tells a hard signal apart from an entry confirmation", () => {
    const now = new Date(NOW);
    const hard = buildSignalMail([page], now, "硬信号");
    const entry = buildSignalMail([page], now, "入场确认");
    expect(hard.subject).toContain("硬信号");
    expect(hard.subject).not.toContain("入场确认");
    expect(entry.subject).toContain("入场确认");
    expect(entry.subject).not.toContain("硬信号");
    // The hard stage has no tradable entry yet, so the body says so.
    expect(hard.text).toContain("下一根还没确认");
    expect(entry.text).toContain("可以入场");
  });

  it("escapes markup coming from a symbol name", () => {
    const evil = { ...page, symbol: '<b onclick="x">坏</b>' };
    const content = buildSignalMail([evil], new Date(NOW));
    expect(content.html).not.toContain("<b onclick");
    expect(content.html).toContain("&lt;b");
  });

  it("batches several signals into one mail", () => {
    const other = { ...page, id: "fut.JD", symbol: "鸡蛋", contract: "JD2701" };
    const content = buildSignalMail([page, other], new Date(NOW));
    expect(content.subject).toContain("2 条");
    expect(content.text).toContain("不锈钢");
    expect(content.text).toContain("鸡蛋");
  });

  it("refuses to send when SMTP is not configured", async () => {
    const result = await sendSignalMail([page], new Date(NOW));
    expect(result.ok).toBe(false);
    expect(result.error).toContain("没有配置");
  });

  it("treats an empty batch as nothing to do", async () => {
    expect(await sendSignalMail([], new Date(NOW))).toEqual({ ok: true });
  });
});
