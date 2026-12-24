import type { ComponentProps } from "react";
import type { Surface as Material } from "./init";

// Keep the host canvas alive across changes to the children (including morphs).
export function Surface({ as: Tag = "div", material, ...props }: ComponentProps<"div"> & {
  as?: "main" | "div"; material: Material;
}) {
  return <Tag data-surface={material} {...props} />;
}

export function Module({ as: Tag = "section", ...props }: ComponentProps<"div"> & { as?: "div" | "section" }) {
  return <Tag className="module" {...props} />;
}

export function Label(props: ComponentProps<"div">) {
  return <div className="tip" {...props} />;
}

export function Divider(props: ComponentProps<"hr">) {
  return <hr className="msep" {...props} />;
}
