import { simulate, SimInput } from './core/sim';
import { CycleError } from './core/model';

self.onmessage = (ev: MessageEvent<{ id: number; input: SimInput }>) => {
  const { id, input } = ev.data;
  try {
    const result = simulate(input);
    (self as unknown as Worker).postMessage({ id, result }, [result.offsets.buffer, result.hours.buffer]);
  } catch (e) {
    const cycle = e instanceof CycleError ? e.cycle : null;
    (self as unknown as Worker).postMessage({ id, error: (e as Error).message, cycle });
  }
};
