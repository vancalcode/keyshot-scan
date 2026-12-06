import { notFound } from "next/navigation";
import { CustomInstrument } from "@/components/custom-instrument";
import { InstrumentScreen } from "@/components/instrument-screen";
import { loadInstrumentPage } from "@/lib/market/present";
import { readCachedPage, writeCachedPage } from "@/lib/server/pages";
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
  const cached = await readCachedPage(id, query.contract);
  if (cached) return <InstrumentScreen initial={cached.page} />;

  const data = await loadInstrumentPage(id, query.contract);
  if (!data) notFound();
  await writeCachedPage(data);
  return <InstrumentScreen initial={data} />;
}
