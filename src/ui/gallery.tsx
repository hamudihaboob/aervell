import "./tokens.css";
import "../type.css";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Icon, ICON, initUi } from "./index";
import { SYMBOLS } from "../symbols";
import { pages, Samples, type Page } from "./GallerySamples";

const params = new URLSearchParams(location.search);
const view = params.get("view");
const glass = view === "glass";
const initial = pages.find(name => name === params.get("page")) ?? pages[0];
initUi(glass ? "glass" : "solid", glass ? "panel" : "settings");

function Symbols() {
  const [query, search] = useState("");
  const [size, setSize] = useState<keyof typeof ICON>("xl");
  const [filled, setFilled] = useState(false);
  const names = Object.keys(SYMBOLS).filter(name => name.includes(query.trim().toLowerCase()));
  return <section className="catalog">
    <div className="line"><input className="input" type="search" aria-label="Filter symbols" placeholder="Search symbols" value={query} onChange={e => search(e.target.value)} />
      <output>{names.length} symbols</output>
      <Button variant={filled ? "filled" : "tinted"} aria-pressed={filled} onClick={() => setFilled(!filled)}>Active state</Button>
    </div>
    <div className="line">{(Object.keys(ICON) as (keyof typeof ICON)[]).sort((a,b) => ICON[a]-ICON[b]).map(k =>
      <Button key={k} variant={size === k ? "filled" : "tinted"} size="sm" aria-pressed={size === k} onClick={() => setSize(k)}>{ICON[k]} px</Button>)}</div>
    <div className={"symbolsGrid" + (filled ? " on" : "")}>{names.map(name =>
      <div key={name}><Icon name={name} size={size} /><small>{name}</small></div>)}</div>
    {!names.length && <Button variant="tinted" onClick={() => search("")}>Clear search</Button>}
  </section>;
}

function Tokens() {
  return <section className="catalog">
    <h2>Surface colors</h2>
    <div className="columns">{(["solid","glass"] as const).map(surface =>
      <section key={surface} data-surface={surface} className="samples">
        <h3>{surface}</h3>
        <div className="swatchesGrid">{["fg","fg-2","accent","hover","track","separator","module","danger","focus"].map(name =>
          <div key={name}><i style={{background:"var(--c-"+name+")"}} />{name}</div>)}</div>
      </section>)}</div>
    <h2>Typography</h2>
    <div className="specimen">{["large","title1","title2","title3","body","callout","sub","caption"].map(name =>
      <div className="typeLine" key={name}><small>{name}</small>
        <span style={{fontSize:"var(--text-"+name+")", lineHeight:"var(--lh-"+name+")", letterSpacing:"var(--track-"+name+")"}}>Aervell</span>
      </div>)}</div>
    <h2>Corner radius</h2>
    <div className="symbolsGrid">{["small","row","control","thumb","list","tile","menu","module","choice","surface-default","pill"].map(name =>
      <div key={name}><i style={{borderRadius:"var(--r-"+name+")"}} /><small>{name}</small></div>)}</div>
  </section>;
}

function Gallery() {
  const [page, change] = useState<Page>(initial);
  const [revision, reset] = useState(0);
  return <main className="gallery">
    <header><div><h1>Studio components</h1><small>Interactive previews · Changes stay here</small></div>
      <Button variant="tinted" size="sm" onClick={() => reset(x => x + 1)}>Reset previews</Button></header>
    <nav aria-label="Component groups">{pages.map(name => <Button key={name} aria-pressed={page === name}
      onClick={() => { change(name); history.replaceState(null, "", "?page=" + name); }}>{name}</Button>)}</nav>
    <div key={revision}>
      {page === "Icons" ? <Symbols /> : page === "Tokens" ? <Tokens /> :
        <div className="columns">{["solid","glass"].map(surface =>
          <iframe key={page+surface} title={surface + " " + page} src={"?view="+surface+"&page="+page} />)}</div>}
    </div>
  </main>;
}

async function start() {
  await import("../settings/settings.css");
  if (glass) await import("../panel/panel.css");
  await import("./control-motion.css");
  await import("./gallery.css");
  const root = document.getElementById("root")!;
  createRoot(root).render(view ? <Samples glass={glass} page={initial} /> : <Gallery />);
  const frame = window.frameElement;
  if (frame) new ResizeObserver(() => {
    (frame as HTMLElement).style.height = Math.ceil(root.getBoundingClientRect().height) + "px";
  }).observe(root);
}
void start();
