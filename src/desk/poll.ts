// Each webview owns only its currently mounted sources. A hidden document
// suspends timers. A manual refresh during a read queues one fresh read.
type Source<T> = {
  listeners: Set<(value: T) => void>;
  latest?: T;
  run: () => void;
  stop: () => void;
};
const sources = new Map<string, Source<unknown>>();

export function refresh(key: string) { sources.get(key)?.run(); }

export function subscribe<T>(key: string, load: (signal: AbortSignal) => Promise<T>,
  ms: number, listener: (value: T) => void) {
  let source = sources.get(key) as Source<T> | undefined;
  if (!source) {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false, queued = false, failed = 0;
    const run = async () => {
      clearTimeout(timer);
      if (signal.aborted || document.hidden) return;
      if (busy) { queued = true; return; }
      busy = true;
      try {
        const value = await load(signal);
        failed = 0;
        if (!signal.aborted && !queued) {
          source!.latest = value;
          for (const receive of source!.listeners) receive(value);
        }
      } catch {
        // Keep the last good value on a temporary file lock or network error, and try again soon: after a PC start
        // the network can come up later than the widgets.
        failed++;
      } finally {
        busy = false;
        if (!signal.aborted && !document.hidden) {
          timer = setTimeout(run, queued ? 0 : failed ? Math.min(ms, 2500 * 2 ** failed) : ms);
        }
        queued = false;
      }
    };
    source = { listeners: new Set(), run, stop() {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", run);
    } };
    sources.set(key, source as Source<unknown>);
    document.addEventListener("visibilitychange", run);
    void run();
  }
  source.listeners.add(listener);
  if ("latest" in source) listener(source.latest as T);
  return () => {
    source.listeners.delete(listener);
    if (!source.listeners.size) {
      source.stop();
      sources.delete(key);
    }
  };
}
