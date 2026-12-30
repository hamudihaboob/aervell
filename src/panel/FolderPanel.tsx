import { useLayoutEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "../ui/Button";
import { timing } from "../ui/tokens";
import { Divider } from "../ui/Surfaces";
import { AppIcon } from "../menu/AppIcon";
import { folderName } from "../folders";

type Entry = [name: string, path: string, directory: boolean];

export default function FolderPanel({ path, close, onReady }: { path: string; close: () => void; onReady: () => void }) {
  const [items, setItems] = useState<Entry[]>([]);
  const [message, setMessage] = useState("Loading…");
  useLayoutEffect(() => {
    let live = true;
    // Let the first native measurement include the grid. Slow volumes can show a loading state.
    const timer = window.setTimeout(onReady, timing.pop);
    invoke<Entry[]>("folder_items", { path }).then(rows => {
      if (!live) return;
      setItems(rows.slice(0, 120));
      setMessage(!rows.length ? "This folder is empty." : rows.length > 120 ? "Open in Explorer to see all files." : "");
    }, () => { if (live) setMessage("This folder is unavailable."); });
    return () => { live = false; clearTimeout(timer); };
  }, [path]);
  useLayoutEffect(() => {
    if (message !== "Loading…") onReady();
  }, [message, items]);
  function open(target: string) {
    close();
    void invoke("launch", { path: target });
  }
  return <div className="folder-panel" aria-label={folderName(path)}>
    <div className="folder-heading">
      <strong title={path}>{folderName(path)}</strong>
      <Button variant="tinted" size="sm" onClick={() => open(path)}>Open in Explorer</Button>
    </div>
    <Divider />
    {message && <div role="status" className="recent-caption">{message}</div>}
    {!!items.length && <div className="folder-items" onKeyDown={e => {
      const buttons = [...e.currentTarget.querySelectorAll("button")];
      const index = buttons.indexOf(e.target as HTMLButtonElement);
      const offset = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: -4, ArrowDown: 4 }[e.key];
      if (offset) { e.preventDefault(); buttons[index + offset]?.focus(); }
    }}>
      {items.map(([name, item, directory]) => <Button key={item} title={name} onClick={() => open(item)}>
        <AppIcon path={item} size={36} fallback={directory ? "folder" : "file"} />
        <span className="folder-name">{name}</span>
      </Button>)}
    </div>}
  </div>;
}
