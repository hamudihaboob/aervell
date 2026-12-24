import { arrangeApps } from "./settings-bar";
import { expect, it } from "vitest";
import { reorder, overSlot, specialOf, withPins, jumpGroups, jumpSections } from "./dock-actions";
it("keeps every task outside the scrolling destinations, including custom browser lists",()=>{
  const rows = ["Tasks",...Array(32).fill("Recent"),"Tasks","Pinned","Frequent sites","Tasks"].map((group,i)=>({group,name:"Project",key:String(i)}));
  const {destinations,tasks} = jumpSections(rows);
  expect(destinations.map(([label])=>label)).toEqual(["Pinned","Recent","Frequent sites"]);
  expect(tasks).toEqual([rows[0],rows[33],rows[36]]);
  expect(destinations.flatMap(([,items])=>items)).toHaveLength(34);
  expect(jumpSections([])).toEqual({destinations:[],tasks:[]});
});
it("keeps app tasks and pinned destinations in separate ordered sections",()=>{
  const rows = ["Pinned","Recent","Recent","Tasks"].map((group,i)=>({group,name:"Project",key:String(i)}));
  expect(jumpGroups(rows)).toEqual([["Pinned",[rows[0]]],["Recent",rows.slice(1,3)],["Tasks",[rows[3]]]]);
  expect(jumpGroups([])).toEqual([]);
});
it("defaults to Windows and accepts only known special icons",()=>{
  expect([undefined,"other","constructor","Recycle Bin"].map(specialOf)).toEqual(["Windows","Windows","Windows","Recycle Bin"]);
});
it("unpinning keeps a running window and hides a closed shortcut",()=>{
  const a={name:"Editor",path:"editor",id:"a",running:true,pinned:true,hwnd:10};
  const make=(t:typeof a)=>t;
  expect(withPins([a],{a:false},()=>a)).toEqual([{...a,pinned:false}]);
  expect(withPins([{...a,running:false}],{a:false},()=>a)).toEqual([]);
  expect(withPins([a],{a:{name:a.name,path:a.path}},()=>make(a))).toHaveLength(1);
  expect(withPins([],{a:{name:a.name,path:a.path}},()=>a)).toHaveLength(1);
});
it("accepts only drops inside the scaled slot",()=>{
  const r={left:10,top:20,right:50,bottom:60} as DOMRect;
  expect(overSlot(15,30,1.5,r)).toBe(true);
  expect(overSlot(75,30,1.5,r)).toBe(false);
  expect(overSlot(16,29,1.5,r)).toBe(false);
});

it("reorders in both directions and keeps hidden app slots",()=>{
  expect(reorder(["a","hidden","b"],["a","b","c"],"c","a")).toEqual(["c","hidden","a","b"]);
  expect(reorder([],["a","b","c"],"a","c")).toEqual(["b","c","a"]);
  expect(reorder([],["a","b"],"a","missing")).toEqual([]);
});

it("keeps slots stable when Alt+Tab changes window order and the active window handle", () => {
  const apps = ["p", "a", "b", "c"].map((id, opened) => ({ id, opened, pinned: id === "p", name: id, running: true, hwnd: opened }));
  const switched = [apps[0], { ...apps[3], hwnd: 42 }, apps[2], apps[1]];
  const normal = arrangeApps({}, switched);
  expect(normal.map(a => a.id)).toEqual(["p", "a", "b", "c"]);
  expect(normal[3].hwnd).toBe(42);
  expect(arrangeApps({ "widgets.appOrder": "Custom", "dock.order": ["b", "p"] }, switched)
    .map(a => a.id)).toEqual(["b", "p", "a", "c"]);
});

it("applies saved custom order without losing newly opened apps",()=>{
  const apps=["a","b","c","d"].map(id=>({id,name:id,running:true}));
  expect(arrangeApps({"dock.order":["c","b"],"widgets.appOrder":"Custom"},apps).map(a=>a.id)).toEqual(["c","b","a","d"]);
});
