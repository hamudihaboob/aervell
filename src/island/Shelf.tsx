import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Button, Icon } from "../ui";
import { AppIcon } from "../menu/AppIcon";
import { folderName } from "../folders";
import { Pill } from "./Pages";

type Snapshot = { revision: number; paths: string[] };

export function useShelf(open: () => void) {
  const [snapshot, set] = useState<Snapshot>({ revision: 0, paths: [] });
  const [hover, setHover] = useState(false);
  const [error, setError] = useState("");
  const outgoing = useRef(false);
  const receive = (next: Snapshot) => set(prev => next.revision >= prev.revision ? next : prev);
  function change(args: { add?: string[]; remove?: string; clear?: boolean }) {
    setError("");
    void invoke<Snapshot>("shelf", args).then(receive, e => setError(String(e)));
  }
  useEffect(() => {
    const me = getCurrentWebviewWindow();
    const off = me.listen<Snapshot>("shelf:changed", e => receive(e.payload));
    void off.then(() => change({}));
    return () => { void off.then(f => f()); };
  }, []);
  useEffect(() => {
    const me = getCurrentWebviewWindow();
    const hover = me.listen<boolean>("shelf:hover", e => setHover(!outgoing.current && e.payload));
    const drop = me.listen<string[]>("shelf:drop", e => {
      setHover(false);
      if (!outgoing.current) { open(); change({ add: e.payload }); }
    });
    return () => { void hover.then(f => f()); void drop.then(f => f()); };
  }, []);
  async function drag(path: string) {
    if (outgoing.current) return;
    outgoing.current = true;
    setError("");
    try { await invoke("shelf_drag", { path }); }
    catch (e) { setError(String(e)); }
    finally { outgoing.current = false; }
  }
  return { paths: snapshot.paths, hover, change, error, drag };
}

export function ShelfPage({ shelf }: { shelf: ReturnType<typeof useShelf> }) {
  const { paths, hover, change, drag, error } = shelf;
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  return <section className="isl-shelf" aria-label="File Shelf" data-drop={hover || undefined}>
    <div className="shelf-head">
      <Icon bare name="folder" size="xl" /><b>File Shelf</b>
      <span>{paths.length} / 32</span>
      {!!paths.length && <Pill text="Clear" onClick={() => change({ clear: true })} />}
    </div>
    {!paths.length || hover ? <div className="shelf-empty">
      <Icon bare name={hover ? "plus" : "folder"} size={32} />
      <b>{hover ? "Drop to add" : "Drop files or folders here"}</b>
      <small>{error || "Keep them handy until Aervell quits."}</small>
    </div> : <>
      <small role="status">{error || "Drag to copy. Click a file to show it in Explorer."}</small>
      <div className="shelf-list">
        {paths.map(path => <div key={path} className="shelf-row">
          <Button className="shelf-item" title={path} onPointerDown={e => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
          }} onPointerMove={e => {
            const from = start.current;
            if (!from || e.pointerId !== from.id || !(e.buttons & 1) || Math.hypot(e.clientX - from.x, e.clientY - from.y) < 5) return;
            start.current = null;
            e.currentTarget.releasePointerCapture(e.pointerId);
            void drag(path);
          }} onPointerCancel={() => { start.current = null; }}
          onDragStart={e => e.preventDefault()}
          onClick={e => {
            if (e.detail === 0 || start.current) void invoke("reveal", { path });
            start.current = null;
          }}>
            <AppIcon path={path} size={24} fallback="file" />
            <span>{folderName(path)}</span>
          </Button>
          <Button className="shelf-remove" aria-label={"Remove " + folderName(path) + " from shelf"} onClick={() => change({ remove: path })}>
            <Icon bare name="x" size="md" />
          </Button>
        </div>)}
      </div>
    </>}
  </section>;
}
