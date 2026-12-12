/** localStorage wrapper with an in-memory fallback (sandboxed iframes, private mode). */
const mem = new Map<string, string>();

export function load<T>(key: string): T | null {
  let raw: string | null = null;
  try {
    raw = globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    raw = null;
  }
  if (raw == null) raw = mem.get(key) ?? null;
  if (raw == null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function save(key: string, value: unknown): void {
  const raw = JSON.stringify(value);
  mem.set(key, raw);
  try {
    globalThis.localStorage?.setItem(key, raw);
  } catch {
    /* in-memory only */
  }
}

export function remove(key: string): void {
  mem.delete(key);
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    /* ignore */
  }
}
