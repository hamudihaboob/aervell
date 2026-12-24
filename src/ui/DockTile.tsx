import type { ComponentProps } from "react";
import { DockBody } from "../dock-body";

type Props = ComponentProps<typeof DockBody> & {
  layer?: "primary-art" | "bin-art";
  running?: boolean;
  count?: number;
};

/** The outer .ic owns hit testing and drag. The indicator never bounces with the artwork. */
export function DockTile({ layer, running, count = 0, ...art }: Props) {
  return <>
    <div className={layer ? "lift " + layer : "lift"} aria-hidden={layer === "bin-art" || undefined}>
      <DockBody {...art} />
    </div>
    {running && <em />}
    {running && count > 1 && <em />}
  </>;
}
