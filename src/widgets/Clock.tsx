import { useEffect, useState } from "react";
import { timeFormat } from "../settings-bar";
import { Seg, type WidgetProps } from "./seg";

/** Day and short month, as the dock has always shown them. */
export default function Clock(p: WidgetProps) {
  const [now, setNow] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, []);
  const month = now.toLocaleDateString(timeFormat(p.settings).locale, { month: "short" });
  return <Seg id="widget.clock" title="Calendar and notifications" open="notifications"><div className="date"><b>{now.getDate()}</b><span>{month}</span></div></Seg>;
}
