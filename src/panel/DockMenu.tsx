import FolderPanel from "./FolderPanel";
import { Button } from "../ui/Button";
import { Divider } from "../ui/Surfaces";
import { Menu, MenuRow } from "../ui/Menu";
import { useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Icon } from "../ui/Icon";
import { iconUrl } from "../icon";
import { jumpSections, type Pins, type Target, type JumpEntry } from "../dock-actions";

type ShellEntry = Omit<JumpEntry,"src"> & {icon:number[] | null};

async function loadEntries(target:{path:string;hwnd:number},size:number): Promise<JumpEntry[]> {
  const rows = await invoke<ShellEntry[]>("dock_entries",{...target,size});
  return Promise.all(rows.map(async ({icon,...row})=>{
    const src = icon ? await iconUrl(new Uint8Array(icon).buffer,size).catch(()=>undefined) : undefined;
    return {...row,src};
  }));
}

const menuIcon = (src:string) => <img src={src} width={16} height={16} alt="" draggable={false} />;

type Props = {target:Target; close:()=>void; onReady:()=>void};
export default function DockMenu(props: Props) {
  return props.target.id === "folder" ? <FolderPanel {...props} path={props.target.path} /> : <Actions {...props} />;
}

function Actions({target:t, close, onReady}: Props) {
  const [links,setLinks] = useState<[number,string,string][]>([]);
  const [entries,setEntries] = useState<JumpEntry[]>([]);
  const [appName,setAppName] = useState(t.name);
  const [windows,setWindows] = useState<[number,string][]>([]);
  const [active,setActive] = useState<number | null>(null);
  const [more,setMore] = useState<string>();
  const [page,setPage] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const previous = useRef("");
  useLayoutEffect(()=>{
    const el = list.current;
    if (!el || page===previous.current) return;
    const back = previous.current;
    previous.current = page;
    const focus = page ? el : el.querySelector<HTMLButtonElement>('[data-branch="'+back+'"] button');
    focus?.focus({preventScroll:true});
  },[page]);
  const {destinations,tasks} = jumpSections(entries);
  const [logo,setLogo] = useState<string>();
  const navigate = (id:string) => {
    setMore(undefined);
    setPage(id);
  };
  const target = {path:t.path,hwnd:t.hwnd};
  const item = (key:string,action:string) => invoke("dock_entry",{...target,key,action});
  const windowAction = (action:string,handle=t.hwnd) =>
    invoke("dock_window",{hwnd:t.hwnd,target:handle,action,shown:windows.map(([h])=>h)});
  const start = t.id === "special" && !t.path;
  useLayoutEffect(() => {
    let live = true;
    if (!start) {
      if (t.id !== "special" && t.id !== "studio") {
        const size = Math.ceil(16*devicePixelRatio);
        invoke<ArrayBuffer>("icon",{path:t.path})
          .then(buf=>iconUrl(buf,size))
          .then(src=>{if(live) setLogo(src)}).catch(()=>{});
        const timer = window.setTimeout(() => { if (live) onReady(); }, 140);
        Promise.all([
          loadEntries(target,size).catch(()=>[]),
          t.hwnd ? invoke<[string,[number,string][],number|null]>("dock_windows",{hwnd:t.hwnd}).then(([name,group,current])=>{
            if (!live) return;
            setAppName(name || t.name);
            setWindows(group);
            setActive(current);
          }).catch(()=>{}) : null,
        ]).then(([items])=>{
          clearTimeout(timer);
          if (!live) return;
          setEntries(items);
          onReady();
        });
      } else onReady();
      return () => { live=false; };
    }
    invoke<typeof links>("winx_links").catch(()=>[] as typeof links).then(rows=>{
      if (live) { setLinks(rows); onReady(); }
    });
    return () => { live=false; };
  }, []);
  const appIcon = logo ? menuIcon(logo) : <Icon name="app-window" />;
  const pinIcon = (unpin:boolean) => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 3l7 7-3 1-4 5-1 4-9-9 4-1 5-4zM9 15l-6 6" />
    {unpin && <path d="M3 3l18 18"/>}
  </svg>;
  const row = (label:string, action:()=>Promise<unknown>, icon?:React.ReactNode) =>
    <MenuRow className="mrow" onClick={()=>{
      close();
      void action().catch(err=>window.alert(String(err)));
    }}>{icon}<span title={label}>{label}</span></MenuRow>;
  const pin = async () => {
    const cfg = await invoke<{"dock.pins"?:Pins}>("get_settings");
    const value = {...cfg["dock.pins"], [t.id]:t.pinned ? false : {name:appName,path:t.path}};
    await invoke("set_setting",{id:"dock.pins",value});
  };
  const launch = (path:string) => invoke("launch",{path});
  const pinRow = row(t.pinned?"Unpin from taskbar":"Pin to taskbar",pin,pinIcon(t.pinned));
  const sep = <Divider />;
  return <Menu key={page} ref={list} className={start || t.id==="special" || t.id==="studio" ? "mlist" : "mlist jump-list"} data-page={page || undefined} style={{maxHeight:Math.min(page?460:Infinity,Math.max(130,screen.availHeight-210))}} role="menu" tabIndex={-1} onKeyDown={e=>{
    if (page && (e.key==="Escape" || e.key==="ArrowLeft")) {
      e.preventDefault();
      navigate("");
      return;
    }
    const branch = (e.target as Element).closest<HTMLElement>("[data-branch]")?.dataset.branch;
    if ((e.key==="ArrowRight" || e.key==="ContextMenu") && branch) {
      e.preventDefault();
      navigate(branch);
      return;
    }
  }}>
    {start ? <>
      {links.map(([group,name,path],i)=><div key={path} className="winx-item">
        {i>0 && links[i-1][0]!==group && sep}
        {row(name,()=>launch(path))}
      </div>)}
      {!links.length && <>
        {row("Task Manager",()=>invoke("open",{what:"taskmgr"}))}
        {row("File Explorer",()=>invoke("open",{what:"explorer"}))}
      </>}
      {sep}
      {row("Settings",()=>launch("ms-settings:"))}
    </> : t.id==="studio" ? <>
      {row("Close window",()=>invoke("dock_close"))}
    </> : t.id==="special" ? <>
      {row("Open "+t.name,()=>launch(t.path))}
      {t.name==="Recycle Bin" && row("Empty Recycle Bin…",()=>invoke("empty_bin"))}
    </> : <>
      {!page ? <>
      {windows.length > 1 && <>
        <div className="recent-caption">Windows ({windows.length})</div>
        {windows.map(([handle,title],index)=>{
          const label = title || appName;
          const text = windows.some(([h,n]) => h !== handle && n === title) ? label + " · " + (index + 1) : label;
          return <div key={handle} className="jump-line">
            {row(text,()=>windowAction("switch",handle),<Icon name={active === handle ? "check" : "app-window"} size="lg" />)}
            <Button className="jump-more" aria-label={"Close "+text} onClick={()=>{
              close(); void windowAction("close",handle).catch(err=>window.alert(String(err)));
            }}>×</Button>
          </div>;
        })}
        {sep}
      </>}
      {destinations.length>0 && <div className="jump-destinations">
      {destinations.map(([group,items])=><div key={group} className="winx-item">
        <div className="recent-caption">{group}</div>
        {items.map(({name,key,src})=>{
          const editable = ["Pinned","Recent","Frequent"].includes(group);
          const pinned = group==="Pinned";
          return <div key={key} className="winx-item">
            <div className="jump-line" onContextMenu={e=>{
              e.preventDefault();
              if(editable) setMore(more===key?undefined:key);
            }}>
              {row(name,()=>item(key,"open"),src ? menuIcon(src) : <Icon name={appName==="File Explorer"?"folder":"file"} />)}
              {editable && <Button className="jump-more" aria-label={(pinned?"Unpin ":"Pin ")+name}
                onClick={()=>{close(); void item(key,pinned?"unpin":"pin").catch(err=>window.alert(String(err)))}}>{pinIcon(pinned)}</Button>}
            </div>
            {more===key && <div className="jump-actions">
              {row(pinned?"Unpin from this list":"Pin to this list",()=>item(key,pinned?"unpin":"pin"))}
              {!pinned && row("Remove from this list",()=>item(key,"remove"))}
            </div>}
          </div>;
        })}
      </div>)}
      </div>}
      {tasks.length>0 && <>
        {destinations.length>0 && sep}
        <div className="recent-caption">Tasks</div>
        {tasks.map(({name,key,src})=><div className="winx-item" key={key}>{row(name,()=>item(key,"open"),src ? menuIcon(src) : appIcon)}</div>)}
      </>}
      {(destinations.length>0 || tasks.length>0) && sep}
      <div className="winx-item" data-branch={!t.path.startsWith("shell:")?"options":undefined}
        onContextMenu={e=>{
          e.preventDefault();
          if(e.currentTarget.dataset.branch) navigate("options");
        }}>
        {row(appName,()=>launch(t.path),appIcon)}
      </div>
      {pinRow}
      {windows.length>1 ? row("Close all windows",()=>windowAction("all"),<Icon name="x" />)
        : !!t.hwnd && row("Close window",()=>windowAction("close"),<Icon name="x" />)}
      </> : <>
      <MenuRow className="mrow jump-back" onClick={()=>navigate("")}>
        <Icon name="chevron-left" size="back" /><span>{appName}</span>
      </MenuRow>
      {sep}
      {!t.path.startsWith("shell:") && <>
        {row("Run as administrator",()=>invoke("launch_admin",{path:t.path}))}
        {row("Open file location",()=>invoke("reveal",{path:t.path}))}
        {row("Properties",()=>invoke("dock_properties",{path:t.path}))}
      </>}
      </>}
    </>}
  </Menu>;
}
