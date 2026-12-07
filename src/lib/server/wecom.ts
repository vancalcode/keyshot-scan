import type { InstrumentPageData } from "../market/present";
import { formatShanghai } from "../time";
import { detailLines, pageUrl, type MailResult, type NotifyKind } from "./mail";
import { validWebhook } from "./settings";

/** Enterprise WeChat group robot. One POST per tick, deduped by the signal key. */
export type WecomResult = MailResult;

function escapeMarkdown(value: string): string {
  return value.replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char] ?? char);
}

// The heading is the only thing that tells the two stages apart inside a chat
// window, so it leads with the stage name and a distinct marker.
const WECOM_HEADLINE: Record<NotifyKind, string> = {
  硬信号: "🔔 硬信号 · 等下一根确认",
  入场确认: "✅ 入场确认 · 可入场",
};

export function buildSignalWecomMessage(
  pages: InstrumentPageData[],
  now: Date,
  kind: NotifyKind = "入场确认",
): string {
  const first = pages[0];
  const title = pages.length === 1 ? `${first.symbol} ${first.live.sideLabel}` : `${pages.length} 条信号`;
  const lines: string[] = [
    `## 流动性扫描台 · ${WECOM_HEADLINE[kind]}`,
    `> ${escapeMarkdown(title)} · ${formatShanghai(now, false)}（上海）`,
    "",
  ];
  pages.forEach((page, index) => {
    lines.push(`**${index + 1}. ${escapeMarkdown(`${page.symbol} ${page.live.sideLabel} · ${page.live.layer}`)}**`);
    for (const line of detailLines(page)) {
      lines.push(`> ${escapeMarkdown(line.label)}：${escapeMarkdown(line.value)}`);
    }
    lines.push(`> [打开 K 线](${pageUrl(page.id, page.contract)})`, "");
  });
  lines.push("个人研究记录，不是下单指令；价格以你的交易终端为准。");
  // WeCom caps markdown content at 4096 bytes.
  const text = lines.join("\n");
  return Buffer.byteLength(text, "utf8") <= 4096 ? text : Buffer.from(text, "utf8").subarray(0, 4000).toString("utf8");
}

export async function sendWecomMessage(text: string, webhook: string): Promise<WecomResult> {
  if (!text.trim()) return { ok: true };
  if (!webhook || !validWebhook(webhook)) return { ok: false, error: "没有配置企业微信机器人 webhook" };
  try {
    const response = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ msgtype: "markdown", markdown: { content: text } }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return { ok: false, error: `企业微信返回 ${response.status}` };
    const payload = (await response.json()) as { errcode?: number; errmsg?: string };
    if (payload.errcode !== 0) return { ok: false, error: payload.errmsg || `企业微信 errcode ${payload.errcode}` };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "企业微信通知失败" };
  }
}

export async function sendSignalWecom(
  pages: InstrumentPageData[],
  now: Date,
  webhook: string,
  kind: NotifyKind = "入场确认",
): Promise<WecomResult> {
  return sendWecomMessage(buildSignalWecomMessage(pages, now, kind), webhook);
}

/** Kept for callers that only ever push entry confirmations. */
export const sendEntryWecom = sendSignalWecom;
export const buildEntryWecomMessage = (pages: InstrumentPageData[], now: Date) =>
  buildSignalWecomMessage(pages, now, "入场确认");
