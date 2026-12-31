import type { ComponentProps, CSSProperties, ReactNode } from "react";
import * as Radio from "@radix-ui/react-radio-group";
import * as Switch from "@radix-ui/react-switch";
import * as Range from "@radix-ui/react-slider";
import { DiscIcon, Icon } from "./Icon";
import { discSlot } from "./discs";

import { Button, IconButton } from "./Button";
export { Button, IconButton } from "./Button";

export function Toggle(props: ComponentProps<typeof Switch.Root>) {
  return <Switch.Root className="switch" {...props}><Switch.Thumb className="switch-thumb" /></Switch.Root>;
}

export function Segmented({ options, ...props }: ComponentProps<typeof Radio.Root> & { options: string[] }) {
  return <Radio.Root className="toggle-group" orientation="horizontal" loop {...props}>
    {options.map(o => <Radio.Item key={o} value={o} className="toggle-item">{o}</Radio.Item>)}
  </Radio.Root>;
}

/** One of a few choices, each a symbol. The host shows the picked one's name. */
export function IconChoice({ options, ...props }: ComponentProps<typeof Radio.Root> & { options: { value: string; label: string; icon: string; disabled?: boolean }[] }) {
  const at = options.findIndex(o => o.value === props.value);
  return <Radio.Root className="icon-choice" orientation="horizontal" loop {...props}>
    {at >= 0 && <span className="icon-choice-thumb" style={{ "--at": at, "--of": options.length } as CSSProperties} />}
    {options.map(o => <Radio.Item key={o.value} value={o.value} disabled={o.disabled} aria-label={o.label} data-symbol={o.icon} className="icon-choice-item"><Icon name={o.icon} size="xl" /></Radio.Item>)}
  </Radio.Root>;
}

export function Row(props: ComponentProps<"div">) {
  return <div className="row" {...props} />;
}

type SliderProps = {
  disabled?: boolean; valueText?: string;
  value: number; onChange: (value: number) => void; onCommit?: (value: number) => void;
  min?: number; max?: number; step?: number; label?: string; labelled?: string; id?: string;
  iconLabel?: string; icon?: string; onIcon?: () => void;
};
export function Slider({ value, onChange, onCommit, min = 0, max = 100, step = 1, label, labelled, id, icon, iconLabel, onIcon, disabled, valueText }: SliderProps) {
  const range = <Range.Root className="slider-root" disabled={disabled} min={min} max={max} step={step} value={[value]}
    onValueChange={([n]) => onChange(n)} onValueCommit={([n]) => onCommit?.(n)}>
    <Range.Track className="slider-track"><Range.Range className="slider-range" /></Range.Track>
    <Range.Thumb id={id} className="slider-thumb" aria-label={label} aria-labelledby={labelled} aria-disabled={disabled} aria-valuetext={valueText} />
  </Range.Root>;
  if (!icon) return range;
  const glyph = <Icon name={icon} />;
  return <div className="slider" style={{ "--p": (value - min) / (max - min) } as CSSProperties}>
    <span className="slider-fill" />
    {range}
    {onIcon ? <IconButton className="slider-icon" aria-label={iconLabel ?? "Mute"} onClick={onIcon}>{glyph}</IconButton>
      : <span className="slider-icon">{glyph}</span>}
  </div>;
}

function ControlFace({ children }: { children: ReactNode }) {
  return <span className="control-face">{children}</span>;
}

/** One round button and its label: the button switches, the label opens details or repeats the action. */
export function SplitTile({ icon, label, sub, on, onToggle, more }: { icon: string; label: string; sub: string; on?: boolean; onToggle?: () => void; more: () => void }) {
  return (
    <div className="row island">
      <ControlFace>
        <IconButton className={`round${on ? " on" : ""}`} aria-pressed={onToggle ? !!on : undefined} aria-label={onToggle ? label : `${label} details`} onClick={onToggle ?? more}><DiscIcon name={icon} /></IconButton>
      </ControlFace>
      <Button className="row-text" onClick={more}><span className="ink"><b>{label}</b><small>{sub}</small></span></Button>
    </div>
  );
}

export function Tile({ icon, label, sub, onClick, wide, on, inline, children }: { icon: string; label: string; sub?: string; onClick: () => void; wide?: boolean; inline?: boolean; on?: boolean; children?: ReactNode }) {
  const glyph = <span className={`round${on ? " on" : ""}`}>
    {inline ? <Icon name={discSlot(icon) ? "cc-" + icon : icon} size="lg" /> : <DiscIcon name={icon} compact={!wide} />}
  </span>;
  return (
    <IconButton data-disc={!wide && discSlot(icon) ? icon : undefined} aria-label={label} className={`island tile${wide ? " wide" : inline ? " inline" : ""}`} aria-pressed={on} onClick={onClick}>
      <ControlFace>{glyph}</ControlFace>
      {wide ? (
        <span className="row-text">
          <span className="ink"><b>{label}</b>{(sub ?? on) != null && <small>{sub ?? (on ? "On" : "Off")}</small>}</span>
        </span>
      ) : <span className="tile-label"><span className="ink">{children ?? label}</span><span className="ink-size" hidden aria-hidden>{children ?? label}</span></span>}
    </IconButton>
  );
}

/** A settings pane's icon: a white symbol on a tinted rounded square (macOS System Settings; idea from
 *  MacShell's SGlyph, MIT (c) 2026 Rickky, github.com/0-ss/MacShell/MacShell/MacDock.qml). The tint is a CSS role. */
export function Badge({ icon, tint, className }: { icon: string; tint: string; className?: string }) {
  return <span className={className ? `badge ${className}` : "badge"} data-tint={tint} aria-hidden="true"><Icon name={icon} /></span>;
}

/** Options shown as pictures with a caption, one picked (macOS Appearance tiles). The host draws each picture from data-pick. */
export function PictureChoice({ options, ...props }: ComponentProps<typeof Radio.Root> & { options: string[] }) {
  return <Radio.Root className="pictures" orientation="horizontal" loop {...props}>
    {options.map(o => <Radio.Item key={o} value={o} className="picture">
      <span className="picture-art" data-pick={o.toLowerCase()} /><span className="picture-name">{o}</span>
    </Radio.Item>)}
  </Radio.Root>;
}
