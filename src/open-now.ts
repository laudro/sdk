import type { HoursKind, LocationHours } from "@laudrohq/contracts";

export interface OpenNow {
  open: boolean;
  /** When the current interval ends (ISO with offset), if open. */
  closes_at: string | null;
  /** Start of the next interval in the given hours, if closed and one is known. */
  next_opens_at: string | null;
}

/**
 * Is the location open at `now`? Uses the resolved intervals of /v1/hours, which already
 * merge special days and carry UTC offsets, so no time zone maths is needed here.
 * Ask /v1/hours from yesterday so an interval that runs past midnight is included.
 */
export function openNow(
  hours: Pick<LocationHours, "days">,
  now: Date = new Date(),
  kind: HoursKind = "open",
): OpenNow {
  const t = now.getTime();
  let next: { at: number; iso: string } | null = null;
  for (const day of hours.days) {
    const k = day[kind];
    if (!k || k.closed) continue;
    for (const iv of k.intervals) {
      const opens = Date.parse(iv.opens_at);
      const closes = Date.parse(iv.closes_at);
      if (opens <= t && t < closes) {
        return { open: true, closes_at: iv.closes_at, next_opens_at: null };
      }
      if (opens > t && (!next || opens < next.at)) next = { at: opens, iso: iv.opens_at };
    }
  }
  return { open: false, closes_at: null, next_opens_at: next?.iso ?? null };
}
