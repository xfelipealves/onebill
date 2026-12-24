import { useEffect, useState } from "react";
import type { InvoiceDetail, InvoiceRow } from "../../src/api/server.ts";

export type { InvoiceDetail, InvoiceRow };

export async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const body = await response.json().catch(() => ({ error: `The service answered ${response.status}.` }));
  if (!response.ok) throw new Error(body.error);
  return body as T;
}

export const send = (path: string, body: object) =>
  call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Asks again every second, and right away when `path` changes. Keeps the last good answer when a request fails. */
export function usePolled<T>(path: string | null): { data: T | null; offline: boolean; refresh: () => void } {
  const [state, setState] = useState<{ path: string | null; data: T | null; offline: boolean }>({ path, data: null, offline: false });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      try {
        const data = await call<T>(path);
        if (current) setState({ path, data, offline: false });
      } catch {
        if (current) setState((old) => ({ path, data: old.path === path ? old.data : null, offline: true }));
      }
      if (current) timer = setTimeout(ask, 1000);
    };
    void ask();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [path, tick]);
  return { data: state.path === path ? state.data : null, offline: state.offline, refresh: () => setTick((t) => t + 1) };
}
