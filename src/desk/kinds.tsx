// Every desktop widget kind, in the gallery's order: its name and how it draws. Desk and Gallery read only this.
import type { ReactNode } from "react";
import Calendar from "./Calendar";
import Clock from "./Clock";
import { Batteries, Notes, Photos, Picture, Rates, Reminders } from "./Extras";
import Player from "./Player";
import Weather from "./Weather";
import type { Kind, Size } from "./layout";
import type { Place } from "./data";

export type Face = {
  size: Size; width: number; height: number; scale: number; twelve: boolean;
  city: Place | string; fahrenheit: boolean; symbols: string[]; src?: string; onPick: () => void; preview?: boolean; id?: string;
};

export const KINDS: { kind: Kind; name: string; draw: (f: Face) => ReactNode }[] = [
  { kind: "clock", name: "Clock", draw: f => <Clock width={f.width} height={f.height} radius={32 * f.scale} twelve={f.twelve} /> },
  { kind: "calendar", name: "Calendar", draw: f => <Calendar size={f.size} width={f.width} height={f.height} /> },
  { kind: "weather", name: "Weather", draw: f => <Weather {...f} city={f.city} fahrenheit={f.fahrenheit} /> },
  { kind: "player", name: "Now Playing", draw: f => <Player {...f} /> },
  { kind: "reminders", name: "Reminders", draw: f => <Reminders {...f} /> },
  { kind: "notes", name: "Notes", draw: f => <Notes {...f} /> },
  { kind: "batteries", name: "Batteries", draw: f => <Batteries {...f} /> },
  { kind: "stocks", name: "Currencies", draw: f => <Rates {...f} symbols={f.symbols} /> },
  { kind: "photos", name: "Photos", draw: f => <Photos {...f} src={f.src} onPick={f.onPick} /> },
  { kind: "image", name: "Picture", draw: f => <Picture {...f} src={f.src} onPick={f.onPick} /> },
];

export const draw = (kind: Kind, f: Face) => (KINDS.find(k => k.kind === kind) ?? KINDS[0]).draw(f);
