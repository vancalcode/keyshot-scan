import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { withConfig } from "../config";
import { atr, ema } from "../indicators";
import type { Bar, Instrument } from "../types";
import { buildAShareInstrument } from "../watchlist-edit";
import { analyzeInstrument } from "./analyze";
import { computeBias } from "./bias";
import { channelConflicts, scanTimeframe } from "./structure";

const NOW = Date.parse("2026-12-05T17:37:00+08:00");

const SS: Instrument = {
  id: "fut.SS",
  name: "不锈钢",
  venue: "SHFE",
  kind: "futures",
  root: "SS",
  priority: "core",
  notes: "有清晰 EQ 才看重",
  snapshotContract: "SS2701",
  contractQuality: "main",
};

interface RawBar {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  oi?: number;
}

function load(name: string): RawBar[] {
  const file = path.join(__dirname, "fixtures", name);
  return JSON.parse(readFileSync(file, "utf8")) as RawBar[];
}

function toBars(rows: RawBar[], timeframe: Bar["timeframe"], contract = "SS2701"): Bar[] {
  return rows.map((row) => ({
    contract,
    timeframe,
    time: row.time,
    open: row.open,
    high: row.high,
    low: row.low,
    close: row.close,
    volume: row.volume,
    oi: row.oi,
    confirm: true,
    source: "sina",
  }));
}

function ssInput(patch?: { confirmSignal?: boolean; nextClose?: number }) {
  const m60 = toBars(load("ss2701-60m.json"), "60m");
  const daily = toBars(load("ss2701-daily.json"), "1d");
  if (patch?.confirmSignal === false) {
    const signal = m60.find((bar) => bar.time.startsWith("2026-12-04 22:00"));
    if (signal) signal.confirm = false;
  }
  if (patch?.nextClose != null) {
    const next = m60.find((bar) => bar.time.startsWith("2026-12-04 23:00"));
    if (next) {
      next.close = patch.nextClose;
      next.high = Math.max(next.high, patch.nextClose);
    }
  }
  return { instrument: SS, contract: "SS2701", barsByTf: { "60m": m60, "1d": daily }, nowMs: NOW };
}

describe("SS2701 regression", () => {
  it("records the documented signal but fails the one-bar confirmation", () => {
    // Signal candle 12-04 22:00 closes 13790; the next bar closes 13785, which
    // breaks that close, so this is neither a hard signal nor an entry.
    const result = analyzeInstrument(ssInput());
    expect(result.column).toBe("WATCH");
    expect(result.side).toBe("long");
    expect(result.primary?.follow?.kind).toBe("failed");
    expect(result.primary?.eqPrice).toBeGreaterThan(13760);
    expect(result.primary?.eqPrice).toBeLessThan(13775);
    expect(result.primary?.members.some((member) => member.price === 13770)).toBe(true);
    expect(result.primary?.members.some((member) => member.price === 13765)).toBe(true);
    expect(result.primary?.sweepExtreme).toBe(13740);
    expect(result.primary?.signalTime).toBe("2026-12-04 22:00:00");
    expect(result.primary?.signalOhlc).toEqual([13795, 13840, 13740, 13790]);
    // No confirmation, so the entry stays at the signal close and no trade
    // levels are drawn on the watch column.
    expect(result.primary?.entry).toBe(13790);
    expect(result.primary?.stop).toBeLessThan(13740);
    expect(result.levels?.lines.some((line) => line.kind === "entry")).toBe(false);
    expect(result.levels?.lines.some((line) => line.kind === "stop")).toBe(false);
    expect(result.levels?.lines.some((line) => line.kind === "target")).toBe(false);
    // ...but the sweep and signal bars must still be visible, otherwise the
    // hard-signal chart shows only an unexplained equal level.
    const markers = result.levels?.markers ?? [];
    expect(markers.some((marker) => marker.time === "2026-12-04 22:00:00" && marker.text.includes("清扫"))).toBe(true);
    expect(markers.some((marker) => marker.kind === "signal" && marker.time === "2026-12-04 22:00:00")).toBe(true);
    expect(result.levels?.lines.some((line) => line.kind === "eq" && line.title.startsWith("等低"))).toBe(true);
    expect(result.levels?.lines.some((line) => line.kind === "observation")).toBe(false);
    expect(result.tags.some((tag) => /确认失败/.test(tag))).toBe(true);
    expect(result.summary).toContain("不算确认");
    expect(result.invalidate).toBe("还不是硬信号，没有作废位");
    expect(result.bias.direction).toBe("off");
    expect(result.bias.applied).toBe(false);
    expect(result.reference.direction).toBe("bull");
  });

  it("enters when the next bar holds the 13790 signal close", () => {
    const result = analyzeInstrument(ssInput({ nextClose: 13795 }));
    expect(result.column).toBe("ENTRY");
    expect(result.primary?.follow?.kind).toBe("confirmed");
    expect(result.primary?.entry).toBe(13795);
    expect(result.primary?.stop).toBeLessThan(13740);
    expect(result.invalidate).toContain("13740");
    expect(result.levels?.lines.some((line) => line.kind === "entry")).toBe(true);
    expect(result.levels?.lines.some((line) => line.kind === "stop")).toBe(true);
    expect(result.levels?.lines.some((line) => line.kind === "target")).toBe(true);
    expect(result.tags.some((tag) => /确认/.test(tag))).toBe(true);
    expect(result.summary).toContain("11-30 10:00");
    expect(result.summary).toContain("12-04 22:00");
  });

  it("keeps only the post-break equal-low pair", () => {
    const result = analyzeInstrument(ssInput());
    expect(result.primary?.members.map((member) => member.time)).toEqual([
      "2026-11-30 10:00:00",
      "2026-12-01 10:00:00",
    ]);
    expect(result.summary).not.toContain("11-19");
  });

  it("builds targets from structure that existed before the signal", () => {
    const result = analyzeInstrument(ssInput());
    expect(result.primary?.targets.map((target) => target.price)).toEqual([13995, 14130]);
  });

  it("ignores the future-dated anomaly bar", () => {
    // `prepare()` marks bars beyond now+6h as anomaly before the engine sees
    // them; this reproduces that flag so the scan itself is what is tested.
    const bars = toBars(load("ss2701-60m.json"), "60m").map((bar) => ({
      ...bar,
      anomaly: Date.parse(bar.time.replace(" ", "T") + "+08:00") > NOW + 6 * 3_600_000,
    }));
    const frame = scanTimeframe(bars, withConfig({}), "60m", "futures_60m");
    expect(frame.setups.some((setup) => setup.signalTime?.startsWith("2026-12-07"))).toBe(false);
    expect(frame.swings.some((swing) => swing.time.startsWith("2026-12-07"))).toBe(false);
  });

  it("does not promote an unconfirmed signal bar", () => {
    const result = analyzeInstrument(ssInput({ confirmSignal: false }));
    expect(result.column).not.toBe("HARD_SIGNAL");
    expect(result.primary?.signalTime).not.toBe("2026-12-04 22:00:00");
  });

  it("keeps the hard signal when the direction filter is explicitly off", () => {
    const on = analyzeInstrument({ ...ssInput(), cfg: withConfig({ biasFilterEnabled: false }) });
    const base = analyzeInstrument(ssInput());
    expect(on.column).toBe(base.column);
    expect(on.primary?.signalTime).toBe(base.primary?.signalTime);
  });

  it("still passes SS2701 when the default EMA20 filter is turned on", () => {
    const result = analyzeInstrument({ ...ssInput(), cfg: withConfig({ biasFilterEnabled: true }) });
    expect(result.bias.direction).toBe("bull");
    expect(result.column).toBe("WATCH");
  });

  it("caps SS2701 to watch when the close band is 0.04 ATR or the stack is required", () => {
    const band = analyzeInstrument({
      ...ssInput(),
      cfg: withConfig({ biasFilterEnabled: true, biasCloseBandAtrK: 0.04 }),
    });
    expect(band.bias.direction).toBe("neutral");
    expect(band.column).toBe("WATCH");

    const stack = analyzeInstrument({
      ...ssInput(),
      cfg: withConfig({ biasFilterEnabled: true, biasMode: "ema_stack" }),
    });
    expect(stack.bias.direction).toBe("neutral");
    expect(stack.column).toBe("WATCH");
  });
});

describe("daily EMA20 figures from the saved SS2701 daily bars", () => {
  it("matches the published EMA, slope and simple ATR", () => {
    const daily = toBars(load("ss2701-daily.json"), "1d");
    const closes = daily.map((bar) => bar.close);
    const series = ema(closes, 20);
    expect(series[series.length - 1]).toBeCloseTo(13822.42, 2);
    expect(series[series.length - 1] - series[series.length - 1 - 5]).toBeCloseTo(48.71, 2);
    expect(atr(daily, 14)).toBeCloseTo(205, 1);
    const bias = computeBias(daily, withConfig({ biasFilterEnabled: true }), "SS2701");
    expect(bias.direction).toBe("bull");
    expect(bias.emaLast).toBeCloseTo(13822.42, 2);
  });
});

describe("channel and shallow sweep", () => {
  it("does not fade a long inside an up channel", () => {
    const bars = toBars(load("ss2701-60m.json"), "60m");
    const frame = scanTimeframe(bars, withConfig({}), "60m", "futures_60m");
    expect(frame.channel.direction).toBe("up");
    expect(channelConflicts(frame.channel, "long")).toBe(false);
    expect(channelConflicts(frame.channel, "short")).toBe(true);
  });

  it("rejects a shallow pierce", () => {
    const bars: Bar[] = [];
    for (let i = 0; i < 40; i++) {
      const low = i === 8 || i === 20 ? 100 : 103;
      const high = low + 2;
      bars.push({
        contract: "TEST",
        timeframe: "60m",
        time: `2026-11-${String((i % 27) + 1).padStart(2, "0")} ${String(i % 24).padStart(2, "0")}:00:00`,
        open: low + 1,
        high,
        low,
        close: low + 1.2,
        volume: 10,
        confirm: true,
        source: "sina",
      });
    }
    // Unique times
    bars.forEach((bar, index) => {
      const day = 1 + Math.floor(index / 8);
      const hour = (index % 8) + 10;
      bar.time = `2026-11-${String(day).padStart(2, "0")} ${String(hour).padStart(2, "0")}:00:00`;
    });
    const pierce = bars[28];
    pierce.low = 99.95;
    pierce.high = 102;
    pierce.open = 101.5;
    pierce.close = 101.2;
    const frame = scanTimeframe(bars, withConfig({ eqTolAtrK: 0.5, eqTolAtrCapK: 2, minSweepDepthTolK: 2 }), "60m");
    expect(frame.setups.some((setup) => setup.complete && setup.sweepExtreme != null && setup.sweepExtreme > 99.9)).toBe(false);
  });
});

describe("cross-timeframe equal levels", () => {
  it("confirms a 5m equal high only when it sits near the 1H key level", () => {
    const hourly: Bar[] = [];
    for (let i = 0; i < 30; i++) {
      const high = i === 10 ? 100 : 96;
      hourly.push({
        contract: "BTC-USDT-SWAP",
        timeframe: "1H",
        time: `2026-12-01 ${String(i).padStart(2, "0")}:00:00`,
        open: high - 1,
        high,
        low: high - 3,
        close: high - 1.2,
        volume: 1,
        confirm: true,
        source: "okx",
      });
    }
    const five = (offset: number): Bar[] => {
      const bars: Bar[] = [];
      for (let i = 0; i < 36; i++) {
        const day = 2;
        const totalMin = i * 5;
        const hour = Math.floor(totalMin / 60);
        const minute = totalMin % 60;
        let high = 90 + offset;
        if (i === 10 || i === 22) high = 100 + offset;
        const low = high - 1.2;
        bars.push({
          contract: "BTC-USDT-SWAP",
          timeframe: "5m",
          time: `2026-12-0${day} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`,
          open: high - 0.4,
          high,
          low,
          close: high - 0.5,
          volume: 1,
          confirm: true,
          source: "okx",
        });
      }
      const sweep = bars[30];
      sweep.high = 100.6 + offset;
      sweep.low = 99 + offset;
      sweep.open = 99.6 + offset;
      sweep.close = 99.4 + offset;
      return bars;
    };
    const instrument: Instrument = {
      id: "okx.BTC",
      name: "BTC",
      venue: "OKX",
      kind: "okx_swap",
      root: "BTC",
      priority: "core",
      snapshotContract: "BTC-USDT-SWAP",
      contractQuality: "main",
      okxInstId: "BTC-USDT-SWAP",
    };
    const near = analyzeInstrument({
      instrument,
      contract: "BTC-USDT-SWAP",
      nowMs: Date.parse("2026-12-03T00:00:00+08:00"),
      barsByTf: { "1H": hourly, "5m": five(0), "1d": [] },
      cfg: withConfig({ eqTolMinPriceK: 0.0001, eqTolAtrK: 0.8, eqTolAtrCapK: 3, biasMinDailyBars: 999 }),
    });
    expect(near.primary?.eqDiscovery === "xtf_map" || near.primary?.xtfConfirmed).toBe(true);

    const far = analyzeInstrument({
      instrument,
      contract: "BTC-USDT-SWAP",
      nowMs: Date.parse("2026-12-03T00:00:00+08:00"),
      barsByTf: { "1H": hourly, "5m": five(40), "1d": [] },
      cfg: withConfig({ eqTolMinPriceK: 0.0001, eqTolAtrK: 0.8, eqTolAtrCapK: 3, biasMinDailyBars: 999 }),
    });
    expect(far.primary?.eqDiscovery).not.toBe("xtf_map");
    expect(far.primary?.xtfConfirmed).not.toBe(true);
  });
});

describe("OKX timeframe labels", () => {
  it("reaches the entry board from a 1H signal", () => {
    // OKX labels the hourly frame `1H`, and the ladder used to know only `60m`,
    // so every 1H / daily signal fell through to "no smaller frame" and could
    // never leave the hard board.
    const hourly: Bar[] = [];
    for (let i = 0; i < 24; i++) {
      const time = `2026-12-${String(1 + Math.floor(i / 24)).padStart(2, "0")} ${String(i % 24).padStart(2, "0")}:00:00`;
      const low = i === 10 ? 100 : 100.1;
      let bar: Bar = {
        contract: "BTC-USDT-SWAP",
        timeframe: "1H",
        time,
        open: low + 0.3,
        high: low + 0.6,
        low,
        close: low + 0.3,
        volume: 1,
        confirm: true,
        source: "okx",
      };
      if (i === 15) bar = { ...bar, open: 100.6, high: 100.9, low: 99.55, close: 100.7 };
      if (i > 15) bar = { ...bar, open: 100.7, high: 100.95, low: 100.3, close: 100.8 };
      hourly.push(bar);
    }
    const instrument: Instrument = {
      id: "okx.BTC",
      name: "BTC",
      venue: "OKX",
      kind: "okx_swap",
      root: "BTC",
      priority: "core",
      snapshotContract: "BTC-USDT-SWAP",
      contractQuality: "main",
      okxInstId: "BTC-USDT-SWAP",
    };
    const result = analyzeInstrument({
      instrument,
      contract: "BTC-USDT-SWAP",
      nowMs: Date.parse("2026-12-03T00:00:00+08:00"),
      barsByTf: { "1H": hourly },
      cfg: withConfig({ biasMinDailyBars: 999 }),
    });
    expect(result.column).toBe("ENTRY");
    expect(result.primary?.signalTime).toBe("2026-12-01 15:00:00");
    // No 15m feed in this case, so the fill is the confirming bar's close.
    expect(result.primary?.entry).toBe(100.8);
    expect(result.primary?.entryKind).toBeUndefined();
  });
});

describe("A-share risk notes", () => {
  it("keeps the same hard-signal engine and adds board-specific T+1 notes", () => {
    const built = buildAShareInstrument({ name: "宁德时代", code: "300750" });
    if ("error" in built) throw new Error(built.error);
    const input = { ...ssInput({ nextClose: 13795 }), instrument: built, contract: "sz300750" };
    const result = analyzeInstrument(input);
    expect(result.column).toBe("ENTRY");
    expect(result.primary?.eqPrice).toBeGreaterThan(13760);
    expect(result.nextAction).toContain("T+1 当日不能平");
    expect(result.nextAction).toContain("创业板涨跌停 20%");
    expect(result.tags).toContain("创业板 · 20% 涨跌停");
    expect(result.tags).toContain("T+1 不能当日平");
  });
});

describe("entry timeframe markers", () => {
  it("marks the refined fill candle and exposes its timeframe to the chart", () => {
    const input = ssInput({ nextClose: 13795 });
    const minute = (time: string, open: number, high: number, low: number, close: number): Bar => ({
      contract: "SS2701",
      timeframe: "15m",
      time,
      open,
      high,
      low,
      close,
      volume: 1,
      confirm: true,
      source: "sina",
    });
    const result = analyzeInstrument({
      ...input,
      barsByTf: {
        ...input.barsByTf,
        "15m": [
          minute("2026-12-04 22:15:00", 13770, 13795, 13750, 13780),
          minute("2026-12-04 22:30:00", 13780, 13800, 13735, 13790),
          minute("2026-12-04 22:45:00", 13790, 13805, 13780, 13795),
        ],
      },
    });
    expect(result.column).toBe("ENTRY");
    expect(result.primary?.entryKind).toBe("C");
    expect(result.primary?.entryTf).toBe("15m");
    expect(result.primary?.entryTime).toBe("2026-12-04 22:30:00");
    expect(result.primary?.entry).toBe(13790);
    expect(result.levels?.sourceTf).toBe("60m");
    expect(result.levels?.entryTf).toBe("15m");
    const entryMarker = (result.levels?.markers ?? []).find((marker) => marker.kind === "entry");
    expect(entryMarker?.time).toBe("2026-12-04 22:30:00");
    expect(entryMarker?.text).toContain("入场");
  });
});
