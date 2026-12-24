import { Button } from "../ui/Button";
import { timing } from "../ui/tokens";
import { Divider } from "../ui/Surfaces";
import { Menu, MenuRow } from "../ui/Menu";
import { pop } from "../ui/motion";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { menuRows, searchRows, type Command, type Front, type Left, type Row } from "../topbar/menus";
import { confirmPower, CONFIRM_MS } from "../menu/power";

const power = new Set(["sleep","restart","shutdown","lock","signout"]);
const confirm: Record<string,string> = {restart:"Restart",shutdown:"Shut Down",signout:"Sign Out"};
const emojis = Array.from("😀😅😂🥹😍😎🥳🤔😮😭🔥👍👏✨✅⭐💙🎉🚀💡©®™€£¥°±×÷→←↑↓✓∞");
const write = (id:string,value:unknown) => invoke("set_setting",{id,value,preview:false});
type Recent = {name:string;path:string};
type Context = {front:Front|null;cfg:Record<string,unknown>};
type Child = {owner:string;top:number;rows:Row[]};

// Keep a single snapshot while moving between headings. The backend checks
// the HWND, PID and native menu command again at activation time.
let session: Promise<Context> | undefined;
let recentItems: Promise<Recent[]> | undefined;
export function endMenuSession() {
  session = undefined;
  recentItems = undefined;
}
function contextForMenu() {
  return session ??= Promise.all([
    invoke<Front|null>("front_app").catch(()=>null),
    invoke<Record<string,unknown>>("get_settings").catch(()=>({})),
    invoke<boolean>("app_dark").catch(()=>undefined),
  ]).then(([front,settings,dark])=>({front,cfg:{...settings,dark}}));
}

export default function BarMenu({kind,close,onReady,sync}:{sync:()=>void;kind:Left;close:()=>void;onReady:()=>void}) {
  const [context,setContext] = useState<Context|null>(null);
  const [recent,setRecent] = useState<Recent[]>([]);
  const [query,setQuery] = useState("");
  const [armed,setArmed] = useState<{act:string;at:number}|null>(null);
  const [child,setChild] = useState<Child|null>(null);
  const [page,setPage] = useState("");
  const [error,setError] = useState("");
  const [clips,setClips] = useState<[string,string][]>([]);
  const list = useRef<HTMLDivElement>(null);
  const ready = useRef(false);
  const submenu = useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const el = submenu.current;
    if (el) return pop(el, { from: "submenu", opening: true, sync });
  },[child?.owner]);
  const front = context?.front ?? null;
  const cfg = context?.cfg ?? {};
  const all = menuRows(front,recent,cfg);
  const searching = kind==="help" && !!query.trim();
  const rows = searching ? searchRows(all,query,front?.name) : all[kind];

  useEffect(()=>{
    let live=true;
    void contextForMenu().then(data=>{if(live)setContext(data)});
    if(["system","file","help"].includes(kind)){
      recentItems ??= invoke<Recent[]>("recent_files",{limit:10}).catch(()=>[]);
      void recentItems.then(items=>{if(live)setRecent(items??[])});
    }
    return ()=>{live=false};
  },[]);
  useLayoutEffect(()=>{
    if(context && !ready.current){ready.current=true;onReady()}
  },[context]);
  useEffect(()=>{
    if(!armed)return;
    const timer=setTimeout(()=>setArmed(null),CONFIRM_MS);
    return ()=>clearTimeout(timer);
  },[armed]);
  useEffect(()=>{
    if(page==="clipboard"){
      let live=true;
      void invoke<[string,string][]>("clipboard_menu").then(items=>{if(live)setClips(items)},()=>{if(live)setError("Clipboard history is unavailable.")});
      return ()=>{live=false};
    }
  },[page]);

  async function run(act:string){
    setError("");
    if(power.has(act)){
      const now=Date.now();
      if(!confirmPower(act,now,armed?.act===act?armed.at:null)){setArmed({act,at:now});return}
      close();await invoke("power",{what:act});return;
    }
    if(["guide","info","clipboard","emoji"].includes(act)){setChild(null);setPage(act);return}
    if(act==="lockscreen"){close();await invoke("lock_open");return;}
    if(act==="settings") {
      close();await invoke("open_settings",{route:null});return;
    }
    if(act==="dock"){
      const prev=cfg["general.visibility"];
      if(prev!=="Peek")await write("general.beforeMenuPeek",prev??"Always");
      await write("general.visibility",prev==="Peek"?cfg["general.beforeMenuPeek"]??"Always":"Peek");
    }else if(act==="bar")await write("general.barVisibility",cfg["general.barVisibility"] === "At top edge" ? "Automatic" : "At top edge");
    else if(act==="dark")await invoke("app_dark",{change:!cfg.dark});
    else if(act==="explorer"||act==="taskmgr")await invoke("open",{what:act});
    else if(act.startsWith("uri:")||act.startsWith("recent:"))await invoke("launch",{path:act.slice(act.indexOf(":")+1)});
    else if(act.startsWith("clip:"))await invoke("clipboard_menu",{pick:act.slice(5)});
    else if(act.startsWith("emoji:"))await navigator.clipboard.writeText(act.slice(6));
    else await invoke("window_do",{hwnd:front?.hwnd??0,what:act});
    close();
  }
  const act = (id:string)=>void run(id).catch(e=>setError(String(e)));
  // A diagonal move into a side list can briefly cross a neighboring row.
  const grace = useRef<number | undefined>(undefined);
  const lastX = useRef(0);
  const cancelGrace = () => window.clearTimeout(grace.current);
  useEffect(() => cancelGrace, []);
  const expand = (r:Command,el:HTMLElement)=>{
    cancelGrace();
    if(!r.items){setChild(null);return}
    const height=r.items.length*24+10;
    setChild({owner:r.act,top:Math.max(0,Math.min(el.offsetTop-(list.current?.scrollTop??0)-5,screen.availHeight-height-100)),rows:r.items});
  };
  function render(nested=false){
    return (r:Row,i:number)=>{
      if(r==="-")return <Divider key={i} />;
      const selected=child?.owner===r.act;
      const arm=armed?.act===r.act;
      return <MenuRow key={r.act+i} disabled={r.disabled} aria-haspopup={r.items?"menu":undefined}
        data-child-count={r.items ? (r.act==="recent" ? 10 : r.items.length) : undefined}
        aria-expanded={r.items?selected:undefined} className={"mrow"+(arm?" armed":"")+(selected?" selected":"")}
        onMouseEnter={e=>{
          cancelGrace();
          if(nested || selected)return;
          const el=e.currentTarget;
          // Only protect diagonal travel toward an open submenu near the right edge.
          const toward = child && e.clientX > lastX.current + 1 && e.clientX > el.getBoundingClientRect().right - 55;
          if (!toward && child) setChild(null);
          if (toward || r.items) grace.current=window.setTimeout(()=>expand(r,el),toward ? timing.grace : timing.intent);
          else expand(r,el);
        }}
        onMouseLeave={()=>{ if (!nested && r.items && !selected) cancelGrace(); }}
        onClick={e=>{cancelGrace();r.items?expand(r,e.currentTarget):act(r.act)}}>
        <span>{r.checked?"✓  ":""}{arm?"Click again to "+confirm[r.act]:r.label}</span>
        {(r.hint||r.items)&&<kbd>{r.items?"›":r.hint}</kbd>}
      </MenuRow>
    };
  }
  const back=()=>{cancelGrace();setPage("");setError("");setClips([]);setChild(null)};
  function keys(e:KeyboardEvent){
    if(e.defaultPrevented)return;
    if(e.key==="Escape"&&(child||page||query)){e.preventDefault();back();setQuery("");return}
    if(e.key==="ArrowLeft"&&child){e.preventDefault();list.current?.querySelector<HTMLButtonElement>(".selected")?.focus();setChild(null);return}
    const parent=(e.target as Element).closest(".mlist")??list.current;
    const buttons=Array.from(parent?.querySelectorAll<HTMLButtonElement>(".mrow:enabled")??[]);
    if(e.key==="Enter"&&e.target instanceof HTMLInputElement){buttons[0]?.click();return}
    if(e.key==="ArrowRight"&&(e.target as Element).hasAttribute("aria-haspopup")){
      (e.target as HTMLButtonElement).click();
      requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>(".submenu .mrow:enabled")?.focus());
    }
  }
  useLayoutEffect(()=>{
    if(!context)return;
    const el=list.current;
    if(el?.closest(".shown")) (el.querySelector("input")??el).focus({preventScroll:true});
  },[context,page]);
  if(!context)return null;
  const childRows=child?.owner==="recent"?all.system.find((r):r is Command=>r!=="-"&&r.act==="recent")?.items:child?.rows;
  return <div className="menu-stack" style={{"--menu-height":Math.max(160,screen.availHeight-90)+"px"} as React.CSSProperties} onKeyDown={keys}>
    <Menu className="mlist island" role="menu" onPointerMove={e=>{lastX.current=e.clientX;}} ref={list} tabIndex={-1}>
      {page?<><MenuRow className="mrow" onClick={back}>‹ Back</MenuRow>
        {page==="guide"&&<p>Click a heading to open its menu. Change switching in Settings → Menu bar. Search Help to find a command. Reveal hidden bars at their screen edge. Escape dismisses a menu.</p>}
        {page==="info"&&<p><b>{front?.name}</b><br/>{front?.path}<br/>{front?.windows.length} open windows</p>}
        {page==="emoji"&&<><p>Choose a symbol to copy</p><div className="symbols">{emojis.map(s=><Button key={s} onClick={()=>act("emoji:"+s)}>{s}</Button>)}</div></>}
        {page==="clipboard"&&<>{clips.length?clips.map(([id,label],i)=>render()({label,act:"clip:"+id},i)):<p>No text items available</p>}
          <MenuRow className="mrow" onClick={()=>act("uri:ms-settings:clipboard")}>Clipboard Settings…</MenuRow></>}
      </>:<>
        {kind==="help"&&<input aria-label="Search commands" placeholder="Search commands" value={query} onChange={e=>{setQuery(e.target.value);setArmed(null);setChild(null)}}/>}
        {rows.length?rows.map(render()):<p>No commands found</p>}
      </>}
      {error&&<p role="alert">{error}</p>}
    </Menu>
    {child&&childRows&&<Menu key={child.owner} ref={submenu} className="mlist island submenu" onMouseEnter={cancelGrace} style={{marginTop:child.top,maxHeight:Math.max(100,screen.availHeight-90-child.top)}} items={childRows} renderItem={render(true)} />}
  </div>;
}
