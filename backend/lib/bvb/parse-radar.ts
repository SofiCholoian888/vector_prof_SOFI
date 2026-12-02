import { RADAR_AXIS_ORDER, type LearningProfileKey } from "./contract.ts";
import type { PdfImage } from "./pdf-document.ts";

export type RadarRead = {
  reliable: boolean;
  scores: Partial<Record<LearningProfileKey, number>>;
  unreadAxis?: LearningProfileKey;
};

const WIDTH = 624;
const HEIGHT = 560;
const TEMPLATE_CENTER = { x: 311.6, y: 279.5 };
const TEMPLATE: Array<{ key: LearningProfileKey; x: number; y: number }> = [
  { key: "information_technology", x: 311.5, y: 89.5 },
  { key: "humanities", x: 446, y: 145 },
  { key: "economics", x: 501.5, y: 279.5 },
  { key: "technical", x: 446, y: 413.5 },
  { key: "arts_aesthetics", x: 311.5, y: 469.5 },
  { key: "natural_sciences", x: 177.5, y: 413.5 },
  { key: "defense_sports", x: 122, y: 279.5 },
  { key: "physics_math", x: 177.5, y: 145 },
];

/**
 * Баллы профилей лежат в кружках растровой диаграммы: в текстовом слое PDF их нет.
 * Сначала читается напечатанная цифра по координатам оси. Если цифра неоднозначна,
 * остаётся замер радиуса, и только когда он сам не упирается в кружок.
 * Ось без уверенного числа остаётся пустой.
 */
export function readLearningProfiles(images: PdfImage[]): RadarRead {
  const charts = images.filter((image) => image.width === WIDTH && image.height === HEIGHT && darkRatio(image) > 0.4);
  if (charts.length !== 1) return { reliable: false, scores: {} };
  const chart = charts[0]!;
  const aligned = alignBadges(findBadges(chart));
  const scores: Partial<Record<LearningProfileKey, number>> = {};
  const badges = TEMPLATE.map((point) => ({ point, badge: locateBadge(chart, point.x, point.y) }));
  // Every ring must be present in its own template window. A missing or
  // shifted ring can mean that the axis-to-score assignment is unreliable.
  const shifts = badges.flatMap(({ point, badge }) => badge ? [{ x: badge.cx - point.x, y: badge.cy - point.y }] : []);
  const shiftX = median(shifts.map(({ x }) => x));
  const shiftY = median(shifts.map(({ y }) => y));
  const axesConfirmed = shifts.length === TEMPLATE.length && shifts.every(({ x, y }) =>
    Math.abs(x - shiftX) <= 4 && Math.abs(y - shiftY) <= 4);
  if (!axesConfirmed) return { reliable: false, scores };
  const needsReading: typeof badges = [];
  for (const entry of badges) {
    const { point, badge } = entry;
    const printed = badge ? readPrintedScore(chart, badge) : null;
    const measured = printed == null && aligned && badge &&
      badgeGlyphs(chart, badge.cx, badge.cy, badge.kind, 0).some(({ h }) => h >= 7)
      ? measureAligned(chart, aligned, point) : null;
    const score = printed ?? measured;
    if (score != null) {
      scores[point.key] = score;
    } else {
      needsReading.push(entry);
    }
  }

  if (needsReading.length === 1) {
    const { point, badge } = needsReading[0]!;
    const reread = badge ? rereadPrintedScore(chart, badge) : null;
    if (reread != null) {
      scores[point.key] = reread;
    } else {
      return { reliable: false, scores, unreadAxis: point.key };
    }
  }
  return { reliable: Object.keys(scores).length === RADAR_AXIS_ORDER.length, scores };
}

function measureAligned(
  chart: PdfImage,
  aligned: NonNullable<ReturnType<typeof alignBadges>>,
  point: (typeof TEMPLATE)[number],
): number | null {
  const target = { x: point.x + aligned.shiftX, y: point.y + aligned.shiftY };
  const theta = Math.atan2(target.y - aligned.centerY, target.x - aligned.centerX);
  const stop = aligned.matched.get(point.key) ?? target;
  return measureAxis(chart, aligned.centerX, aligned.centerY, theta, stop, aligned.orbit);
}

/** Усреднённый шрифт кружков виджета 624×560. Это форма цифры, не балл эталона. */
const DIGIT_TEMPLATES: Array<{ digit: number; rows: string[] }> = [
  { digit: 1, rows: ["..######", "########", "########", "....####", "....####", "....####", "....####", "....####", "....####", "....###."] },
  { digit: 2, rows: [".######.", "########", "###..###", ".....###", "....###.", "...####.", "..####..", ".####...", "########", "#######."] },
  { digit: 3, rows: [".######.", "#######.", "###..###", ".....##.", "...###..", "...####.", ".....###", "###..###", "#######.", ".#####.."] },
  { digit: 4, rows: ["...####.", "...####.", "..#####.", ".######.", ".######.", "###.###.", "########", "########", "....####", "....###."] },
  { digit: 5, rows: ["########", "#######.", "###.....", "######..", "#######.", ".##..###", ".....###", "###..###", "#######.", ".#####.."] },
  { digit: 6, rows: ["..#####.", ".#######", "###..###", "######..", "#######.", "###..###", "###..###", "###..###", ".######.", "..####.."] },
  { digit: 7, rows: ["########", "########", "....###.", "....###.", "...###..", "...###..", "..###...", "..###...", ".###....", ".###...."] },
  { digit: 8, rows: ["..#####.", ".###.###", ".##..###", ".###.###", "..#####.", ".#######", "###..###", "###...##", ".######.", "..####.."] },
  { digit: 9, rows: [".######.", ".#######", "###..###", "###..###", "####.###", ".#######", "...#..##", "###..###", ".######.", "..####.."] },
];

type LocatedBadge = { cx: number; cy: number; kind: "blue" | "gray" };

function rereadPrintedScore(chart: PdfImage, badge: LocatedBadge): number | null {
  // The PDF embeds a raster. Try different local contrast thresholds on
  // this crop and accept only a repeated clear result with no disagreement.
  const reads = [-24, -12, 12, 24].flatMap((offset) => {
    const result = readPrintedScore(chart, badge, offset, 0.05);
    return result == null ? [] : [result];
  });
  return reads.length >= 2 && reads.every((result) => result === reads[0]) ? reads[0]! : null;
}

function readPrintedScore(chart: PdfImage, badge: LocatedBadge, contrastOffset = 0, margin = 0.02): number | null {
  const glyphs = badgeGlyphs(chart, badge.cx, badge.cy, badge.kind, contrastOffset);
  const digits: number[] = [];
  for (const glyph of glyphs) {
    if (glyph.h <= 4 && glyph.w <= 4) continue;
    if (glyph.h < 7) return null;
    const digit = classifyDigit(glyph.rows, margin);
    if (digit == null) return null;
    digits.push(digit);
  }
  if (digits.length === 1) return digits[0]! >= 1 && digits[0]! <= 10 ? digits[0]! : null;
  if (digits.length !== 2) return null;
  const value = Math.round((digits[0]! + digits[1]! / 10) * 10) / 10;
  return value >= 1 && value <= 10 ? value : null;
}

function locateBadge(chart: PdfImage, templateX: number, templateY: number): LocatedBadge | null {
  let bestScore = -1;
  let found: LocatedBadge | null = null;
  for (let dy = -8; dy <= 8; dy += 1) {
    for (let dx = -8; dx <= 8; dx += 1) {
      const cx = Math.round(templateX + dx);
      const cy = Math.round(templateY + dy);
      let blue = 0;
      let light = 0;
      for (let step = 0; step < 24; step += 1) {
        const angle = (step / 24) * Math.PI * 2;
        const pixel = at(chart, Math.round(cx + Math.cos(angle) * 14), Math.round(cy + Math.sin(angle) * 14));
        if (!pixel) continue;
        if (pixel[2] > 200 && pixel[0] < 180 && pixel[2] > pixel[0] + 35) blue += 1;
        else if (luminance(pixel) > 190) light += 1;
      }
      const score = Math.max(blue, light);
      if (score > bestScore) {
        bestScore = score;
        found = { cx, cy, kind: blue >= light && blue >= 12 ? "blue" : "gray" };
      }
    }
  }
  return bestScore >= 18 ? found : null;
}

function badgeGlyphs(chart: PdfImage, cx: number, cy: number, kind: "blue" | "gray", contrastOffset: number): Array<{ w: number; h: number; rows: string[] }> {
  const radius = 13;
  const ink: Array<{ x: number; y: number }> = [];
  for (let y = -radius; y <= radius; y += 1) {
    for (let x = -radius; x <= radius; x += 1) {
      if (x * x + y * y > radius * radius) continue;
      const pixel = at(chart, cx + x, cy + y);
      if (!pixel) continue;
      const on = kind === "blue" ? luminance(pixel) > 205 + contrastOffset : luminance(pixel) < 175 + contrastOffset;
      if (on) ink.push({ x, y });
    }
  }
  const vx = TEMPLATE_CENTER.x - cx;
  const vy = TEMPLATE_CENTER.y - cy;
  const length = Math.hypot(vx, vy) || 1;
  return connected(ink)
    .filter((component) => component.length >= 6)
    .filter((component) => {
      const touchesRim = component.some((point) => Math.hypot(point.x, point.y) > 11.5);
      if (!touchesRim) return true;
      const inward = component.filter((point) => (point.x * vx + point.y * vy) / length > 8);
      return inward.length < component.length * 0.7;
    })
    .sort((a, b) => Math.min(...a.map((point) => point.x)) - Math.min(...b.map((point) => point.x)))
    .map(raster);
}

function classifyDigit(rows: string[], margin: number): number | null {
  const grid = normalizeGlyph(rows);
  const byDigit = new Map<number, number>();
  for (const template of DIGIT_TEMPLATES) {
    const score = dice(grid, template.rows.map((row) => [...row].map((cell) => (cell === "#" ? 1 : 0))));
    byDigit.set(template.digit, Math.max(byDigit.get(template.digit) ?? 0, score));
  }
  const ranked = [...byDigit.entries()].sort((a, b) => b[1] - a[1]);
  const best = ranked[0];
  const second = ranked[1];
  if (!best || !second) return null;
  if (best[1] < 0.84 || best[1] - second[1] < margin) return null;
  return best[0];
}

function normalizeGlyph(rows: string[], height = 10, width = 8): number[][] {
  const sourceH = rows.length;
  const sourceW = rows[0]?.length ?? 0;
  const grid = Array.from({ length: height }, () => Array(width).fill(0));
  if (!sourceH || !sourceW) return grid;
  for (let gy = 0; gy < height; gy += 1) {
    const y0 = (gy * sourceH) / height;
    const y1 = ((gy + 1) * sourceH) / height;
    for (let gx = 0; gx < width; gx += 1) {
      const x0 = (gx * sourceW) / width;
      const x1 = ((gx + 1) * sourceW) / width;
      let on = 0;
      let total = 0;
      for (let y = Math.floor(y0); y < Math.ceil(y1); y += 1) {
        for (let x = Math.floor(x0); x < Math.ceil(x1); x += 1) {
          total += 1;
          if (rows[Math.min(y, sourceH - 1)]?.[Math.min(x, sourceW - 1)] === "#") on += 1;
        }
      }
      grid[gy]![gx] = on / total >= 0.35 ? 1 : 0;
    }
  }
  return grid;
}

function dice(left: number[][], right: number[][]): number {
  let intersection = 0;
  let leftCount = 0;
  let rightCount = 0;
  for (let y = 0; y < left.length; y += 1) {
    for (let x = 0; x < (left[0]?.length ?? 0); x += 1) {
      const a = left[y]?.[x] ?? 0;
      const b = right[y]?.[x] ?? 0;
      leftCount += a;
      rightCount += b;
      if (a && b) intersection += 1;
    }
  }
  return (2 * intersection) / (leftCount + rightCount || 1);
}

function connected(points: Array<{ x: number; y: number }>): Array<Array<{ x: number; y: number }>> {
  const key = (point: { x: number; y: number }) => `${point.x},${point.y}`;
  const present = new Set(points.map(key));
  const seen = new Set<string>();
  const groups: Array<Array<{ x: number; y: number }>> = [];
  for (const point of points) {
    if (seen.has(key(point))) continue;
    const stack = [point];
    seen.add(key(point));
    const group: Array<{ x: number; y: number }> = [];
    while (stack.length) {
      const current = stack.pop()!;
      group.push(current);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
        const next = { x: current.x + dx, y: current.y + dy };
        const id = key(next);
        if (!present.has(id) || seen.has(id)) continue;
        seen.add(id);
        stack.push(next);
      }
    }
    groups.push(group);
  }
  return groups;
}

function raster(points: Array<{ x: number; y: number }>): { w: number; h: number; rows: string[] } {
  const minX = Math.min(...points.map((point) => point.x));
  const maxX = Math.max(...points.map((point) => point.x));
  const minY = Math.min(...points.map((point) => point.y));
  const maxY = Math.max(...points.map((point) => point.y));
  const present = new Set(points.map((point) => `${point.x},${point.y}`));
  const rows: string[] = [];
  for (let y = minY; y <= maxY; y += 1) {
    let row = "";
    for (let x = minX; x <= maxX; x += 1) row += present.has(`${x},${y}`) ? "#" : ".";
    rows.push(row);
  }
  return { w: maxX - minX + 1, h: maxY - minY + 1, rows };
}

function luminance(pixel: [number, number, number]): number {
  return pixel[0] * 0.3 + pixel[1] * 0.59 + pixel[2] * 0.11;
}

function alignBadges(badges: Badge[]): {
  centerX: number;
  centerY: number;
  orbit: number;
  shiftX: number;
  shiftY: number;
  matched: Map<LearningProfileKey, Badge>;
} | null {
  const used = new Set<number>();
  const pairs: Array<{ dx: number; dy: number }> = [];
  const matched = new Map<LearningProfileKey, Badge>();
  for (const badge of badges) {
    let best = -1;
    let bestDistance = 14;
    TEMPLATE.forEach((point, index) => {
      if (used.has(index)) return;
      const distance = Math.hypot(badge.x - point.x, badge.y - point.y);
      if (distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    if (best < 0) return null;
    used.add(best);
    const point = TEMPLATE[best]!;
    matched.set(point.key, badge);
    pairs.push({ dx: badge.x - point.x, dy: badge.y - point.y });
  }
  if (pairs.length < 6) return null;
  const shiftX = average(pairs.map((pair) => pair.dx));
  const shiftY = average(pairs.map((pair) => pair.dy));
  const centerX = TEMPLATE_CENTER.x + shiftX;
  const centerY = TEMPLATE_CENTER.y + shiftY;
  const orbit = median(TEMPLATE.map((point) => Math.hypot(point.x + shiftX - centerX, point.y + shiftY - centerY)));
  if (orbit < 160 || orbit > 220) return null;
  return { centerX, centerY, orbit, shiftX, shiftY, matched };
}

type Badge = { x: number; y: number };

function findBadges(image: PdfImage): Badge[] {
  const blue = mask(image, (r, g, b) => b > 230 && g > 130 && g < 200 && r < 140);
  const gray = erode(mask(image, (r, g, b) => r > 175 && g > 175 && b > 175 && Math.abs(r - g) < 30 && Math.abs(r - b) < 45), 3);
  const badges: Badge[] = [];
  for (const component of components(blue)) {
    if (component.area > 800 && component.area < 1800 && component.span < 48) {
      badges.push({ x: component.x, y: component.y });
    }
  }
  for (const component of components(gray)) {
    if (component.area >= 400 && component.span <= 42) badges.push({ x: component.x, y: component.y });
  }
  return dedupe(badges);
}

function measureAxis(
  image: PdfImage,
  centerX: number,
  centerY: number,
  theta: number,
  badge: Badge | null,
  orbit: number,
): number | null {
  const dx = Math.cos(theta);
  const dy = Math.sin(theta);
  const limit = orbit - 8;
  let last = 0;
  let gap = 0;
  let seen = false;
  for (let distance = 4; distance < limit; distance += 1) {
    const x = Math.round(centerX + dx * distance);
    const y = Math.round(centerY + dy * distance);
    if (badge && Math.hypot(x - badge.x, y - badge.y) < 16) return null;
    if (blueFill(image, x, y)) {
      seen = true;
      last = distance;
      gap = 0;
    } else if (seen) {
      gap += 1;
      if (gap > 4) break;
    }
  }
  const raw = seen ? ((last - 0.75) / orbit) * 10 : null;
  if (!seen || !raw || last < 20) return null;
  const tenth = Math.round(raw * 10) / 10;
  if (tenth < 1 || tenth > 10) return null;
  if (Math.abs(raw - tenth) > 0.045) return null;
  return tenth;
}

function blueFill(image: PdfImage, x: number, y: number): boolean {
  let hits = 0;
  let seen = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const pixel = at(image, x + dx, y + dy);
      if (!pixel) continue;
      seen += 1;
      if (pixel[2] > 150 && pixel[2] > pixel[0] + 30 && pixel[1] > 70) hits += 1;
    }
  }
  return seen > 0 && hits / seen > 0.45;
}

function darkRatio(image: PdfImage): number {
  let dark = 0;
  const pixels = image.width * image.height;
  for (let index = 0; index < pixels; index += 40) {
    if ((image.rgba[index * 4] ?? 255) < 30) dark += 1;
  }
  return dark / Math.ceil(pixels / 40);
}

function mask(image: PdfImage, test: (r: number, g: number, b: number) => boolean): Uint8Array {
  const out = new Uint8Array(image.width * image.height);
  for (let index = 0; index < out.length; index += 1) {
    const offset = index * 4;
    if (test(image.rgba[offset] ?? 0, image.rgba[offset + 1] ?? 0, image.rgba[offset + 2] ?? 0)) out[index] = 1;
  }
  return out;
}

function erode(source: Uint8Array, times: number): Uint8Array {
  let current = source;
  for (let step = 0; step < times; step += 1) {
    const next = new Uint8Array(current.length);
    for (let y = 1; y < HEIGHT - 1; y += 1) {
      for (let x = 1; x < WIDTH - 1; x += 1) {
        let keep = 1;
        for (let dy = -1; dy <= 1 && keep; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (!current[(y + dy) * WIDTH + (x + dx)]) {
              keep = 0;
              break;
            }
          }
        }
        next[y * WIDTH + x] = keep;
      }
    }
    current = next;
  }
  return current;
}

type Component = { area: number; x: number; y: number; span: number };

function components(source: Uint8Array): Component[] {
  const seen = new Uint8Array(source.length);
  const found: Component[] = [];
  for (let start = 0; start < source.length; start += 1) {
    if (!source[start] || seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    let area = 0;
    let sumX = 0;
    let sumY = 0;
    let minX = WIDTH;
    let maxX = 0;
    let minY = HEIGHT;
    let maxY = 0;
    while (stack.length) {
      const index = stack.pop()!;
      const x = index % WIDTH;
      const y = Math.floor(index / WIDTH);
      area += 1;
      sumX += x;
      sumY += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      const neighbors = [index - 1, index + 1, index - WIDTH, index + WIDTH];
      for (const next of neighbors) {
        if (next < 0 || next >= source.length || seen[next] || !source[next]) continue;
        if (Math.abs((next % WIDTH) - x) > 1) continue;
        seen[next] = 1;
        stack.push(next);
      }
    }
    found.push({ area, x: sumX / area, y: sumY / area, span: Math.max(maxX - minX, maxY - minY) });
  }
  return found;
}

function at(image: PdfImage, x: number, y: number): [number, number, number] | null {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return null;
  const offset = (y * image.width + x) * 4;
  return [image.rgba[offset] ?? 0, image.rgba[offset + 1] ?? 0, image.rgba[offset + 2] ?? 0];
}

function dedupe(badges: Badge[]): Badge[] {
  const kept: Badge[] = [];
  for (const badge of badges) {
    if (kept.some((item) => Math.hypot(item.x - badge.x, item.y - badge.y) < 30)) continue;
    kept.push(badge);
  }
  return kept;
}

function average(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}
