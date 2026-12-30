export const headings = { system:"Windows", app:"System", file:"File", edit:"Edit", view:"View", window:"Window", help:"Help" };
export type Left = keyof typeof headings;
export const isLeft = (s: string): s is Left => Object.hasOwn(headings, s);
export const hoverSwitch = (mode: unknown, from: string|null, to: string) =>
  mode === "Hover" && !!from && from !== to && isLeft(from) && isLeft(to);

export type Front = {
  hwnd:number; name:string; maximized:boolean; areas:string[]; current:number; topmost:boolean; explorer:boolean; exe:boolean; path?:string;
  windows:{hwnd:number;title:string}[];
  native:{group:string;label:string;id:number;enabled:boolean;hint?:string}[];
};
export type Command = {label:string; act:string; hint?:string; disabled?:boolean; checked?:boolean; items?:Row[]};
export type Row = Command | "-";
type Menus = Record<Left,Row[]>;
const cmd = (label:string,act:string,hint?:string):Command=>({label,act,hint});
const group = (label:string,act:string,items:Row[]):Command=>({label,act,items});
const unavailable = (label:string):Command=>({label,act:"",disabled:true});
function sections(...parts:Row[][]):Row[] {
  return parts.filter(p=>p.length).flatMap((p,i)=>i?["-" as const,...p]:p);
}

export function menuRows(f:Front|null,recent:{name:string;path:string}[],cfg:Record<string,unknown>):Menus {
  const firefox = f?.path?.replaceAll("\\","/").split("/").pop()?.toLowerCase()==="firefox.exe";
  const browser = firefox ? [cmd("New Window","firefox:window","Ctrl+N"),cmd("New Tab","firefox:tab","Ctrl+T"),cmd("New Private Window","firefox:private","Ctrl+Shift+P")] : [];
  const native = (g:string) => (f?.native??[]).filter(n=>n.group===g).map(n=>({
    ...cmd(n.label,"native:"+n.id,n.hint),disabled:!n.enabled
  }));
  const files = group("Recent Items","recent",recent.length?recent.map(i=>cmd(i.name,"recent:"+i.path)):[unavailable("No recent items")]);
  const explorer = cmd("File Explorer","explorer","Win+E");
  const task = cmd("Task Manager","taskmgr","Ctrl+Shift+Esc");
  const settings = cmd("Windows Settings…","uri:ms-settings:","Win+I");
  const folders = [explorer,cmd("Open Documents","uri:shell:Personal"),cmd("Open Downloads","uri:shell:Downloads")];
  const tiles = ["Left Half","Right Half","Top Half","Bottom Half","Top Left","Top Right","Bottom Left","Bottom Right"]
    .map((label,i)=>cmd(label,"tile:"+["l","r","t","b","tl","tr","bl","br"][i]));
  const displays = f?.areas.map((a,i)=>({...cmd(a,"display:"+i),checked:i===f.current,disabled:i===f.current}))??[];
  const wins = f?.windows.map(w=>({...cmd(w.title||f.name,"select:"+w.hwnd),checked:w.hwnd===f.hwnd}))??[];
  return {
    system: sections([cmd("About This PC","uri:ms-settings:about"),settings,cmd("Aervell Settings…","settings")],
      [cmd("Microsoft Store…","uri:ms-windows-store://home"),files],[{...task,label:"Force Quit…"}],
      [cmd("Sleep","sleep"),cmd("Restart…","restart"),cmd("Shut Down…","shutdown")],
      [cmd("Show Screen Saver","lockscreen"),cmd("Lock PC Now","lock"),cmd("Sign Out…","signout")]),
    app:f?sections([cmd("About "+f.name,"info"),...(firefox?[cmd("Preferences…","firefox:preferences")]:native("app"))],
      f.exe?[cmd("Open File Location","location"),...(!f.explorer?[cmd("Run as Administrator…","admin")]:[])]:[],
      [cmd("Hide "+f.name,"hide"),cmd("Hide Others","others"),cmd("Show All","showAll")],
      [cmd("Quit "+f.name,"quit")]):[settings,task,explorer,cmd("Show All","showAll")],
    file: sections(browser,native("file"),f&&!f.explorer?[explorer,files]:[...folders,files,cmd("Open Terminal","terminal")],
      f?[cmd("Close Window","close","Alt+F4")]:[]),
    edit: sections(native("edit"),[cmd("Clipboard History","clipboard"),cmd("Emoji & Symbols","emoji")]),
    view: sections(f?[{...cmd("Always on Top","topmost"),checked:f.topmost}]:[],native("view"),
      [cmd(cfg["general.visibility"]==="Peek"?"Show Dock":"Hide Dock","dock"),
       cmd(cfg["general.barVisibility"] === "At top edge"?"Show Menu Bar":"Hide Menu Bar","bar")],
      [{...cmd("Dark Mode","dark"),checked:cfg.dark===true},cmd("Display Settings…","uri:ms-settings:display")]),
    window: f?sections([cmd("Minimize","minimize","Win+↓"),cmd(f.maximized?"Restore":"Maximize","zoom",f.maximized?"Win+↓":"Win+↑")],
      [group("Move & Resize","resize",tiles),cmd("Center","tile:center"),cmd("Fill","tile:fill")],
      displays.length>1?[group("Move to Display","display",displays)]:[],
      [cmd("Bring All to Front","bring"),cmd("Close Window","close","Alt+F4")],wins):[unavailable("No active window")],
    help: sections([cmd("Aervell Help","guide")],
      [cmd("Windows Help","uri:https://support.microsoft.com/windows")])
  };
}

export function searchRows(menus:Menus,query:string,appName?:string):Command[] {
  const matches = new Map<string,Command>();
  function visit(rows:Row[],path:string) {
    for(const row of rows) {
      if(row==="-"||row.disabled)continue;
      if(row.items)visit(row.items,row.label);
      else if(row.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())&&!matches.has(row.act))
        matches.set(row.act,{...row,hint:path});
    }
  }
  for(const [key,rows] of Object.entries(menus)) if(key!=="help")visit(rows,key==="app" && appName ? appName : headings[key as Left]);
  return Array.from(matches.values());
}
