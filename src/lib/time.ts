const SHANGHAI = "Asia/Shanghai";

/** YYYY-MM-DD HH:mm:ss in Asia/Shanghai. */
export function formatShanghai(date: Date, withSeconds = true): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: SHANGHAI,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: withSeconds ? "2-digit" : undefined,
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const day = `${get("year")}-${get("month")}-${get("day")}`;
  const clock = withSeconds
    ? `${get("hour")}:${get("minute")}:${get("second")}`
    : `${get("hour")}:${get("minute")}`;
  return `${day} ${clock}`;
}

export function shanghaiDateParts(date: Date): { year: number; month: number; day: number; weekday: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: SHANGHAI,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    weekday: get("weekday"),
  };
}

export function isShanghaiWeekend(date: Date): boolean {
  const { weekday } = shanghaiDateParts(date);
  return weekday === "Sat" || weekday === "Sun";
}

/** Parse a Shanghai wall-clock bar time to UTC milliseconds. */
export function shanghaiToUtcMs(time: string): number {
  const trimmed = time.trim();
  const [day, clock = "00:00:00"] = trimmed.split(" ");
  const normalized = clock.length === 5 ? `${clock}:00` : clock;
  const ms = Date.parse(`${day}T${normalized}+08:00`);
  return Number.isNaN(ms) ? 0 : ms;
}

export function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}
