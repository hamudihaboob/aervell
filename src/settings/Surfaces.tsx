import { Button } from "../ui/Button";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { WIDGETS, widgetId, type WidgetId } from "./features";
import { keepRemoved, widgetList } from "../widgets/list";
import { onSetting, run, valueOf } from "./actions";
import { Icon } from "../ui/Icon";
import { Toast } from "./Toast";

/** A native modal dialog: focus trap, Escape and backdrop come with it. Dismiss closes the mounted dialog first
 *  (focus returns to the opener); its close event then updates the route. */
function Dialog({ label, kind, close, children }: { label: string; kind: string; close: () => void; children: (dismiss: () => void) => ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  // Unmounting (the route already moved on) closes the dialog too; that close must not rewrite the route.
  const unmounting = useRef(false);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => { unmounting.current = true; d.close(); }; }, []);
  const dismiss = () => ref.current?.close();
  return (
    <dialog ref={ref} className={`dialog dialog-${kind}`} aria-label={label} onClose={() => { if (!unmounting.current) close(); }}
      onClick={(e) => { if (e.target === e.currentTarget) dismiss(); }}>
      {children(dismiss)}
      <Button type="button" className="btn btn-ghost btn-icon dialog-x" aria-label="Close" onClick={dismiss}><Icon name="x" /></Button>
      <Toast />
    </dialog>
  );
}

export function WidgetPicker({ close }: { close: () => void }) {
  const shownIn = (c: string) => WIDGETS[c];
  const cats = Object.keys(WIDGETS);
  const total = cats.reduce((n, c) => n + shownIn(c).length, 0);
  const [cat, setCat] = useState(cats[0]);
  const [q, setQ] = useState("");
  // The dock's widget list; each widget toggles in it.
  const [added, setAdded] = useState(() => widgetList(valueOf<unknown>("widgets.list", undefined)));
  useEffect(() => onSetting("widgets.list", (v) => setAdded(widgetList(v))), []);
  const save = (next: WidgetId[]) => { setAdded(next); run("widgets.list", keepRemoved(valueOf<unknown>("widgets.list", undefined), next)); };
  const t = q.trim().toLowerCase();
  const list = t ? cats.flatMap((c) => shownIn(c).filter((w) => w.toLowerCase().includes(t)).map((w) => [c, w])) : shownIn(cats.includes(cat) ? cat : cats[0] ?? cat).map((w) => [cat, w]);
  return (
    <Dialog label="Add widgets" kind="picker" close={close}>{(dismiss) => <>
      <div className="dialog-head">
        <h2 className="dialog-title">Add widgets</h2>
        <p className="dialog-desc">{total} widgets in {cats.length} categories</p>
      </div>
      <div className="picker-bar">
        <div className="tabs" role="group" aria-label="Categories">
          {cats.map((c) => (
            <Button type="button" key={c} className="tab" aria-pressed={!t && c === cat} onClick={() => { setQ(""); setCat(c); }}>
              {c}<span className="count">{shownIn(c).length}</span>
            </Button>
          ))}
        </div>
        <label className="search search-sm">
          <Icon name="search" />
          <input type="search" name="widget-search" aria-label="Search widgets" placeholder="Search widgets" autoComplete="off" value={q} onChange={(e) => setQ(e.currentTarget.value)} />
        </label>
      </div>
      <div className="widget-grid" aria-live="polite">
        {list.length ? list.map(([c, w]) => (
          <div className="widget" key={c + w}>
            <span className="widget-name">{w}</span>
            <span className="row-hint">{c}</span>
            {added.includes(widgetId(w) as WidgetId) ? (
              <Button type="button" className="btn btn-ghost btn-sm" aria-pressed="true" onClick={() => save(added.filter((id) => id !== widgetId(w)))} aria-label={`Remove ${w}`}><Icon name="check" />Added</Button>
            ) : (
              <Button type="button" className="btn btn-outline btn-sm" onClick={() => save([...added, widgetId(w) as WidgetId])} aria-label={`Add ${w}`}><Icon name="plus" />Add</Button>
            )}
          </div>
        )) : (
          <div className="empty"><p>No widget matches “{q}”.</p><Button type="button" className="btn btn-outline" onClick={() => setQ("")}>Clear search</Button></div>
        )}
      </div>
      <div className="dialog-foot"><Button type="button" className="btn btn-primary" onClick={dismiss}>Done</Button></div>
    </>}</Dialog>
  );
}
