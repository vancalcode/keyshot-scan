import { lookupOkxSwap } from "@/lib/market/feed";
import { lookupYahooSymbol } from "@/lib/market/yahoo";
import type { MarketGroup } from "@/lib/markets";
import {
  buildAShareInstrument,
  buildFuturesInstrument,
  buildOkxInstrument,
  buildYahooInstrument,
  normalizeOkxCode,
  suggestedOkxGroup,
} from "@/lib/watchlist-edit";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      kind?: string;
      name?: string;
      venue?: string;
      root?: string;
      code?: string;
      instId?: string;
      symbol?: string;
      group?: MarketGroup | null;
    };
    if (body.kind === "futures") {
      const built = buildFuturesInstrument({ name: body.name, venue: body.venue, root: body.root });
      if ("error" in built) return Response.json({ error: built.error }, { status: 400 });
      return Response.json({ instrument: built });
    }
    if (body.kind === "a_share") {
      const built = buildAShareInstrument({ name: body.name, code: body.code ?? body.root });
      if ("error" in built) return Response.json({ error: built.error }, { status: 400 });
      return Response.json({ instrument: built });
    }
    if (body.kind === "yahoo") {
      const built = buildYahooInstrument({ name: body.name, symbol: body.symbol ?? body.root ?? body.code });
      if ("error" in built) return Response.json({ error: built.error }, { status: 400 });
      const listed = await lookupYahooSymbol(built.snapshotContract);
      if ("error" in listed) return Response.json({ error: listed.error }, { status: 400 });
      return Response.json({ instrument: built });
    }
    if (body.kind === "okx") {
      const code = normalizeOkxCode(body.instId ?? body.root ?? "");
      if (typeof code !== "string") return Response.json({ error: code.error }, { status: 400 });
      const root = code.split("-")[0] ?? "";
      const group = suggestedOkxGroup(root) ?? body.group ?? null;
      if (group !== "us" && group !== "crypto" && group !== "metals") {
        return Response.json({ error: "选一个分组：美股、加密货币或贵金属。" }, { status: 400 });
      }
      const listed = await lookupOkxSwap(code);
      if (!listed || listed.state !== "live") {
        return Response.json({ error: "OKX 公开合约表里没有这张可交易的 USDT 永续，没有加入。" }, { status: 400 });
      }
      const built = buildOkxInstrument(listed.instId, group, body.name);
      if ("error" in built) return Response.json({ error: built.error }, { status: 400 });
      return Response.json({ instrument: built, suggestedGroup: suggestedOkxGroup(root) });
    }
    return Response.json({ error: "选择国内期货、A 股、外汇/指数/原油或 OKX 永续。" }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "校验失败";
    return Response.json({ error: message }, { status: 400 });
  }
}
