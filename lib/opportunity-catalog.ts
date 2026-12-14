import { catalogPrograms } from "./catalog-program-types";

export type OpportunityCategory = "trials" | "clubs" | "universities" | "programs";

export type OpportunityProgram = {
  id?: string;
  program_id?: string;
  programId?: string;
  title?: string;
  name?: string;
  org_type?: string;
  organizationType?: string;
  organizationName?: string;
  organization?: string | { name?: string; website?: string; org_type?: string; orgType?: string };
  website?: string;
};

const programsById = new Map<string, (typeof catalogPrograms)[number]>(catalogPrograms.map(item => [item.id, item]));

export function organizationName(program: OpportunityProgram): string {
  return (typeof program.organization === "string" ? program.organization : program.organization?.name)
    || program.organizationName || "";
}

export function programKey(program: OpportunityProgram, professionId?: string): string {
  const organization = typeof program.organization === "string" ? program.organization : program.organization?.name;
  return "program:" + (program.id || program.program_id || program.programId || [professionId, program.title, organization].join(":"));
}

export function programCategory(program: OpportunityProgram): Exclude<OpportunityCategory, "trials"> {
  const id = program.program_id || program.programId || program.id || "";
  const title = (program.title || program.name || "").trim().toLowerCase();
  const name = organizationName(program).toLowerCase();
  const details = typeof program.organization === "object" ? program.organization : undefined;
  const entry = programsById.get(id) || (title ? catalogPrograms.find(item =>
    item.title.toLowerCase() === title && (!name || item.organization.toLowerCase() === name),
  ) : undefined);
  const type = (details?.org_type || details?.orgType || program.org_type || program.organizationType || entry?.orgType || "").toLowerCase();

  if (/вуз|колледж|техникум|университет|институт/.test(type)) return "universities";
  if (/школ|центр|технопарк|клуб|доп\. образования|онлайн-платформа|лагерь|образовательный проект/.test(type)) return "clubs";
  return "programs";
}

export function publicWebsite(value?: string): string | undefined {
  const link = value?.trim();
  if (!link) return;
  try {
    const url = new URL(/^[\w-]+(?:\.[\w-]+)+(?:\/[^\s]*)?$/.test(link) ? `https://${link}` : link);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) return url.href;
  } catch { /* Ссылка отсутствует или в каталоге сохранён неполный адрес. */ }
}

export function programWebsite(program: OpportunityProgram): string | undefined {
  const organization = typeof program.organization === "object" ? program.organization : undefined;
  return publicWebsite(program.website || organization?.website);
}
