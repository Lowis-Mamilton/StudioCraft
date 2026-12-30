import { useSyncExternalStore } from "react";

export type Layout = "desktop" | "tablet" | "phone";

/**
 * Desktop needs a mouse and room for three columns; phones are narrow (ADR
 * 0007). A phone on its side is too low for the phone layout's two bars, so it
 * gets the tablet one, with its panel beside the view.
 */
export function currentLayout(): Layout {
  const w = window.innerWidth;
  const fine = window.matchMedia("(pointer: fine)").matches;
  if (w >= 1100 && fine) return "desktop";
  if (w >= 700 || (w >= 640 && w > window.innerHeight)) return "tablet";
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

/** Whether panels fit better beside the view than below it. */
export const useLandscape = () => useSyncExternalStore(subscribe, () => window.innerWidth > window.innerHeight);

/** Touch-first layouts place parts with a confirm button instead of a click. */
export const isTouchLayout = (l: Layout) => l !== "desktop";
