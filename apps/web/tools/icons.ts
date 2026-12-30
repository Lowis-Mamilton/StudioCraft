// Draws the StudioCraft app icon (ADR 0014) and writes every size of it to
// public/brand: `pnpm icons`. Needs Chrome, which turns the SVG into PNG.
//
// The icon is a K, like the MATRIX mark, built from parts: a beam and a bent
// beam with round ends, joined by one screw. MATRIX blue, and orange for what is
// being built. Up to 64 px a simpler drawing is used: no holes, wider gap.
//
// Installed apps fetch an icon again only when its file name changes.

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const BLUE = "#185196"; // --matrix
const ORANGE = "#f98a1d"; // --signal
const WHITE = "#ffffff";

interface Drawing {
  /** Middle of the beam, of the joint, and of the bent beam's ends. */
  post: number;
  joint: number;
  tip: number;
  top: number;
  bottom: number;
  beam: number;
  gap: number;
  screw: number;
  detail: boolean;
}
const LARGE: Drawing = { post: 158, joint: 230, tip: 358, top: 126, bottom: 386, beam: 94, gap: 14, screw: 33, detail: true };
const SMALL: Drawing = { post: 142, joint: 236, tip: 366, top: 116, bottom: 396, beam: 100, gap: 22, screw: 40, detail: false };

const circle = (x: number, y: number, r: number, fill: string) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const line = (path: string, width: number, stroke: string) => `<path d="M${path}" stroke="${stroke}" stroke-width="${width}"/>`;
const hexagon = (x: number, y: number, r: number) => {
  const points = [0, 60, 120, 180, 240, 300].map((a) => `${(x + r * Math.cos((a * Math.PI) / 180)).toFixed(1)},${(y + r * Math.sin((a * Math.PI) / 180)).toFixed(1)}`);
  return `<polygon points="${points.join(" ")}" fill="${BLUE}"/>`;
};

/** `corner`: radius of the blue square; 0 where the device cuts the shape itself. `scale`: size of the K in it. */
function icon({ post, joint, tip, top, bottom, beam, gap, screw, detail }: Drawing, corner = 112, scale = 1): string {
  const bent = `${tip} ${top} ${joint} 256 ${tip} ${bottom}`;
  const beams = line(`${post} ${top} ${post} ${bottom}`, beam, WHITE) + line(bent, beam + 2 * gap, BLUE) + line(bent, beam, WHITE);
  const holes = detail ? [post, tip].flatMap((x) => [top, bottom].map((y) => circle(x, y, 20, BLUE))).join("") : "";
  const s = `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${beams}</g>${holes}${circle(joint, 256, screw, ORANGE)}${detail ? hexagon(joint, 256, screw * 0.52) : ""}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${corner}" fill="${BLUE}"/>${scale === 1 ? s : `<g transform="translate(256 256) scale(${scale}) translate(-256 -256)">${s}</g>`}</svg>\n`;
}

const FILES: [name: string, size: number, svg: string][] = [
  ["k-icon-64.png", 64, icon(SMALL)],
  // iPhone and iPad round the corners.
  ["k-icon-180.png", 180, icon(LARGE, 0)],
  ["k-icon-192.png", 192, icon(LARGE)],
  ["k-icon-512.png", 512, icon(LARGE)],
  // Android cuts any shape that holds a circle of 80% of the width.
  ["k-icon-maskable-512.png", 512, icon(LARGE, 0, 0.8)],
];

const out = resolve(import.meta.dirname, "../../../public/brand");
writeFileSync(resolve(out, "k-icon.svg"), icon(LARGE));
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage();
for (const [name, size, svg] of FILES) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: resolve(out, name), omitBackground: true });
  console.log(name);
}
await browser.close();
