export type DistKind = 'pert' | 'triangular';

export interface Task {
  id: string;
  name: string;
  o: number; // optimistic hours
  m: number; // likely hours
  p: number; // pessimistic hours
  deps: string[];
  done?: boolean;
}

export interface Settings {
  hoursPerDay: number; // focused hours per person per working day
  workers: number; // parallel people / lanes
  workingDays: boolean[]; // index 0 = Sunday
  dist: DistKind;
  useBias: boolean;
}

export interface HistoryEntry {
  name: string;
  estimate: number; // the likely estimate, hours
  actual: number; // what it really took, hours
}

export interface Project {
  name: string;
  tasks: Task[];
  settings: Settings;
  history: HistoryEntry[];
}

export class CycleError extends Error {
  constructor(public cycle: string[]) {
    super(`Dependency cycle: ${cycle.join(' -> ')}`);
    this.name = 'CycleError';
  }
}

/** Normalises an estimate so that o <= m <= p and all are >= 0. */
export function normalizeEstimate(t: Pick<Task, 'o' | 'm' | 'p'>): { o: number; m: number; p: number } {
  const v = [t.o, t.m, t.p].map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
  const o = Math.min(v[0], v[1], v[2]);
  const p = Math.max(v[0], v[1], v[2]);
  const m = Math.min(Math.max(v[1], o), p);
  return { o, m, p };
}

/**
 * Topologically sorts active tasks. Dependencies on missing or finished tasks count
 * as already satisfied. Throws CycleError (with the cycle path) if one exists.
 */
export function topoOrder(tasks: Task[]): Task[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map<string, 0 | 1 | 2>();
  const out: Task[] = [];
  const stack: string[] = [];
  const visit = (t: Task) => {
    const s = state.get(t.id) ?? 0;
    if (s === 2) return;
    if (s === 1) {
      const i = stack.indexOf(t.id);
      throw new CycleError([...stack.slice(i), t.id].map((id) => byId.get(id)?.name ?? id));
    }
    state.set(t.id, 1);
    stack.push(t.id);
    for (const d of t.deps) {
      const dt = byId.get(d);
      if (dt && dt !== t) visit(dt);
      else if (dt === t) throw new CycleError([t.name, t.name]);
    }
    stack.pop();
    state.set(t.id, 2);
    out.push(t);
  };
  for (const t of tasks) visit(t);
  return out;
}

/** Returns a cycle description, or null if the graph is a DAG. */
export function findCycle(tasks: Task[]): string[] | null {
  try {
    topoOrder(tasks);
    return null;
  } catch (e) {
    if (e instanceof CycleError) return e.cycle;
    throw e;
  }
}

export function biasRatios(history: HistoryEntry[]): number[] {
  return history
    .filter((h) => h.estimate > 0 && h.actual > 0 && Number.isFinite(h.actual / h.estimate))
    .map((h) => h.actual / h.estimate);
}

export function medianOf(xs: number[]): number {
  if (!xs.length) return 1;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
