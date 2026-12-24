import { speed } from "../ui/shellMotion";
import { timing } from "../ui/tokens";
import { Button } from "../ui/Button";
import { Module } from "../ui/Surfaces";
﻿import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "../ui/Icon";
import { ago, dismiss, useNotes } from "../notes";
import { monthGrid, shiftMonth, weekStartOf, weekdays } from "./month";

const locale = navigator.language;
const weekStart = weekStartOf(locale);

export default function Calendar({ close, onReady }: { close: () => void; onReady: () => void }) {
  const today = new Date();

  const [date, select] = useState(today);
  const title = date.toLocaleDateString(locale, { month: "long", year: "numeric" });
  const selected = useRef<HTMLButtonElement>(null);
  const focusDay = useRef(false);
  useEffect(() => {
    if (focusDay.current) selected.current?.focus({ preventScroll: true });
    focusDay.current = false;
  }, [date]);
  const step = (by: number) => select(shiftMonth(date, by));

  return (
    <>
      <header className="cal-head" aria-live="polite">
        <span>{date.toLocaleDateString(locale, { weekday: "long" })}</span>
        <b>{date.toLocaleDateString(locale, { day: "numeric", month: "long" })}</b>
      </header>
      <Module className="module cal" aria-label={title}>
        <div className="cal-bar">
          <span className="cal-title">{title}</span>
          <Button type="button" className="link" onClick={() => select(new Date())}>Today</Button>
          <Button type="button" className="round-sm gel" aria-label="Previous month" onClick={() => step(-1)}><span className="ink"><Icon name="chevron-left" size="lg" /></span></Button>
          <Button type="button" className="round-sm gel" aria-label="Next month" onClick={() => step(1)}><span className="ink"><Icon name="chevron-right" size="lg" /></span></Button>
        </div>
        <div className="cal-grid" onKeyDown={e => {
          const days: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
          if (!(e.key in days) && e.key !== "PageUp" && e.key !== "PageDown") return;
          e.preventDefault();
          focusDay.current = true;
          if (e.key in days) select(new Date(date.getFullYear(), date.getMonth(), date.getDate() + days[e.key]));
          else step(e.key === "PageUp" ? -1 : 1);
        }}>
          {weekdays(locale, weekStart).map((d, i) => <span key={i} className="cal-wd">{d}</span>)}
          {monthGrid(date.getFullYear(), date.getMonth(), weekStart).map(c => {
            const day = new Date(c.year, c.month, c.day);
            const active = c.inMonth && c.day === date.getDate();
            return <Button type="button" key={day.getTime()} ref={active ? selected : undefined}
              tabIndex={active ? 0 : -1} aria-pressed={active} onClick={() => select(day)}
              aria-label={day.toLocaleDateString(locale, { dateStyle: "full" })} aria-current={day.toDateString() === today.toDateString() ? "date" : undefined}
              className={["cal-day gel", c.inMonth ? "" : "other",
                // Without a circle of its own, only its number can be run into.
                active || day.toDateString() === today.toDateString() ? "" : "gel-free"].join(" ")}><span className="ink">{c.day}</span></Button>;
          })}
        </div>
      </Module>
      <Notifications close={close} onReady={onReady} />
    </>
  );
}

/** App picture size, CSS px. */
const PIC = 20;

function Notifications({ close, onReady }: { close: () => void; onReady: () => void }) {
  const list = useRef<HTMLUListElement>(null);
  const [failed, setFailed] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [limit, setLimit] = useState(12);
  const [notes, refresh] = useNotes(Math.ceil(PIC * devicePixelRatio), limit, clearing);
  // Measure the actual list before morphing. Never block on a stalled Windows listener.
  const loaded = notes !== undefined;
  useEffect(() => {
    if (loaded) { onReady(); return; }
    const timer = window.setTimeout(onReady, timing.panel);
    return () => clearTimeout(timer);
  }, [loaded]);
  const clear = async () => {
    const el = list.current;
    if (el) el.style.setProperty("--list-height", el.offsetHeight + "px");
    setFailed(false);
    setClearing(true);
    const ms = timing.panel * speed();
    const [ok] = await Promise.all([dismiss(), new Promise(resolve => setTimeout(resolve, ms))]);
    if (ok) { refresh(true); setLimit(12); }
    setFailed(!ok);
    setClearing(false);
  };
  const windowsList = () => { void invoke("open", { what: "notifications" }); close(); };
  if (!notes) return <Module className="module notes" aria-busy="true"><span className="module-title">Notifications</span><p className="note-empty">Loading…</p></Module>;
  if (notes.access !== "allowed") {
    const denied = notes.access === "denied";
    return (
      <Button type="button" className="module row" onClick={denied ? () => { void invoke("launch", { path: "ms-settings:privacy-notifications" }); close(); } : windowsList}>
        <span className="round"><Icon name="bell" size="lg" /></span>
        <span className="row-text"><b>Notifications</b><small>{denied ? "Allow access in Settings" : "Opens Windows' list"}</small></span>
        <Icon name="chevron-right" size="lg" />
      </Button>
    );
  }
  const now = Date.now();
  return (
    <Module className="module notes" aria-label="Notifications">
      <div className="module-bar">
        <span className="module-title">Notifications</span>
        {notes.items.length > 0 && <Button type="button" className="link" disabled={clearing} onClick={clear}>Clear all</Button>}
      </div>
      {failed && <p role="alert" className="note-empty">Couldn’t clear notifications. Try again.</p>}
      {notes.items.length === 0 ? <p className="note-empty">No new notifications</p> : (
        <ul ref={list} className="note-list" inert={clearing} onScroll={e => {
          const el = e.currentTarget;
          if (limit < notes.items.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 80) setLimit(limit + 12);
        }}>
          {notes.items.slice(0, limit).map((n) => (
            <li key={n.id} className="note">
              <Button type="button" className="note-main" onClick={windowsList} title="Open in Windows' list">
                {n.src ? <img src={n.src} alt="" width={PIC} height={PIC} draggable={false} /> : <span className="note-pic" />}
                <span className="note-text">
                  <span className="note-meta"><span>{n.name}</span><time dateTime={new Date(n.time).toISOString()}>{ago(n.time, now, locale)}</time></span>
                  {n.title && <b>{n.title}</b>}
                  {n.body && <small>{n.body}</small>}
                </span>
              </Button>
              <Button type="button" className="round-sm gel" aria-label={`Dismiss ${n.title || n.name}`} onClick={() => void dismiss(n.id).then(() => refresh())}><span className="ink"><Icon name="x" size="md" /></span></Button>
            </li>
          ))}
        </ul>
      )}
    </Module>
  );
}
