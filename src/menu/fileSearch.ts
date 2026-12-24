// File search for the Win menu: waits for typing to pause, and shows only the newest query's answer.
import type { FileHit } from "./logic";

export const FILE_DELAY_MS = 150;

export function createFileSearch(
  run: (q: string, seq: number) => Promise<[number, FileHit[]]>,
  onResult: (q: string, hits: FileHit[] | null) => void,
  delayMs = FILE_DELAY_MS,
) {
  let seq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => { clearTimeout(timer); seq++; };
  return {
    query(q: string) {
      cancel();
      const t = q.trim();
      if (!t) { onResult("", null); return; }
      const mine = seq;
      timer = setTimeout(() => {
        run(t, mine).then(
          ([answered, hits]) => { if (answered === seq) onResult(t, hits); },
          () => { if (mine === seq) onResult(t, null); },
        );
      }, delayMs);
    },
    cancel,
  };
}
