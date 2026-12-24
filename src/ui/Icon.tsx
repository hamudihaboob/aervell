import { discArt, discStroke } from "./discs";
import { Sym } from "../symbols";
import { ICON } from "./tokens";

type Props = { name: string; size?: number | keyof typeof ICON; className?: string; bare?: boolean };
export function Icon({ name, size = "lg", bare, className = bare ? undefined : "icon" }: Props) {
  return <Sym name={name} size={typeof size === "number" ? size : ICON[size]} className={className} />;
}

// The same origin, rasterization and transform for the disc and the path.
// 24 units span the icon, inside a 40/22 badge or a 66/22 standalone circle.
export function DiscIcon({ name, compact = false }: { name: string; compact?: boolean }) {
  const radius = compact ? 36 : 22;
  return <svg className="disc-icon" viewBox={[-radius,-radius,2*radius,2*radius].join(" ")} aria-hidden>
    <circle r={radius} />
    <g transform="translate(-12 -12)" fill="none" stroke="currentColor" strokeWidth={discStroke}
      strokeLinecap="round" strokeLinejoin="round" dangerouslySetInnerHTML={{ __html: discArt(name) }} />
  </svg>;
}
