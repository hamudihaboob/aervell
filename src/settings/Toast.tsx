import { useEffect, useState } from "react";
import { onSay } from "./actions";

/** Short messages from actions (recipe results, copy confirmations). Rendered in the page, or inside an open dialog (the page is inert then). */
export function Toast() {
  const [toast, setToast] = useState<{ text: string; n: number } | null>(null);
  useEffect(() => onSay((text) => setToast((t) => ({ text, n: (t?.n ?? 0) + 1 }))), []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 2400); return () => clearTimeout(t); }, [toast]);
  return <div className="toast-slot" aria-live="polite">{toast && <p className="toast" key={toast.n}>{toast.text}</p>}</div>;
}
