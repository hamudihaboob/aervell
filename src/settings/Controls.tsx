import { Menu } from "../ui/Menu";
import { useEffect, useId, useRef, useState } from "react";
import * as RadioGroup from "@radix-ui/react-radio-group";
import { Button, Toggle as SwitchControl, Slider as Range, Segmented, Row, PictureChoice } from "../ui/Controls";
import { GITHUB_URL, type Control as Ctl, type Feature } from "./features";
import { checkRelease, diagnostics } from "./support";
import { onSetting, run, valueOf } from "./actions";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { num } from "../settings-bar";
import { useLook } from "../look";
import { Icon } from "../ui/Icon";
import { asPlace, placeLabel, type Place } from "../desk/data";
import { cities, findCities } from "../desk/places";

/** Key caps before a label: Win + S. */
function Keys({ keys }: { keys?: string[] }) {
  if (!keys) return null;
  return <span className="keys">{keys.map((k, i) => <span key={k}>{i > 0 && " + "}<kbd className="kbd">{k}</kbd></span>)} </span>;
}

function LookRow({ f }: { f: Feature }) {
  const look = useLook();
  const id = useId();
  if (f.control.kind !== "choice") return null;
  const disabled = !look;
  return (
    <Row>
      <div className="row-text"><span id={id} className="row-label">{f.label}</span>
        {f.hint && <span className="row-hint">{f.hint}</span>}
      </div>
      <PictureChoice options={f.control.options} aria-labelledby={id} disabled={disabled}
        value={look?.appearance ?? ""} onValueChange={v => run(f.id, v)} />
    </Row>
  );
}

function SupportRow({ f }: { f: Feature }) {
  const id = useId();
  const [message, setMessage] = useState(f.hint);
  const [busy, setBusy] = useState(false);
  const [release, setRelease] = useState(false);
  if (f.control.kind !== "action") return null;
  const report = f.id === "general.report";
  async function act() {
    setBusy(true);
    try {
      if (report) {
        const { availableMonitors } = await import("@tauri-apps/api/window");
        try {
          await navigator.clipboard.writeText(diagnostics(await availableMonitors()));
          setMessage("Details copied. Paste them into your issue and review before posting.");
        } catch {
          setMessage("Couldn’t copy details. You can still describe the problem on GitHub.");
        }
        await invoke("launch", { path: GITHUB_URL + "/issues/new" });
      } else if (release) {
        await invoke("launch", { path: GITHUB_URL + "/releases/latest" });
      } else {
        setMessage("Checking GitHub…");
        const update = await checkRelease();
        setRelease(!!update);
        setMessage(update ? `Aervell ${update} is available on GitHub.` : "You’re up to date.");
      }
    } catch {
      setMessage(report || release ? "Couldn’t open GitHub. Try again." : "Couldn’t check GitHub. Try again later.");
    } finally {
      setBusy(false);
    }
  }
  return <Row>
    <div className="row-text"><span className="row-label">{f.label}</span>
      <span className="row-hint" id={id} role="status">{message}</span>
    </div>
    <div className="row-controls"><Button variant="tinted" disabled={busy} aria-describedby={id} onClick={act}>
      {release ? "View release" : f.control.button}
    </Button></div>
  </Row>;
}

/** One setting: label and hint on the left, its control on the right. */
export function FeatureRow({ f }: { f: Feature }) {
  const id = useId();
  const c = f.control;
  if (f.id === "general.look") return <LookRow f={f} />;
  if (f.id === "general.updates" || f.id === "general.report") return <SupportRow f={f} />;
  if (c.kind === "place") return <PlaceRow f={f} />;
  if (c.kind === "swatches") return <Swatches id={f.id} label={f.label} c={c} />;
  if (c.kind === "slider" && !f.unavailable) return f.id === "desk.fps"
    ? <FrameLimit f={f} c={c} /> : <SliderRow f={f} c={c} />;
  const isAction = c.kind === "action";
  const hint = f.unavailable ?? f.hint;
  return (
    <Row className={`row${f.unavailable ? " unavailable" : ""}`}>
      {f.label && (
        <div className="row-text">
          {isAction ? <span className="row-label" id={`${id}-l`}>{f.label}</span> : <label className="row-label" htmlFor={id} id={`${id}-l`}><Keys keys={f.keys} />{f.label}</label>}
          {hint && <span className="row-hint" id={`${id}-h`}>{hint}</span>}
        </div>
      )}
      <div className="row-controls">
        <Control f={f} id={id} labelled={f.label ? `${id}-l` : undefined} described={hint ? `${id}-h` : undefined} />
      </div>
    </Row>
  );
}

function Control({ f, id, labelled, described }: { f: Feature; id: string; labelled?: string; described?: string }) {
  const c = f.control;
  if (f.unavailable) return <Unavailable c={c} id={id} labelled={labelled} described={described} />;
  switch (c.kind) {
    case "toggle": return <Toggle id={id} fid={f.id} on={!!c.on} />;
    case "choice": return c.options.length > 3
      ? <Select id={id} fid={f.id} options={c.options} value={c.value} />
      : <ToggleGroup fid={f.id} options={c.options} value={c.value} labelled={labelled} />;
    case "field": return <input className="input" id={id} name={f.id} type={c.type ?? "text"} placeholder={c.placeholder} autoComplete="off" defaultValue={valueOf(f.id, "")}
      inputMode={c.type === "number" ? "decimal" : undefined} onChange={(e) => run(f.id, e.currentTarget.value)} />;
    case "action": return <Action id={id} fid={f.id} button={c.button} tone={c.tone} describedBy={f.label ? [labelled, described].filter(Boolean).join(" ") : undefined} />;
    default: return null;
  }
}

export function Action({ id, fid, button, tone, size, icon, describedBy }: {
  id?: string; fid: string; button: string; tone?: "primary" | "danger"; size?: "sm"; icon?: string; describedBy?: string;
}) {
  const variant = tone === "primary" ? "filled" : tone === "danger" ? "destructive" : "tinted";
  return (
    <Button id={id} aria-describedby={describedBy} variant={variant} size={size} onClick={() => run(fid)}>
      {icon && <Icon name={icon} />}{button}
    </Button>
  );
}

export function Toggle({ id, fid, on, label }: { id?: string; fid: string; on: boolean; label?: string }) {
  return (
    <SwitchControl id={id} className="switch" defaultChecked={valueOf(fid, on)} aria-label={label} onCheckedChange={(v) => run(fid, v)} />
  );
}

/** Joined outline buttons, one pressed: the reference's "Last 3 months | Last 30 days" control. */
function ToggleGroup({ fid, options, value, labelled }: { fid: string; options: string[]; value?: string; labelled?: string }) {
  return (
    <Segmented options={options} defaultValue={valueOf(fid, value ?? options[0])} aria-labelledby={labelled}
      onValueChange={(v) => run(fid, v)} />
  );
}

function Select({ id, fid, options, value }: { id: string; fid: string; options: string[]; value?: string }) {
  const [picked, setPicked] = useState(() => {
    const saved = valueOf(fid, value);
    return saved && options.includes(saved) ? saved : options[0];
  });
  const popup = useRef<HTMLDivElement>(null);
  const menuId = id + "-options";
  useEffect(() => {
    const menu = popup.current!;
    const trigger = document.getElementById(id)!;
    const page = trigger.closest(".prefs-page");
    function place() {
      if (!menu.matches(":popover-open")) return;
      const rect = trigger.getBoundingClientRect();
      const below = innerHeight - rect.bottom - 10;
      menu.style.maxHeight = Math.max(rect.top - 10, below) + "px";
      menu.style.left = Math.max(6, rect.right - menu.offsetWidth) + "px";
      menu.style.top = (menu.offsetHeight <= below ? rect.bottom + 5 : rect.top - menu.offsetHeight - 5) + "px";
    }
    function opened() {
      if (!menu.matches(":popover-open")) return;
      place();
      menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    }
    menu.addEventListener("toggle", opened);
    window.addEventListener("resize", place);
    page?.addEventListener("scroll", place);
    return () => {
      menu.removeEventListener("toggle", opened);
      window.removeEventListener("resize", place);
      page?.removeEventListener("scroll", place);
    };
  }, [id]);
  return <>
    <Button id={id} className="prefs-picker" popoverTarget={menuId} aria-haspopup="menu" aria-controls={menuId}
      aria-labelledby={id + "-l " + id}
      onKeyDown={e => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.currentTarget.click();
        }
      }}>
      {picked}<Icon name="chevrons-up-down" size="sm" />
    </Button>
    <div id={menuId} popover="auto" className="prefs-options" ref={popup}
      onBlur={e => {
        if (e.relatedTarget && e.relatedTarget.id !== id && !e.currentTarget.contains(e.relatedTarget)) {
          e.currentTarget.hidePopover();
        }
      }}>
      <Menu className="mlist" aria-labelledby={id + "-l"}>
        {options.map(o => <Button key={o} role="menuitemradio" className="mrow" aria-checked={picked === o}
          tabIndex={picked === o ? 0 : -1} onClick={() => {
            popup.current?.hidePopover();
            document.getElementById(id)?.focus({ preventScroll: true });
            if (picked !== o) { setPicked(o); run(fid, o); }
          }}>
          <Icon name="check" size="lg" />{o}
        </Button>)}
      </Menu>
    </div>
  </>;
}

/** The Weather location: type a name, pick one of the matches, shown with region and country so places
 *  that share a name stay apart. The list ships with the app. */
function PlaceRow({ f }: { f: Feature }) {
  const id = useId();
  const [place, setPlace] = useState(() => asPlace(valueOf<unknown>(f.id, null)));
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Place[] | "error" | null>(null);
  useEffect(() => {
    const name = query.trim();
    if (name.length < 2) { setHits(null); return; }
    let alive = true;
    const wait = setTimeout(() => {
      cities().then(all => { if (alive) setHits(findCities(all, name)); }, () => { if (alive) setHits("error"); });
    }, 300);
    return () => { alive = false; clearTimeout(wait); };
  }, [query]);
  const choose = (p: Place) => { setPlace(p); setQuery(""); setHits(null); run(f.id, p); };
  return <>
    <Row>
      <div className="row-text">
        <label className="row-label" htmlFor={id}>{f.label}</label>
        <span className="row-hint">{place ? placeLabel(place) : f.hint}</span>
      </div>
      <div className="row-controls">
        <input className="input" id={id} type="search" name={f.id} placeholder="Search for a city" autoComplete="off" spellCheck={false}
          aria-controls={id + "-hits"} value={query} onChange={e => setQuery(e.currentTarget.value)}
          onKeyDown={e => { if (e.key === "Escape") setQuery(""); }} />
      </div>
    </Row>
    {hits && <div id={id + "-hits"} className="place-hits" role="list" aria-label="Matching places">
      {hits === "error" ? <p className="row-hint">The city list could not be read.</p>
        : !hits.length ? <p className="row-hint">No places found</p>
        : hits.map(h => <Button key={`${h.lat},${h.lon}`} role="listitem" className="place-hit" onClick={() => choose(h)}>
          <span className="row-label">{h.name}</span><span className="row-hint">{[h.admin1, h.country].filter(Boolean).join(", ")}</span>
        </Button>)}
    </div>}
  </>;
}

type SliderSetting = { f: Feature; c: Extract<Ctl, { kind: "slider" }> };

function FrameLimit({ f, c }: SliderSetting) {
  const [still, setStill] = useState(() => valueOf<string>("desk.wallpaper", "Live") === "Still");
  const [auto, setAuto] = useState(() => valueOf<string>("desk.fpsMode", "Manual") === "Auto");
  const [fps, setFps] = useState(0);
  useEffect(() => onSetting("desk.wallpaper", v => setStill(v === "Still")), []);
  useEffect(() => onSetting("desk.fpsMode", v => setAuto(v === "Auto")), []);
  useEffect(() => {
    if (!auto || still || !("__TAURI_INTERNALS__" in window)) return;
    let active = true;
    let received = false;
    const off = getCurrentWebviewWindow().listen<number>("desk:engine-fps", ({ payload }) => {
      received = true;
      if (active) setFps(payload);
    });
    void off.then(() => invoke<number>("desk_engine_fps")).then(rate => {
      if (active && !received) setFps(rate);
    }).catch(() => {});
    return () => { active = false; void off.then(stop => stop()); };
  }, [auto, still]);
  return <SliderRow f={f} c={c} still={still} autoFps={auto ? fps : undefined} />;
}

/** Keep the manual value mounted while showing the effective rate. */
function SliderRow({ f, c, still, autoFps }: SliderSetting & { still?: boolean; autoFps?: number }) {
  const id = useId();
  // A stored value of the wrong type (a hand-edited file) falls back instead of crashing the slider.
  const [v, set] = useState(() => num({ [f.id]: valueOf<unknown>(f.id, c.value) }, f.id, c.min, c.max, c.value));
  const disabled = still || autoFps !== undefined;
  const shown = still ? c.min : autoFps || v;
  const text = still ? "Still" : autoFps !== undefined ? `${shown} FPS · ${autoFps ? "Auto" : "Manual fallback"}` : undefined;
  return (
    <Row className={disabled ? "row unavailable" : "row"}>
      <div className="row-text">
        <label className="row-label" htmlFor={id} id={`${id}-l`}>{f.label}</label>
        <output htmlFor={id} className="row-hint slider-value">{text ?? `${Math.round(v * (c.scale ?? 1))}${c.unit ? ` ${c.unit}` : ""}`}</output>
      </div>
      <div className="row-controls">
        <Range id={id} labelled={`${id}-l`} min={c.min} max={Math.max(c.max, shown)} step={c.step ?? 1} value={shown}
          disabled={disabled} valueText={text}
          onChange={n => { set(n); run(f.id, n, { preview: true }); }} onCommit={n => run(f.id, n)} />
      </div>
    </Row>
  );
}

function Swatches({ id, label, c }: { id: string; label: string; c: Extract<Ctl, { kind: "swatches" }> }) {
  return (
    <RadioGroup.Root className="swatches" loop defaultValue={valueOf(id, c.value ?? c.options[0].name)} aria-label={label} onValueChange={(v) => run(id, v)}>
      {c.options.map((o) => (
        <RadioGroup.Item key={o.name} value={o.name} className="swatch">
          <span className="swatch-chip" style={{ ["--swatch" as string]: o.color }} />
          <span className="swatch-name">{o.name}</span>
          <RadioGroup.Indicator className="swatch-check"><Icon name="check" size="md" /></RadioGroup.Indicator>
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}

/** A control for something not built: the same shape, disabled, so the page still reads as one list. */
function Unavailable({ c, id, labelled, described }: { c: Ctl; id: string; labelled?: string; described?: string }) {
  if (c.kind === "toggle") return <SwitchControl id={id} className="switch" disabled aria-labelledby={labelled} aria-describedby={described} />;
  if (c.kind === "action") return <Button id={id} className="btn btn-outline" disabled aria-describedby={described}>{c.button}</Button>;
  if (c.kind === "field") return <input className="input" id={id} disabled placeholder={c.placeholder} aria-describedby={described} />;
  return null;
}
