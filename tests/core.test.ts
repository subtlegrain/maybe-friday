import { describe, expect, it } from 'vitest';
import { simulate, percentileSorted, probByOffset, sampleDuration } from '../src/core/sim';
import { CycleError, Settings, Task, findCycle, topoOrder } from '../src/core/model';
import { WorkCalendar, addDays, diffDays, weekdayOf } from '../src/core/dates';
import { headline, plainSummary } from '../src/core/summary';
import { sampleProject } from '../src/core/sample';
import { mulberry32 } from '../src/core/rng';

const MON_FRI = [false, true, true, true, true, true, false];
const base: Settings = { hoursPerDay: 8, workers: 1, workingDays: MON_FRI, dist: 'pert', useBias: false };
const MONDAY = 1;

function run(tasks: Task[], s: Partial<Settings> = {}, extra: Partial<Parameters<typeof simulate>[0]> = {}) {
  return simulate({ tasks, settings: { ...base, ...s }, history: [], runs: 4000, seed: 42, todayWeekday: MONDAY, ...extra });
}

describe('simulation', () => {
  it('is deterministic for a given seed', () => {
    const p = sampleProject();
    const a = simulate({ ...p, runs: 3000, seed: 7, todayWeekday: 3 });
    const b = simulate({ ...p, runs: 3000, seed: 7, todayWeekday: 3 });
    expect(Array.from(a.hours)).toEqual(Array.from(b.hours));
    expect(a.histogram).toEqual(b.histogram);
    const c = simulate({ ...p, runs: 3000, seed: 8, todayWeekday: 3 });
    expect(Array.from(c.hours)).not.toEqual(Array.from(a.hours));
  });

  it('produces monotonic percentiles for both distributions', () => {
    for (const dist of ['pert', 'triangular'] as const) {
      const p = sampleProject();
      const r = simulate({ ...p, settings: { ...p.settings, dist }, runs: 5000, seed: 1, todayWeekday: 2 });
      expect(r.p50).toBeLessThanOrEqual(r.p80);
      expect(r.p80).toBeLessThanOrEqual(r.p95);
      const sorted = Float64Array.from(r.hours).sort();
      let prev = -Infinity;
      for (let q = 0.01; q <= 1; q += 0.01) {
        const v = percentileSorted(sorted, q);
        expect(v).toBeGreaterThanOrEqual(prev);
        prev = v;
      }
      let prevP = 0;
      for (let o = r.minOffset; o <= r.maxOffset; o++) {
        const pr = probByOffset(r, o);
        expect(pr).toBeGreaterThanOrEqual(prevP);
        prevP = pr;
      }
      expect(prevP).toBe(1);
    }
  });

  it('a bias above 1 shifts P50 later', () => {
    const p = sampleProject();
    const history = [1.5, 1.6, 1.4, 1.8, 1.5].map((k, i) => ({ name: `h${i}`, estimate: 4, actual: 4 * k }));
    const off = simulate({ ...p, settings: { ...p.settings, useBias: false }, history, runs: 5000, seed: 3, todayWeekday: 1 });
    const on = simulate({ ...p, settings: { ...p.settings, useBias: true }, history, runs: 5000, seed: 3, todayWeekday: 1 });
    expect(on.biasMedian).toBeCloseTo(1.5);
    expect(on.p50).toBeGreaterThan(off.p50);
    expect(on.meanHours).toBeGreaterThan(off.meanHours * 1.3);
  });

  it('zero-variance tasks give the exact date', () => {
    const tasks: Task[] = [
      { id: 'a', name: 'A', o: 8, m: 8, p: 8, deps: [] },
      { id: 'b', name: 'B', o: 12, m: 12, p: 12, deps: ['a'] },
    ];
    // 20h at 8h/day = 3 working days starting Monday -> Wednesday (offset 2)
    const r = run(tasks);
    expect(r.minOffset).toBe(2);
    expect(r.maxOffset).toBe(2);
    expect(r.p50).toBe(2);
    expect(r.p95).toBe(2);
    expect(r.histogram).toEqual([4000]);
    for (const dist of ['pert', 'triangular'] as const) expect(sampleDuration(mulberry32(1), 5, 5, 5, dist)).toBe(5);
  });

  it('skips weekends', () => {
    // 6 days of work from Monday: Mon..Fri, then next Monday (offset 7)
    const r = run([{ id: 'a', name: 'A', o: 48, m: 48, p: 48, deps: [] }]);
    expect(r.p50).toBe(7);
    // starting Friday (5): Fri, Mon -> offset 3
    const f = run([{ id: 'a', name: 'A', o: 16, m: 16, p: 16, deps: [] }], {}, { todayWeekday: 5 });
    expect(f.p50).toBe(3);
    // starting Saturday: first working day is Monday (offset 2)
    const s = run([{ id: 'a', name: 'A', o: 1, m: 1, p: 1, deps: [] }], {}, { todayWeekday: 6 });
    expect(s.p50).toBe(2);
    const cal = new WorkCalendar(MONDAY, MON_FRI);
    for (let k = 1; k < 60; k++) expect(cal.isWorking(cal.offsetForWorkingDays(k))).toBe(true);
  });

  it('rejects dependency cycles', () => {
    const tasks: Task[] = [
      { id: 'a', name: 'A', o: 1, m: 2, p: 3, deps: ['c'] },
      { id: 'b', name: 'B', o: 1, m: 2, p: 3, deps: ['a'] },
      { id: 'c', name: 'C', o: 1, m: 2, p: 3, deps: ['b'] },
    ];
    expect(() => run(tasks)).toThrow(CycleError);
    expect(findCycle(tasks)).toEqual(['A', 'C', 'B', 'A']);
    expect(findCycle([{ id: 'x', name: 'X', o: 1, m: 1, p: 1, deps: ['x'] }])).not.toBeNull();
    expect(findCycle(sampleProject().tasks)).toBeNull();
    const order = topoOrder(sampleProject().tasks).map((t) => t.id);
    expect(order.indexOf('t3')).toBeLessThan(order.indexOf('t4'));
  });

  it('parallel workers respect dependencies and shorten the schedule', () => {
    const tasks: Task[] = [
      { id: 'a', name: 'A', o: 8, m: 8, p: 8, deps: [] },
      { id: 'b', name: 'B', o: 8, m: 8, p: 8, deps: [] },
      { id: 'c', name: 'C', o: 8, m: 8, p: 8, deps: ['a', 'b'] },
    ];
    expect(run(tasks, { workers: 1 }).hours[0]).toBe(24);
    expect(run(tasks, { workers: 2 }).hours[0]).toBe(16);
    expect(run(tasks, { workers: 3 }).hours[0]).toBe(16);
  });

  it('ranks the widest task as the biggest risk and ignores finished tasks', () => {
    const tasks: Task[] = [
      { id: 'a', name: 'Narrow', o: 4, m: 5, p: 6, deps: [] },
      { id: 'b', name: 'Wide', o: 2, m: 5, p: 30, deps: [] },
      { id: 'c', name: 'Done', o: 100, m: 100, p: 100, deps: [], done: true },
    ];
    const r = run(tasks);
    expect(r.risks.map((x) => x.name)).toEqual(['Wide', 'Narrow']);
    expect(r.risks[0].share + r.risks[1].share).toBeCloseTo(1, 1);
    expect(r.meanHours).toBeLessThan(30);
  });
});

describe('dates and summary', () => {
  it('does calendar math without time zones', () => {
    expect(addDays({ y: 2026, m: 12, d: 30 }, 3)).toEqual({ y: 2027, m: 1, d: 2 });
    expect(addDays({ y: 2024, m: 2, d: 28 }, 1)).toEqual({ y: 2024, m: 2, d: 29 });
    expect(diffDays({ y: 2026, m: 3, d: 1 }, { y: 2026, m: 4, d: 1 })).toBe(31);
    expect(weekdayOf({ y: 2026, m: 12, d: 11 })).toBe(5); // Friday
  });

  it('builds the headline and plain-text summary from real numbers', () => {
    const today = { y: 2026, m: 12, d: 7 }; // Monday
    const p = sampleProject();
    const r = simulate({ ...p, runs: 10000, seed: 2026, todayWeekday: weekdayOf(today) });
    const h = headline(r, today);
    expect(h.pct).toBeGreaterThanOrEqual(50);
    expect(h.weekday).toMatch(/day$/);
    const s = plainSummary(p.name, r, today, { dist: 'pert', tasks: 7 });
    expect(s).toContain(`Maybe ${h.weekday}: ${h.pct}%`);
    expect(s).toContain('10,000 simulated futures');
  });
});
