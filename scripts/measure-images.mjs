#!/usr/bin/env node
/**
 * FE-09: замер «до/после» для картинок главной страницы.
 *
 * Запуск на production-сборке:
 *   npm run build && npm run start   # в отдельном терминале
 *   BASE_URL=http://127.0.0.1:3001 node scripts/measure-images.mjs
 *
 * Сравнивает вес исходных PNG с тем, что реально отдаёт `/_next/image`
 * в AVIF для каждого варианта ширины из `srcset`.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const base = (process.env.BASE_URL || "http://127.0.0.1:3001").replace(/\/$/, "");
const html = execFileSync("curl", ["-s", `${base}/`]).toString();
const srcSets = [...html.matchAll(/srcSet="([^"]+)"/g)].map((m) => m[1].replaceAll("&amp;", "&"));

function size(url) {
  const out = execFileSync("curl", ["-s", "-o", "/dev/null", "-w", "%{size_download}", "-H", "Accept: image/avif,image/webp,*/*", url])
    .toString().trim();
  return Number(out || 0);
}

function nearest(srcSet, target) {
  let best = null;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const part of srcSet.split(",")) {
    const item = part.trim();
    if (!item) continue;
    const [url, width] = item.split(/\s+/);
    const w = Number(String(width).replace("w", ""));
    if (Math.abs(w - target) < bestDelta) { bestDelta = Math.abs(w - target); best = { url: base + url, width: w }; }
  }
  return best;
}

const seen = new Set();
const rows = [];
for (const srcSet of srcSets) {
  const pick = nearest(srcSet, Number(process.env.MEASURE_WIDTH || 1440));
  const path = decodeURIComponent(pick.url.split("url=")[1].split("&")[0]);
  if (seen.has(path)) continue;
  seen.add(path);
  const original = fs.existsSync("public" + path) ? fs.statSync("public" + path).size : 0;
  rows.push({ path, width: pick.width, original, optimized: size(pick.url) });
}

const kb = (n) => `${Math.round(n / 1024)} КБ`;
const totalBefore = rows.reduce((sum, r) => sum + r.original, 0);
const totalAfter = rows.reduce((sum, r) => sum + r.optimized, 0);
for (const r of rows) {
  console.log(`${r.path.replace("/assets/", "").padEnd(52)} w=${String(r.width).padEnd(5)} ${kb(r.original).padStart(9)} → ${kb(r.optimized).padStart(8)}`);
}
console.log(`ИТОГО ${rows.length} картинок: ${kb(totalBefore)} → ${kb(totalAfter)} (−${Math.round((1 - totalAfter / totalBefore) * 100)}%)`);
