import { DistKind, HistoryEntry, Settings, Task, biasRatios, medianOf, normalizeEstimate, topoOrder } from './model';
import { Rng, beta, mulberry32 } from './rng';
import { WorkCalendar } from './dates';

export interface SimInput {
  tasks: Task[];
  settings: Settings;
  history: HistoryEntry[];
  runs: number;
  seed: number;
  todayWeekday: number; // 0 = Sunday; injected so results never depend on the clock
}

export interface TaskRisk {
  id: string;
  name: string;
  share: number; // fraction of total variance attributable (cov(task,total)/var(total))
  p10: number;
  p50: number;
  p90: number;
}

export interface SimResult {
  runs: number;
  /** Calendar-day offset from today of each simulated finish. */
  offsets: Int32Array;
  /** Working hours (makespan) of each simulated run. */
  hours: Float64Array;
  minOffset: number;
  maxOffset: number;
  /** histogram[i] = runs finishing on offset minOffset + i. */
  histogram: number[];
  p50: number;
  p80: number;
  p95: number;
  meanHours: number;
  risks: TaskRisk[];
  biasMedian: number; // 1 when bias is off or there is no history
  biasCount: number;
}

export function sampleDuration(rng: Rng, o: number, m: number, p: number, kind: DistKind): number {
  if (p - o <= 1e-12) return m;
  if (kind === 'triangular') {
    const u = rng();
    const fc = (m - o) / (p - o);
    return u < fc ? o + Math.sqrt(u * (p - o) * (m - o)) : p - Math.sqrt((1 - u) * (p - o) * (p - m));
  }
  const a = 1 + (4 * (m - o)) / (p - o);
  const b = 1 + (4 * (p - m)) / (p - o);
  return o + beta(rng, a, b) * (p - o);
}

/** Nearest-rank percentile of a sorted array (monotonic in q by construction). */
export function percentileSorted(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (!n) return 0;
  const idx = Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1));
  return sorted[idx];
}

export function simulate(input: SimInput): SimResult {
  const { settings, history, runs, seed, todayWeekday } = input;
  const active = input.tasks.filter((t) => !t.done);
  const order = topoOrder(active); // throws CycleError
  const est = order.map((t) => normalizeEstimate(t));
  const idx = new Map(order.map((t, i) => [t.id, i]));
  const depIdx = order.map((t) => t.deps.map((d) => idx.get(d)).filter((i): i is number => i !== undefined));
  const ratios = settings.useBias ? biasRatios(history) : [];
  const nR = ratios.length;
  const workers = Math.max(1, Math.floor(settings.workers || 1));
  const hpd = Math.max(0.25, settings.hoursPerDay || 1);
  const cal = new WorkCalendar(todayWeekday, settings.workingDays);
  const rng = mulberry32(seed);

  const nT = order.length;
  const samples = order.map(() => new Float64Array(runs));
  const offsets = new Int32Array(runs);
  const hours = new Float64Array(runs);
  const finish = new Float64Array(nT);
  const lanes = new Float64Array(workers);

  for (let r = 0; r < runs; r++) {
    lanes.fill(0);
    let makespan = 0;
    // Bias is partly shared across a run (a bad week slows everything) and partly per task:
    // each task scales by the geometric mean of a run-level and a task-level bootstrap draw.
    const runRatio = nR ? ratios[Math.floor(rng() * nR)] : 1;
    for (let i = 0; i < nT; i++) {
      const e = est[i];
      let dur = sampleDuration(rng, e.o, e.m, e.p, settings.dist);
      if (nR) dur *= Math.sqrt(runRatio * ratios[Math.floor(rng() * nR)]);
      samples[i][r] = dur;
      let ready = 0;
      for (const d of depIdx[i]) if (finish[d] > ready) ready = finish[d];
      let li = 0;
      for (let l = 1; l < workers; l++) if (lanes[l] < lanes[li]) li = l;
      const start = Math.max(ready, lanes[li]);
      const f = start + dur;
      lanes[li] = f;
      finish[i] = f;
      if (f > makespan) makespan = f;
    }
    hours[r] = makespan;
    offsets[r] = cal.offsetForHours(makespan, hpd);
  }

  const sortedOff = Int32Array.from(offsets).sort();
  const minOffset = runs ? sortedOff[0] : 0;
  const maxOffset = runs ? sortedOff[runs - 1] : 0;
  const histogram = new Array(maxOffset - minOffset + 1).fill(0);
  for (let r = 0; r < runs; r++) histogram[offsets[r] - minOffset]++;

  let sumT = 0;
  for (let r = 0; r < runs; r++) sumT += hours[r];
  const meanT = runs ? sumT / runs : 0;
  let varT = 0;
  for (let r = 0; r < runs; r++) varT += (hours[r] - meanT) ** 2;
  varT = runs ? varT / runs : 0;

  const risks: TaskRisk[] = order.map((t, i) => {
    const s = samples[i];
    let m = 0;
    for (let r = 0; r < runs; r++) m += s[r];
    m = runs ? m / runs : 0;
    let cov = 0;
    for (let r = 0; r < runs; r++) cov += (s[r] - m) * (hours[r] - meanT);
    cov = runs ? cov / runs : 0;
    const sorted = Float64Array.from(s).sort();
    return {
      id: t.id,
      name: t.name,
      share: varT > 1e-12 ? Math.max(0, cov / varT) : 0,
      p10: percentileSorted(sorted, 0.1),
      p50: percentileSorted(sorted, 0.5),
      p90: percentileSorted(sorted, 0.9),
    };
  });
  risks.sort((a, b) => b.share - a.share);

  return {
    runs,
    offsets,
    hours,
    minOffset,
    maxOffset,
    histogram,
    p50: percentileSorted(sortedOff, 0.5),
    p80: percentileSorted(sortedOff, 0.8),
    p95: percentileSorted(sortedOff, 0.95),
    meanHours: meanT,
    risks,
    biasMedian: nR ? medianOf(ratios) : 1,
    biasCount: nR,
  };
}

/** Probability (0-1) of finishing on or before calendar offset `off`. */
export function probByOffset(res: Pick<SimResult, 'histogram' | 'minOffset' | 'runs'>, off: number): number {
  if (!res.runs) return 1;
  let c = 0;
  for (let i = 0; i < res.histogram.length && res.minOffset + i <= off; i++) c += res.histogram[i];
  return c / res.runs;
}
