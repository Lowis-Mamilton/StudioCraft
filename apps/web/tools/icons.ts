// Draws the StudioCraft app icon (ADR 0014) and writes every size of it to
// public/brand: `pnpm icons`. Needs Chrome, which turns the SVG into PNG.
//
// The icon is an S of three beams, joined by two screws: links with round ends
// like the arm in the MATRIX logo, in its blue, and orange for what is being
// built. Up to 64 px a simpler drawing is used: no holes, wider gaps.

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const BLUE = "#185196"; // --matrix
const ORANGE = "#f98a1d"; // --signal
const WHITE = "#ffffff";

interface Drawing {
  left: number;
  right: number;
  top: number;
  bottom: number;
  beam: number;
  gap: number;
  screw: number;
  detail: boolean;
}
const LARGE: Drawing = { left: 152, right: 360, top: 136, bottom: 376, beam: 104, gap: 15, screw: 35, detail: true };
const SMALL: Drawing = { left: 138, right: 374, top: 122, bottom: 390, beam: 112, gap: 24, screw: 42, detail: false };

const circle = (x: number, y: number, r: number, fill: string) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const line = (x1: number, y1: number, x2: number, y2: number, width: number, stroke: string) => `<path d="M${x1} ${y1} ${x2} ${y2}" stroke="${stroke}" stroke-width="${width}"/>`;
const hexagon = (x: number, y: number, r: number) => {
  const points = [0, 60, 120, 180, 240, 300].map((a) => `${(x + r * Math.cos((a * Math.PI) / 180)).toFixed(1)},${(y + r * Math.sin((a * Math.PI) / 180)).toFixed(1)}`);
  return `<polygon points="${points.join(" ")}" fill="${BLUE}"/>`;
};

/** `corner`: radius of the blue square; 0 where the device cuts the shape itself. `scale`: size of the S in it. */
function icon(d: Drawing, corner = 112, scale = 1): string {
  const { left, right, top, bottom, beam, gap, screw } = d;
  const beams =
    line(left, top, right, top, beam, WHITE) + line(left, bottom, right, bottom, beam, WHITE) + line(left, top, right, bottom, beam + 2 * gap, BLUE) + line(left, top, right, bottom, beam, WHITE);
  const holes = d.detail ? [circle(right, top, 23, BLUE), circle(left, bottom, 23, BLUE), circle(256, 256, 23, BLUE)].join("") : "";
  const screws = [[left, top] as const, [right, bottom] as const].map(([x, y]) => circle(x, y, screw, ORANGE) + (d.detail ? hexagon(x, y, screw * 0.52) : "")).join("");
  const s = `<g fill="none" stroke-linecap="round">${beams}</g>${holes}${screws}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${corner}" fill="${BLUE}"/>${scale === 1 ? s : `<g transform="translate(256 256) scale(${scale}) translate(-256 -256)">${s}</g>`}</svg>\n`;
}

const FILES: [name: string, size: number, svg: string][] = [
  ["app-icon-64.png", 64, icon(SMALL)],
  // iPhone and iPad round the corners.
  ["app-icon-180.png", 180, icon(LARGE, 0)],
  ["app-icon-192.png", 192, icon(LARGE)],
  ["app-icon-512.png", 512, icon(LARGE)],
  // Android cuts any shape that holds a circle of 80% of the width.
  ["app-icon-maskable-512.png", 512, icon(LARGE, 0, 0.8)],
];

const out = resolve(import.meta.dirname, "../../../public/brand");
writeFileSync(resolve(out, "app-icon.svg"), icon(LARGE));
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage();
for (const [name, size, svg] of FILES) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: resolve(out, name), omitBackground: true });
  console.log(name);
}
await browser.close();
