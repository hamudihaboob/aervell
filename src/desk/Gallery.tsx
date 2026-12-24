import { glide } from "../ui/gel";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Button, Icon, Segmented } from "../ui";
import { KINDS } from "./kinds";
import { DIMS, type Kind, type Size, type Style } from "./layout";
import type { Place } from "./data";

type Props = {
  twelve: boolean;
  city: Place | string;
  fahrenheit: boolean;
  symbols: string[];
  overflow: number;
  onAdd: (kind: Kind, size: Size, style: Style) => boolean;
};

function Choices({ label, options, value, change }: {
  label: string; options: string[]; value: string; change: (s: string) => void;
}) {
  const thumb = useRef<HTMLElement>(null), at = options.indexOf(value), was = useRef(at);
  useLayoutEffect(() => {
    if (thumb.current) glide(thumb.current, was.current, at);
    was.current = at;
  }, [at]);
  return <div className="gallery-looks gel-near" style={{ "--at": at, "--count": options.length } as CSSProperties}>
    <i ref={thumb} className="looks-thumb" aria-hidden />
    <Segmented aria-label={label} options={options} value={value} onValueChange={change} />
  </div>;
}

function Entry({ active, kind, name, twelve, city, fahrenheit, symbols, onAdd }: Props & { active: boolean; kind: Kind; name: string }) {
  // Keep the previous face only while it slides out. Inert alone doesn't
  // stop React effects, file scans, requests or clocks.
  const entry = useRef<HTMLElement>(null);
  const [leaving, setLeaving] = useState(false);
  useLayoutEffect(() => {
    if (active) { setLeaving(true); return; }
    if (!leaving) return;
    const motion = entry.current?.parentElement?.getAnimations() ?? [];
    if (!motion.length) { setLeaving(false); return; }
    let cancelled = false;
    void Promise.allSettled(motion.map(a => a.finished)).then(() => {
      if (!cancelled) setLeaving(false);
    });
    return () => { cancelled = true; };
  }, [active, leaving]);
  const face = KINDS.find(k => k.kind === kind)!;
  const [look, setLook] = useState("Glass");
  const [footprint, setFootprint] = useState("Small");
  const style = look.toLowerCase() as Style, size = footprint.toLowerCase() as Size;
  const [w, h] = DIMS[size], scale = Math.min(244 / w, 168 / h);
  const [full, setFull] = useState(false);
  if (!active && !leaving) return <section ref={entry} className="gallery-entry" inert aria-label={name} />;
  const add = () => setFull(!onAdd(kind, size, style));
  return <section ref={entry} className="gallery-entry" inert={!active} aria-label={name}>
    <div className="preview">
      {/* The picture is inert (widgets hold their own buttons); one button over it adds the widget. */}
      <Button className="preview-hit" aria-label={`Add ${name}, ${footprint}`} onClick={add} />
      <div inert className={`widget ${style}`} style={{ width: w, height: h, scale: String(scale) }}>
        {face.draw({ size, width: w, height: h, scale: 1, twelve, city, fahrenheit, symbols, onPick: () => {}, preview: true })}
      </div>
    </div>
    <div className="gallery-summary">
      <strong>{name}</strong>
      <Button className="add-widget gel" aria-label={`Add ${name}`} onClick={add}><span className="ink">Add</span><span className="ink-size" hidden aria-hidden>Add</span></Button>
    </div>
    <Choices label={name + " style"} options={["Glass", "Dark", "Light"]} value={look} change={setLook} />
    <div className="gallery-actions">
      <Choices label={name + " size"} options={["Small", "Medium", "Large"]} value={footprint}
        change={v => { setFootprint(v); setFull(false); }} />
    </div>
    {full && <small role="status">No room here. Try a smaller size.</small>}
  </section>;
}

export default function Gallery(props: Props) {
  const [query, search] = useState("");
  const [page, setPage] = useState(0);
  const touch = useRef<number | null>(null);
  const wheel = useRef({ last: -Infinity, distance: 0, moved: false });
  const matches = KINDS.filter(k => k.name.toLowerCase().includes(query.trim().toLowerCase()));
  const step = (direction: number) => {
    if (matches.length > 1) setPage(i => Math.max(0, Math.min(matches.length - 1, i + direction)));
  };
  return <>
    <label className="widget-search"><Icon name="search" size="sm" />
      <input type="search" aria-label="Search widgets" placeholder="Search widgets" value={query}
        onChange={e => { search(e.target.value); setPage(0); }} />
    </label>
    {props.overflow > 0 && <small role="status">{props.overflow} hidden. Free up desktop space to show more.</small>}
    <div className="gallery-list" role="region" aria-label="Available widgets" tabIndex={0}
      onWheel={e => {
        if (e.ctrlKey || !e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
        // A trackpad can send many momentum events after one swipe.
        const w = wheel.current;
        if (e.timeStamp - w.last > 140 || w.distance * e.deltaY < 0) {
          w.distance = 0;
          w.moved = false;
        }
        w.last = e.timeStamp;
        w.distance += e.deltaY;
        if (!w.moved && (e.deltaMode !== 0 || Math.abs(w.distance) >= 20)) {
          w.moved = true;
          step(Math.sign(w.distance));
        }
      }}
      onTouchStart={e => { touch.current = e.touches[0].clientY; }}
      onTouchEnd={e => {
        if (touch.current === null) return;
        const dy = touch.current - e.changedTouches[0].clientY;
        touch.current = null;
        if (Math.abs(dy) > 32) step(Math.sign(dy));
      }}
      onKeyDown={e => {
        if (e.defaultPrevented || matches.length < 2) return;
        const direction = e.key === "PageDown" || e.key === "ArrowDown" ? 1
          : e.key === "PageUp" || e.key === "ArrowUp" ? -1 : 0;
        if (!direction) return;
        e.preventDefault();
        step(direction);
      }}>
      <div className="gallery-track" style={{ translate: "0 " + (-100 * page) + "%" }}>
        {matches.map((k, i) => <Entry key={k.kind} {...props} kind={k.kind} name={k.name} active={i === page} />)}
        {!matches.length && <small role="status">No widgets found</small>}
      </div>
      {matches.length > 1 && <div className="gallery-dots gel-near gel-free">
        {matches.map((k, i) => <Button key={k.kind} aria-label={k.name} aria-current={page === i ? "page" : undefined}
          onClick={() => setPage(i)} />)}
      </div>}
    </div>
  </>;
}
