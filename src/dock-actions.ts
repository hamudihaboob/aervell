export const specials = {
  Windows: "",
  "Recycle Bin": "shell:RecycleBinFolder",
  "This PC": "shell:MyComputerFolder",
  Downloads: "shell:Downloads",
};
export type Special = keyof typeof specials;
export function specialOf(value: unknown): Special {
  return typeof value === "string" && Object.hasOwn(specials, value) ? value as Special : "Windows";
}

export type Target = { name: string; path: string; id: string; hwnd: number; pinned: boolean };
export type Pins = Record<string, {name:string; path:string} | false>;
export function withPins<T extends Target & { running:boolean }>(apps:T[], pins:Pins, make:(t:Target)=>T) {
  const present = new Set(apps.map(a=>a.id));
  const result = apps.flatMap(a => {
    const pin = pins[a.id];
    if (pin === false && !a.running) return [];
    return [pin === undefined ? a : {...a, pinned: !!pin}];
  });
  for (const [id, pin] of Object.entries(pins)) {
    if (pin && !present.has(id)) result.push(make({...pin, id, pinned:true, hwnd:0}));
  }
  return result;
}

export function overSlot(x:number,y:number,scale:number,r:DOMRect) {
  return x >= r.left*scale && x < r.right*scale && y >= r.top*scale && y < r.bottom*scale;
}

/** Move only visible slots, preserving pins hidden by another display or filter. */
export function reorder(saved:string[],visible:string[],from:string,to:string) {
  const ids = [...visible];
  const a = ids.indexOf(from), b = ids.indexOf(to);
  if (a < 0 || b < 0 || a === b) return saved;
  ids.splice(b,0,...ids.splice(a,1));
  const result = Array.from(new Set([...saved,...visible]));
  let i=0;
  return result.map(id=>visible.includes(id) ? ids[i++] : id);
}

export type JumpEntry = { group: string; name: string; key: string; src?: string };
export function jumpGroups(entries: JumpEntry[]) {
  const groups = new Map<string, JumpEntry[]>();
  for (const entry of entries) {
    if (!groups.has(entry.group)) groups.set(entry.group, []);
    groups.get(entry.group)!.push(entry);
  }
  return [...groups];
}

/** The Jump List's task block stays next to the app commands regardless of list length. */
export function jumpSections(entries: JumpEntry[]) {
  const destinations = jumpGroups(entries.filter(item=>item.group!=="Tasks"));
  destinations.sort(([a],[b])=>Number(b==="Pinned")-Number(a==="Pinned"));
  return {destinations, tasks:entries.filter(item=>item.group==="Tasks")};
}
