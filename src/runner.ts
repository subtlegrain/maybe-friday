import { simulate, SimInput, SimResult } from './core/sim';
import { CycleError } from './core/model';

export class SimError extends Error {
  constructor(msg: string, public cycle: string[] | null) {
    super(msg);
  }
}

type Pending = { resolve: (r: SimResult) => void; reject: (e: SimError) => void };

/** Runs simulations in a Web Worker, falling back to the main thread if workers fail. */
export class SimRunner {
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  mode: 'worker' | 'main' = 'main';

  constructor() {
    try {
      this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      this.mode = 'worker';
      this.worker.onmessage = (ev) => {
        const { id, result, error, cycle } = ev.data;
        const p = this.pending.get(id);
        if (!p) return;
        this.pending.delete(id);
        if (error) p.reject(new SimError(error, cycle));
        else p.resolve(result);
      };
      this.worker.onerror = (ev) => {
        ev.preventDefault?.();
        this.fallback();
      };
    } catch {
      this.fallback();
    }
  }

  private fallback() {
    this.worker?.terminate();
    this.worker = null;
    this.mode = 'main';
    const stuck = [...this.pending.entries()];
    this.pending.clear();
    for (const [, p] of stuck) p.reject(new SimError('retry', null));
  }

  run(input: SimInput): Promise<SimResult> {
    if (!this.worker) return this.runMain(input);
    const id = ++this.seq;
    return new Promise<SimResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) this.fallback();
      }, 4000);
      this.pending.set(id, {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          if (e.message === 'retry') this.runMain(input).then(resolve, reject);
          else reject(e);
        },
      });
      this.worker!.postMessage({ id, input });
    });
  }

  private runMain(input: SimInput): Promise<SimResult> {
    return new Promise((resolve, reject) => {
      try {
        resolve(simulate(input));
      } catch (e) {
        reject(new SimError((e as Error).message, e instanceof CycleError ? e.cycle : null));
      }
    });
  }
}
