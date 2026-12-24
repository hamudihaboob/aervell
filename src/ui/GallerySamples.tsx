import { useLayoutEffect, useRef, useState } from "react";
import { Button, Divider, Icon, IconButton, Label, Menu, MenuRow, Module, Row, Segmented, Slider, Surface, Tile, Toggle, motion } from "./index";

export const pages = ["Controls", "Menus", "Motion", "Icons", "Tokens"] as const;
export type Page = typeof pages[number];
const variants = ["plain", "tinted", "filled", "destructive"] as const;

function Controls({ glass }: { glass: boolean }) {
  const [enabled, setEnabled] = useState(true);
  const [amount, setAmount] = useState(55);
  const [level, setLevel] = useState(72);
  const [choice, setChoice] = useState("Auto");
  const [active, setActive] = useState("Wi-Fi");
  const [status, setStatus] = useState("Ready");
  return <>
    <h3>Buttons</h3>
    <Module className="specimen">
      {(["md", "sm"] as const).map(size => <div key={size} className="line">
        {variants.map(variant => <Button key={variant} variant={variant} size={size}
          onClick={() => setStatus(variant + " · " + size)}>{variant === "destructive" ? "Delete" : variant}</Button>)}
      </div>)}
      <div className="line">
        <IconButton variant="tinted" className="btn-icon" aria-label="Add" onClick={() => setStatus("Added")}><Icon name="plus" /></IconButton>
        <Button variant="filled" onClick={() => setStatus("Saved")}><Icon name="check" />Save</Button>
        <Button variant="tinted" disabled>Disabled</Button>
        <output>{status}</output>
      </div>
    </Module>
    <h3>Settings rows</h3>
    <Module className="specimen">
      <Row><div>Show labels<small>Display names under icons</small></div><Toggle aria-label="Show labels" checked={enabled} onCheckedChange={setEnabled} /></Row>
      <Row>Unavailable<Toggle aria-label="Unavailable" disabled /></Row>
      <Row>Theme<Segmented aria-label="Theme" options={["Light","Dark","Auto"]} value={choice} onValueChange={setChoice} /></Row>
      <Row>Size<output>{amount}%</output></Row>
      <div className={glass ? "" : "slider"}><Slider label="Size" icon={glass ? "sun" : undefined} value={amount} onChange={setAmount} /></div>
      <Row>Volume<output>{level}%</output></Row>
      {glass ? <Slider icon={level ? "volume" : "volume-off"} label="Volume" value={level} onChange={setLevel} onIcon={() => setLevel(level ? 0 : 72)} />
        : <div className="line"><IconButton aria-label="Mute" onClick={() => setLevel(level ? 0 : 72)}><Icon name={level ? "volume" : "volume-off"} /></IconButton>
          <Slider label="Volume" value={level} onChange={setLevel} /></div>}
    </Module>
    <h3>Control Center</h3>
    <div className="controls"><div className="quick"><div className="qs-top">
      {["Wi-Fi","Focus","Bluetooth"].map((label, i) => <Tile key={label} label={label}
        icon={["wifi","moon","bluetooth"][i]} wide={i === 0} on={active === label}
        onClick={() => setActive(active === label ? "" : label)} />)}
    </div></div></div>
    <div className="line"><Tile inline label="Battery" icon="battery" onClick={() => setActive("Battery")}>83%</Tile>
      {enabled && <Label>{active || "All off"}</Label>}</div>
  </>;
}

function Menus() {
  const [page, setPage] = useState(false);
  const [pinned, setPinned] = useState(true);
  const [status, setStatus] = useState("Ready");
  const [armed, setArmed] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const branch = useRef<HTMLButtonElement>(null);
  function navigate(next: boolean) {
    setPage(next);
    requestAnimationFrame(() => (next ? list.current?.querySelector("button") : branch.current)?.focus());
  }
  return <>
    <h3>Application menu</h3>
    <Menu className="specimen mlist" ref={list} aria-label="App actions" tabIndex={0} onKeyDown={e => {
      if (page && ["Escape","ArrowLeft"].includes(e.key)) { e.preventDefault(); navigate(false); }
    }}>
      {page ? <>
        <MenuRow onClick={() => navigate(false)}><Icon name="chevron-left" />Back</MenuRow>
        <Divider />
        {["Downloads","Documents","Pictures"].map(name => <MenuRow key={name} onClick={() => { setStatus(name); navigate(false); }}>
          <Icon name="folder" />{name}</MenuRow>)}
      </> : <>
        <MenuRow onClick={() => setStatus("Opened")}><Icon name="app-window" />Open<kbd>Ctrl O</kbd></MenuRow>
        <MenuRow ref={branch} aria-haspopup="menu" onClick={() => navigate(true)} onKeyDown={e => {
          if (e.key === "ArrowRight") { e.preventDefault(); navigate(true); }
        }}><Icon name="folder" />Recent folders<Icon name="chevron-right" /></MenuRow>
        <MenuRow disabled><Icon name="lock" />Locked action</MenuRow>
        <Divider />
        <MenuRow role="menuitemcheckbox" aria-checked={pinned} onClick={() => setPinned(!pinned)}>
          <span>{pinned && <Icon name="check" />}</span>Keep in Dock</MenuRow>
        <MenuRow className="mrow danger" onClick={() => {
          setArmed(!armed); setStatus(armed ? "Closed sample" : "Confirm close");
        }}><Icon name="x" />{armed ? "Click again to close" : "Close window"}</MenuRow>
      </>}
    </Menu>
    <output aria-live="polite">{status}</output>
    <h3>Menu bar</h3>
    <div className="line strip">{["house","mb-wifi","mb-volume","mb-switches","calendar"].map(name =>
      <IconButton key={name} aria-label={name} onClick={() => setStatus(name)}><Icon name={name} size="bar" /></IconButton>)}</div>
    <h3>Dock labels</h3>
    <div className="line strip">{["folder","calendar","music","settings"].map(name =>
      <IconButton key={name} aria-label={name} className="dockSample" onClick={() => setStatus(name)}>
        <Icon name={name} size="art" /><span>{name}</span></IconButton>)}</div>
    <small>Hover or focus an icon. Use arrow keys and type ahead in the menu.</small>
  </>;
}

export const effects = ["Balanced", "Jelly", "Smooth", "Controls", "Menu", "Submenu"] as const;
function Motion() {
  const [effect, setEffect] = useState<string>("Balanced");
  const [iteration, replay] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const root = document.documentElement;
    const previous = root.dataset.pop;
    root.dataset.pop = effects.slice(0,3).some(x => x === effect) ? effect : "Balanced";
    const sync = () => {};
    const stop = motion.pop(el, effect === "Controls" ? {from:"controls", opening:true, sync}
      : effect === "Menu" ? {from:"menu", opening:true, sync, switching:false, canvas:null}
      : effect === "Submenu" ? {from:"submenu", opening:true, sync}
      : {from:"dock", opening:true, sideways:false});
    return () => {
      stop?.();
      if (previous === undefined) delete root.dataset.pop;
      else root.dataset.pop = previous;
    };
  }, [iteration,effect]);
  return <>
    <h3>Popup motion</h3>
    <div className="line">{effects.map(name => <Button key={name} size="sm" variant={effect === name ? "filled" : "tinted"}
      aria-pressed={effect === name} onClick={() => { setEffect(name); replay(i => i + 1); }}>{name}</Button>)}</div>
    <div className="preview"><div className="root" key={iteration}><div ref={ref} className="specimen popSample">
      <div className="qs-top"><div className="island"><Icon name="moon" />Focus</div>
      <div className="island"><Icon name="bluetooth" />Bluetooth</div></div>
      <div className="island"><Icon name="volume" />Sound</div>
    </div></div></div>
    <Button variant="tinted" onClick={() => replay(i => i + 1)}><Icon name="play" />Replay {effect}</Button>
    <small>Follows your system’s reduced motion preference.</small>
  </>;
}

export function Samples({ glass, page }: { glass: boolean; page: Page }) {
  return <Surface material={glass ? "glass" : "solid"} className="samples">
    <h2>{glass ? "Glass" : "Solid"}</h2>
    {page === "Controls" ? <Controls glass={glass} /> : page === "Menus" ? <Menus /> : <Motion />}
  </Surface>;
}
