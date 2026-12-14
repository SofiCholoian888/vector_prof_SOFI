import { publicWebsite } from "./opportunity-catalog";

// Keep the signed Freeze source intact and correct verified organizer links at presentation time.
const verifiedOrganizerLinks = new Map([
  ["zoon.ru/ekb/trainings/shkola_programmirovaniya_i_robototehniki_real-it_v_pervouralske", "https://psk.it-schools.org/"],
  ["zoon.ru/ekb/kids/tehnoshkola_dumaj_kak_inzhener_v_pervouralske", "https://technoshkola.ru/"],
]);
const sourceForDifferentActivity =
  "xn--66-kmc.xn--80aafey1amqq.xn--d1acj3b/program/84797-zanimatelnaya-ekologiya-ekologicheskoe-kraevedenie";

export function primaryActivityWebsite(source: unknown): string | undefined {
  if (typeof source !== "string") return;
  const website = publicWebsite(source);
  if (!website?.startsWith("https://")) return;
  const url = new URL(website);
  const key = `${url.hostname}${url.pathname.replace(/\/$/, "")}`;
  if (key === sourceForDifferentActivity) return;
  return verifiedOrganizerLinks.get(key) ?? website;
}
