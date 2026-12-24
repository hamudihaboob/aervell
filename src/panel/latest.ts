/** Wraps a slow setter (DDC/CI brightness takes ~50 ms a call): one call in flight, and of the values
 *  that arrive meanwhile only the newest is sent next. */
export function latest<T>(send: (v: T) => Promise<unknown>) {
  let busy = false, waiting: { v: T } | null = null;
  const run = (v: T) => {
    if (busy) { waiting = { v }; return; }
    busy = true;
    send(v).catch(() => {}).finally(() => {
      busy = false;
      const next = waiting;
      waiting = null;
      if (next) run(next.v);
    });
  };
  return run;
}
