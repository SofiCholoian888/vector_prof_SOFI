#!/usr/bin/env node
/**
 * FE-09: пересобрать `lib/image-sizes.ts` — натуральные размеры PNG-ассетов,
 * которые подставляются динамически (профессии и маскоты).
 *
 * Запуск: npm run images:sizes
 */
import fs from "node:fs";
import path from "node:path";

const roots = [
  "public/assets/professions",
  "public/assets/mascots/snegurochka",
  "public/assets/mascots/leshii",
];

function pngSize(file) {
  const handle = fs.openSync(file, "r");
  const buffer = Buffer.alloc(24);
  try {
    fs.readSync(handle, buffer, 0, 24, 0);
  } finally {
    fs.closeSync(handle);
  }
  if (buffer.subarray(1, 4).toString("latin1") !== "PNG") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

const sizes = {};
for (const root of roots) {
  if (!fs.existsSync(root)) continue;
  for (const name of fs.readdirSync(root).sort()) {
    if (!name.toLowerCase().endsWith(".png")) continue;
    const size = pngSize(path.join(root, name));
    if (!size) continue;
    sizes["/" + path.posix.join(root.replace(/^public\//, ""), name)] = size;
  }
}

const entries = Object.keys(sizes)
  .sort()
  .map((key) => `  ${JSON.stringify(key)}: { width: ${sizes[key].width}, height: ${sizes[key].height} },`)
  .join("\n");

const output = `/**
 * FE-09: натуральные размеры ассетов для next/image.
 *
 * Динамические картинки (иллюстрации профессий, маскоты) нельзя описать
 * статическими width/height в JSX, а без них next/image не может построить
 * srcset и убрать сдвиг макета (CLS). Размеры сняты из заголовков PNG.
 * Файл генерируется скриптом \`npm run images:sizes\`.
 */
export type ImageSize = { width: number; height: number };

export const IMAGE_SIZES: Record<string, ImageSize> = {
${entries}
};

export function imageSize(src: string): ImageSize {
  const known = IMAGE_SIZES[src];
  if (known) return known;
  // Неизвестный ассет: не ломаем вёрстку, отдаём квадрат по умолчанию.
  return { width: 512, height: 512 };
}
`;

fs.writeFileSync("lib/image-sizes.ts", output);
console.log(`lib/image-sizes.ts: ${Object.keys(sizes).length} ассетов`);
