import { notFound } from "next/navigation";
import { CustomInstrument } from "@/components/custom-instrument";
import { InstrumentScreen } from "@/components/instrument-screen";
import { loadInstrumentPage } from "@/lib/market/present";
import { findInstrument } from "@/lib/watchlist";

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
  const data = await loadInstrumentPage(id, query.contract);
  if (!data) notFound();
  return <InstrumentScreen initial={data} />;
}
