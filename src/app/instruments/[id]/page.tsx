import { notFound } from "next/navigation";
import { CustomInstrument } from "@/components/custom-instrument";
import { InstrumentScreen } from "@/components/instrument-screen";
import { loadInstrumentPage } from "@/lib/market/present";
import { recordEntryPage, stampEntryPage } from "@/lib/server/entry-first";
import { readCachedPage, writeCachedPage } from "@/lib/server/pages";
import { loadSignalHistory } from "@/lib/server/signal-history";
import { createStore } from "@/lib/server/store";
import { findInstrument } from "@/lib/watchlist";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function InstrumentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ contract?: string }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  if (!findInstrument(id)) return <CustomInstrument id={id} contract={query.contract} />;

  // The background tick already paid for these bars; serve its page instead of
  // six upstream requests on every click.
  const store = createStore();
  const cached = await readCachedPage(id, query.contract, store);
  if (cached) {
    await stampEntryPage(cached.page, store);
    const history = await loadSignalHistory(id, store, { skipKey: cached.page.live.signal?.key });
    return <InstrumentScreen initial={cached.page} history={history} />;
  }

  const now = new Date();
  const data = await loadInstrumentPage(id, query.contract, now);
  if (!data) notFound();
  await recordEntryPage(data, store, now);
  await writeCachedPage(data, store);
  const history = await loadSignalHistory(id, store, { skipKey: data.live.signal?.key });
  return <InstrumentScreen initial={data} history={history} />;
}
