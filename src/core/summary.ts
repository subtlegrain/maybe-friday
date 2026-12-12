import { CalDate, WEEKDAYS, addDays, formatShort, weekdayOf } from './dates';
import { SimResult, probByOffset } from './sim';

export interface Headline {
  weekday: string; // e.g. "Friday"
  pct: number; // integer percent chance of finishing by that day
  offset: number;
  date: CalDate;
}

/** "Maybe <weekday of P50>: <chance by that day>%". */
export function headline(res: SimResult, today: CalDate): Headline {
  const date = addDays(today, res.p50);
  return {
    weekday: WEEKDAYS[weekdayOf(date)],
    pct: Math.round(probByOffset(res, res.p50) * 100),
    offset: res.p50,
    date,
  };
}

export function relativeLabel(offset: number): string {
  if (offset === 0) return 'today';
  if (offset === 1) return 'tomorrow';
  if (offset < 7) return `in ${offset} days`;
  const w = Math.round(offset / 7);
  return `in ~${w} week${w > 1 ? 's' : ''}`;
}

export function plainSummary(projectName: string, res: SimResult, today: CalDate, opts: { dist: string; tasks: number }): string {
  const h = headline(res, today);
  const d = (o: number) => formatShort(addDays(today, o));
  const pct = (o: number) => Math.round(probByOffset(res, o) * 100);
  const lines = [
    `*${projectName}*: Maybe ${h.weekday}: ${h.pct}%`,
    `• ${pct(res.p50)}% by ${d(res.p50)} (P50)`,
    `• ${pct(res.p80)}% by ${d(res.p80)} (P80)`,
    `• ${pct(res.p95)}% by ${d(res.p95)} (P95)`,
  ];
  if (res.biasCount) lines.push(`• Adjusted for my track record: I usually run ${res.biasMedian.toFixed(2)}x my estimates (${res.biasCount} past tasks)`);
  const top = res.risks[0];
  if (top && top.share > 0) lines.push(`• Biggest risk: ${top.name} (${Math.round(top.share * 100)}% of the uncertainty)`);
  lines.push(`_${res.runs.toLocaleString('en-US')} simulated futures, ${opts.tasks} tasks, ${opts.dist.toUpperCase()} estimates_`);
  return lines.join('\n');
}
