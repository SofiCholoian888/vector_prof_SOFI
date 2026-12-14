import assert from "node:assert/strict";
import test from "node:test";
import { primaryActivityWebsite } from "../lib/primary-activity-access.ts";

test("junior activities use confirmed organizers and omit a link to a different course", () => {
  assert.equal(primaryActivityWebsite("https://konkurs-chip.ru/"), "https://konkurs-chip.ru/");
  assert.equal(primaryActivityWebsite("https://schoolkaleidoscope.com/course/zamechatelnye-zhivotnye/"), "https://schoolkaleidoscope.com/course/zamechatelnye-zhivotnye/");
  assert.equal(primaryActivityWebsite("https://irs.academy/kurs_po_detskomu_bloggingu"), "https://irs.academy/kurs_po_detskomu_bloggingu");
  assert.equal(primaryActivityWebsite("https://zoon.ru/ekb/trainings/shkola_programmirovaniya_i_robototehniki_real-it_v_pervouralske/"), "https://psk.it-schools.org/");
  assert.equal(primaryActivityWebsite("https://zoon.ru/ekb/kids/tehnoshkola_dumaj_kak_inzhener_v_pervouralske/"), "https://technoshkola.ru/");
  assert.equal(primaryActivityWebsite("https://xn--66-kmc.xn--80aafey1amqq.xn--d1acj3b/program/84797-zanimatelnaya-ekologiya-ekologicheskoe-kraevedenie"), undefined);
  assert.equal(primaryActivityWebsite("https://name:password@konkurs-chip.ru/"), undefined);
  assert.equal(primaryActivityWebsite(null), undefined);
});
