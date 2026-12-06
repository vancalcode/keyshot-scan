"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { InstrumentScreen } from "@/components/instrument-screen";
import type { InstrumentPageData } from "@/lib/market/present";
import { mergeWatchlist, readWatchlistPatch } from "@/lib/watchlist-edit";

export function CustomInstrument({ id, contract }: { id: string; contract?: string }) {
  const [data, setData] = useState<InstrumentPageData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const instrument = mergeWatchlist(readWatchlistPatch(window.localStorage)).find((item) => item.id === id);
    if (!instrument) {
      setError("这只不在当前扫描名单里。");
      return;
    }
    let cancelled = false;
    void fetch("/api/instrument", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instrument, contract: contract ?? instrument.snapshotContract }),
    })
      .then(async (response) => {
        const payload = (await response.json()) as InstrumentPageData & { error?: string };
        if (!response.ok) throw new Error(payload.error ?? "没有拉到行情");
        if (!cancelled) setData(payload);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "没有拉到行情");
      });
    return () => {
      cancelled = true;
    };
  }, [contract, id]);

  if (error) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5">
        <p className="text-[13px] leading-6 text-ink">{error}</p>
        <Link href="/" className="mt-3 inline-flex items-center gap-1 text-[13px] text-muted transition-colors hover:text-ink">
          ← 回扫描台
        </Link>
      </main>
    );
  }
  if (!data) {
    return (
      <main className="mx-auto max-w-[1560px] px-5 py-8">
        <div className="animate-pulse space-y-3">
          <div className="h-3 w-24 rounded bg-line" />
          <div className="h-7 w-52 rounded bg-line" />
          <div className="mt-5 h-[420px] rounded-xl bg-line/50" />
        </div>
        <p className="mt-3 text-[12px] text-muted">正在拉取这只的公开行情…</p>
      </main>
    );
  }
  return <InstrumentScreen initial={data} />;
}
