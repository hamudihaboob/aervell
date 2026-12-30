import { expect, it } from "vitest";
import { headings, hoverSwitch, menuRows, searchRows, type Front, type Row } from "./menus";
const app: Front = { hwnd: 2, name: "Editor", maximized: true, areas: ["Display 1","Display 2"], current: 0,
  windows: [{hwnd:2,title:"Notes"}], native: [{group:"edit",label:"Copy",id:12,enabled:false}], topmost:false, explorer:false, exe:true };
const menus = (front: Front|null = app) => menuRows(front, [], {});
const actions = (rows: Row[]) => rows.flatMap(r=>r==="-"?[]:[r.act]);
it("keeps all seven headings and switches only between open left menus on opt-in",()=>{
  expect(Object.values(headings)).toEqual(["Windows","System","File","Edit","View","Window","Help"]);
  expect(hoverSwitch("Click","app","file")).toBe(false);
  expect(hoverSwitch("Hover",null,"file")).toBe(false);
  expect(hoverSwitch("Hover","file","file")).toBe(false);
  expect(hoverSwitch("Hover","quick","file")).toBe(false);
  expect(hoverSwitch("Hover","file","quick")).toBe(false);
  expect(hoverSwitch("Hover","file","help")).toBe(true);
});
it("keeps power actions and never offers them in the desktop file menu",()=>{
  expect(actions(menus().system)).toEqual(expect.arrayContaining(["restart","shutdown","signout","lockscreen","lock","taskmgr"]));
  expect(actions(menus(null).file)).toContain("explorer");
  expect(actions(menus(null).window)).not.toContain("close");
});
it("lists native commands only in supported contexts, excluding disabled actions from search",()=>{
  expect(actions(menus().edit)).toContain("native:12");
  expect(actions(menus(null).edit)).not.toContain("native:12");
  expect(searchRows(menus(),"copy")).toEqual([]);
  expect(actions(searchRows(menus(),"top left"))).toContain("tile:tl");
  expect(actions(searchRows(menus(),"restart"))).toEqual(["restart"]);
});
it("supports restore and only offers other displays when available",()=>{
  expect(menus().window).toContainEqual(expect.objectContaining({label:"Restore"}));
  expect(actions(menus().window)).toContain("display");
  expect(actions(menus({...app,areas:["One"]}).window)).not.toContain("display");
});

it("keeps all command labels when searching across recent files and display destinations",()=>{
  const all=menuRows(app,[{name:"Notes.txt",path:"test"}],{});
  expect(actions(searchRows(all,"notes.txt"))).toEqual(["recent:test"]);
  expect(actions(searchRows(all,"display 2"))).toEqual(["display:1"]);
});

it("offers browser commands only for a recognized executable",()=>{
  const firefox=menus({...app,path:"C:/Apps/firefox.exe"});
  expect(actions(firefox.file)).toContain("firefox:private");
  expect(actions(firefox.app)).toContain("firefox:preferences");
  expect(actions(menus({...app,path:"C:/Apps/notfirefox.exe"}).file)).not.toContain("firefox:private");
});

it("uses the current app name for its Help command results, with System on the desktop",()=>{
  expect(searchRows(menus(),"Hide Editor",app.name)[0].hint).toBe("Editor");
  expect(searchRows(menus(null),"Task Manager")[0].hint).toBe("System");
});
