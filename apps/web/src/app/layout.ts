import { useSyncExternalStore } from "react";

export type Layout = "desktop" | "tablet" | "phone";

/** Desktop needs a mouse and room for three columns; phones are narrow (ADR 0007). */
export function currentLayout(): Layout {
  const w = window.innerWidth;
  const fine = window.matchMedia("(pointer: fine)").matches;
  if (w >= 1100 && fine) return "desktop";
  if (w >= 700) return "tablet";
  return "phone";
}

function subscribe(fn: () => void) {
  window.addEventListener("resize", fn);
  const mq = window.matchMedia("(pointer: fine)");
  mq.addEventListener("change", fn);
  return () => {
    window.removeEventListener("resize", fn);
    mq.removeEventListener("change", fn);
  };
}

export const useLayout = () => useSyncExternalStore(subscribe, currentLayout);

/** Touch-first layouts place parts with a confirm button instead of a click. */
export const isTouchLayout = (l: Layout) => l !== "desktop";
