/**
 * Calendar math on plain {y, m, d} values. All arithmetic goes through Date.UTC so
 * results never depend on the host time zone. Format for display at the UI edge only.
 */
export interface CalDate { y: number; m: number; d: number } // m is 1-12

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86400000;

/** Today's local calendar date (the only place a real clock is read). */
export function localToday(now: Date = new Date()): CalDate {
  return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
}

export function weekdayOf(c: CalDate): number {
  return new Date(Date.UTC(c.y, c.m - 1, c.d)).getUTCDay();
}

export function addDays(c: CalDate, days: number): CalDate {
  const t = new Date(Date.UTC(c.y, c.m - 1, c.d) + days * DAY_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

export function diffDays(a: CalDate, b: CalDate): number {
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / DAY_MS);
}

export function formatShort(c: CalDate): string {
  return `${WEEKDAYS_SHORT[weekdayOf(c)]} ${c.d} ${MONTHS_SHORT[c.m - 1]}`;
}

export function toKey(c: CalDate): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${c.y}-${p(c.m)}-${p(c.d)}`;
}

/**
 * Builds a lookup: workingDayIndex k (1-based count of working days needed) -> calendar
 * day offset from today. Today counts as day 1 if it is a working day.
 */
export class WorkCalendar {
  private table: number[] = [0];
  constructor(private todayWeekday: number, private working: boolean[]) {
    if (working.length !== 7 || !working.some(Boolean)) throw new Error('At least one working day is required');
  }
  /** Calendar offset (days after today) on which the k-th working day falls. k=0 -> 0. */
  offsetForWorkingDays(k: number): number {
    if (k <= 0) return 0;
    while (this.table.length <= k) {
      const prev = this.table.length === 1 ? -1 : this.table[this.table.length - 1];
      let off = prev + 1;
      while (!this.working[(this.todayWeekday + off) % 7]) off++;
      this.table.push(off);
    }
    return this.table[k];
  }
  /** Calendar offset on which `hours` of work completes at `hoursPerDay`. */
  offsetForHours(hours: number, hoursPerDay: number): number {
    if (hours <= 1e-9) return 0;
    const k = Math.ceil(hours / hoursPerDay - 1e-9);
    return this.offsetForWorkingDays(k);
  }
  isWorking(offset: number): boolean {
    return this.working[(((this.todayWeekday + offset) % 7) + 7) % 7];
  }
}
