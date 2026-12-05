import { runScan } from "@/lib/market/present";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST() {
  try {
    const board = await runScan(new Date());
    return Response.json(board);
  } catch (error) {
    const message = error instanceof Error ? error.message : "扫描失败";
    return Response.json({ error: message }, { status: 500 });
  }
}
