import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, openSync, readSync, closeSync } from "node:fs";
import { PROFESSION_IMAGES, professionImage } from "../lib/profession-images.ts";

const catalog = JSON.parse(readFileSync(new URL("../backend/data/export/navigator.json", import.meta.url), "utf8"));
const directory = new URL("../public/assets/professions2.0/", import.meta.url);
test("AN-06: 152 unique catalog IDs, titles and PNG files", () => {
  const actual = readdirSync(directory).filter(name => name.endsWith(".png")).sort();
  const expected = Object.values(PROFESSION_IMAGES).map(image => image.file).sort();
  assert.equal(catalog.professions.length, 152);
  assert.equal(Object.keys(PROFESSION_IMAGES).length, 152);
  assert.equal(new Set(expected).size, 152);
  assert.deepEqual(actual, expected);
  for (const {profession_id: id, name} of catalog.professions) {
    const image = PROFESSION_IMAGES[id];
    assert.ok(image, id);
    assert.equal(image.title, name);
    assert.ok(image.file.startsWith(id + "_"));
    const url = "/assets/professions2.0/" + encodeURIComponent(image.file);
    assert.equal(professionImage(name, id), url);
    assert.equal(professionImage(name, undefined, id), url);
    assert.equal(professionImage(name), url);
    const fd = openSync(new URL(encodeURIComponent(image.file), directory), "r");
    const buffer = Buffer.alloc(24);
    try { assert.equal(readSync(fd, buffer, 0, 24, 0), 24); } finally { closeSync(fd); }
    assert.equal(buffer.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.ok(buffer.readUInt32BE(16) > 0 && buffer.readUInt32BE(20) > 0);
  }
});
test("canonical ID takes precedence; unknown professions do not get arbitrary images", () => {
  assert.equal(professionImage("changed display title", "prof_003"), professionImage("Оператор станков с ЧПУ"));
  assert.equal(professionImage("Инженер-механик", "prof_999"), null);
  assert.equal(professionImage("Unknown", undefined, "a-uuid"), null);
  assert.equal(professionImage("Инженер-механик", undefined, "a-uuid"), professionImage("Инженер-механик"));
  assert.equal(professionImage(undefined), null);
});
test("both recommendation cards and the profession detail page resolve catalog IDs", () => {
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.ok(page.includes("professionImage(name,h.catalogProfessionId,h.professionId)"));
  assert.ok(page.includes("professionImage(hypothesis?.title,hypothesis?.catalogProfessionId,hypothesis?.professionId)"));
});
