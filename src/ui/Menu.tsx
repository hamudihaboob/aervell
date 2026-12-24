import { useRef, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";

export function nextRow(names: string[], at: number, key: string) {
  const n = names.length;
  if (!n) return -1;
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  if (key === "ArrowDown") return (at + 1) % n;
  if (key === "ArrowUp") return at < 0 ? n - 1 : (at + n - 1) % n;
  for (let i = 1; i <= n; i++) {
    const index = (at + i) % n;
    if (names[index].toLocaleLowerCase().startsWith(key.toLocaleLowerCase())) return index;
  }
  return -1;
}

type MenuProps<T> = ComponentProps<"div"> & {
  items?: T[];
  renderItem?: (item: T, index: number) => ReactNode;
};

// Scroll-relative offsets keep the highlight in the same coordinate system as its list.
function highlight(list: HTMLElement, target: EventTarget | null) {
  if (!list.matches(".mlist:not(.jump-list)")) return;
  const row = target instanceof Element ? target.closest<HTMLElement>(".mrow:enabled") : null;
  if (!row || row.closest(".mlist") !== list) {
    if (!list.querySelector(".selected")) list.removeAttribute("data-active");
    return;
  }
  list.style.setProperty("--row-y", row.offsetTop + "px");
  list.style.setProperty("--row-height", row.offsetHeight + "px");
  list.dataset.active = "";
}

// Pages, submenu steering and native window placement stay with the host.
export function Menu<T>({ items, renderItem, children, onKeyDown, onFocus, onPointerOver, onPointerLeave, ...props }: MenuProps<T>) {
  const search = useRef({ text: "", time: 0 });
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    onKeyDown?.(e);
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
    const target = e.target as HTMLElement;
    if (target.closest('[role="menu"]') !== e.currentTarget) return;
    let key = e.key;
    if (key !== "ArrowDown" && key !== "ArrowUp") {
      if (target.closest("input,textarea,select,[contenteditable]")) return;
      if (key !== "Home" && key !== "End") {
        if (key.length !== 1 || key === " ") return;
        const prev = search.current;
        if (e.timeStamp - prev.time < 500 && prev.text !== key) key = prev.text + key;
        search.current = { text: key, time: e.timeStamp };
      }
    }
    const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")]
      .filter(b => b.closest('[role="menu"]') === e.currentTarget && b.getAttribute("aria-disabled") !== "true");
    const i = nextRow(rows.map(b => b.getAttribute("aria-label") || b.textContent?.replace(/^[✓\s]+/, "") || ""), rows.indexOf(target as HTMLButtonElement), key);
    if (i < 0) return;
    e.preventDefault();
    rows[i].focus();
  }
  return <div role="menu" tabIndex={-1} {...props} onKeyDown={keys}
    onPointerOver={e => { onPointerOver?.(e); highlight(e.currentTarget, e.target); }}
    onPointerLeave={e => { onPointerLeave?.(e); highlight(e.currentTarget, null); }}
    onFocus={e => {
      highlight(e.currentTarget, e.target);
      onFocus?.(e);
      const target = e.target as HTMLElement;
      if (!target.matches('[role^="menuitem"]') || target.closest('[role="menu"]') !== e.currentTarget) return;
      const previous = e.currentTarget.querySelector<HTMLElement>('[role^="menuitem"][tabindex="0"]');
      if (previous && previous !== target) previous.tabIndex = -1;
      target.tabIndex = 0;
    }}>
    {items && renderItem ? items.map(renderItem) : children}
  </div>;
}

export function MenuRow({ className = "mrow", ...props }: ComponentProps<"button">) {
  return <button type="button" className={className} role="menuitem" tabIndex={-1} {...props} />;
}
