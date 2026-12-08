#!/usr/bin/env node
/**
 * FE-09: пересобрать `lib/image-sizes.ts` для маскотов и сюжетных иллюстраций.
 *
 * Запуск: npm run images:sizes
 */
import fs from "node:fs";
import path from "node:path";
import imageSizePackage from "next/dist/compiled/image-size/index.js";

const { imageSize } = imageSizePackage;

const roots = [
  "public/assets/mascots/snegurochka",
  "public/assets/mascots/leshii",
  "public/assets/vector-stories",
];

const sizes = {};
for (const root of roots) {
  if (!fs.existsSync(root)) continue;
  for (const name of fs.readdirSync(root).sort()) {
    if (!/\.(png|webp)$/i.test(name)) continue;
    const { width, height } = imageSize(fs.readFileSync(path.join(root, name)));
    sizes["/" + path.posix.join(root.replace(/^public\//, ""), name)] = { width, height };
  }
}

const entries = Object.keys(sizes)
  .sort()
  .map((key) => `  ${JSON.stringify(key)}: { width: ${sizes[key].width}, height: ${sizes[key].height} },`)
  .join("\n");

const output = `/**
 * FE-09: натуральные размеры ассетов для next/image.
 *
 * Размеры маскотов и сюжетных WebP взяты из заголовков файлов.
 * Портреты каталога используют next/image fill с размерами контейнера.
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
