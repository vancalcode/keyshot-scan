import { Workbench } from "@/components/workbench";
import { SNAPSHOT_BOARD } from "@/lib/snapshot";
import { isShanghaiWeekend } from "@/lib/time";

export const dynamic = "force-dynamic";

export default function HomePage() {
  return <Workbench initial={SNAPSHOT_BOARD} weekend={isShanghaiWeekend(new Date())} />;
}
