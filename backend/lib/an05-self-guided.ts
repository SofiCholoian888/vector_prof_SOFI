import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { SelfGuidedStep } from "./self-guided-steps.ts";

export type An05SelfGuidedStep = SelfGuidedStep & {
  publication_allowed: boolean;
  review_status: string | null;
  age_min_grade: number | null;
  age_max_grade: number | null;
};

const CANDIDATE_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docs/source/an05/iteration-5.1/candidate-overlay.json");
const REVIEW_PATCH_PATH=path.join(path.dirname(CANDIDATE_PATH),"reviewed-patch.json");
const digest=(bytes:string|Buffer)=>createHash("sha256").update(typeof bytes==="string"?bytes.replace(/\r\n?/g,"\n"):bytes.toString("utf8").replace(/\r\n?/g,"\n")).digest("hex");

// Preserve original Excel-derived overlay; apply only the two reviewed instruction texts.
export function applyAn05ReviewPatch(raw:string,patchRaw:string):string {
  const patch=JSON.parse(patchRaw) as {base_overlay_sha256:string;reviewed_overlay_sha256:string;publication_allowed:boolean;methodology_pending:boolean;practical_not_run:boolean;changes:Array<Record<string,unknown>>};
  if(patch.publication_allowed!==false||patch.methodology_pending!==true||patch.practical_not_run!==true||digest(raw)!==patch.base_overlay_sha256||patch.changes.length!==1)throw new Error("Invalid AN-05 review patch");
  const change=patch.changes[0];
  if(Object.keys(change).sort().join(",")!=="grade_5_8_task,grade_9_11_task,profession_id,step_id"||change.step_id!=="step_029"||change.profession_id!=="prof_127")throw new Error("Invalid AN-05 review patch scope");
  const overlay=JSON.parse(raw) as {self_guided_steps:Array<Record<string,unknown>>};
  const target=overlay.self_guided_steps.find(row=>row.step_id===change.step_id&&row.profession_id===change.profession_id);
  if(!target||target.publication_allowed!==false)throw new Error("AN-05 review patch target missing");
  for(const field of ["grade_5_8_task","grade_9_11_task"]){if(typeof change[field]!=="string"||!String(change[field]).trim())throw new Error("Invalid AN-05 instruction");target[field]=change[field];}
  const reviewed=JSON.stringify(overlay,null,2)+"\n";
  if(digest(reviewed)!==patch.reviewed_overlay_sha256)throw new Error("AN-05 reviewed overlay hash mismatch");
  return reviewed;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function grade(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function loadAn05Steps(): Map<string, An05SelfGuidedStep> {
  const byId = new Map<string, An05SelfGuidedStep>();
  if (!existsSync(CANDIDATE_PATH)) return byId;
  const raw=readFileSync(CANDIDATE_PATH,"utf8");
  const reviewed=applyAn05ReviewPatch(raw,readFileSync(REVIEW_PATCH_PATH,"utf8"));
  const parsed = JSON.parse(reviewed) as { self_guided_steps?: unknown };
  const steps = Array.isArray(parsed.self_guided_steps) ? parsed.self_guided_steps : [];
  for (const item of steps) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const stepId = text(row.step_id)?.toLowerCase();
    const title = text(row.title);
    const grade58 = text(row.grade_5_8_task);
    const grade911 = text(row.grade_9_11_task);
    if (!stepId || !title || !grade58 || !grade911) continue;
    if (row.publication_allowed !== false) throw new Error("Unapproved AN-05 candidate publication flag");
    if (byId.has(stepId)) throw new Error("Duplicate AN-05 candidate step");
    byId.set(stepId, {
      step_id: stepId,
      title,
      profession_id: text(row.profession_id) ?? "",
      profession_name: text(row.profession_name) ?? "",
      grade_5_8_task: grade58,
      grade_9_11_task: grade911,
      result_artifact: text(row.result_artifact) ?? "",
      materials: text(row.materials) ?? "",
      safety_rule: text(row.safety_rule) ?? "",
      content_origin: text(row.content_origin) ?? "",
      verified_educational_resource_url: text(row.verified_educational_resource_url),
      related_existing_trial_id: text(row.related_existing_trial_id),
      existing_trial_connection: text(row.existing_trial_connection) ?? "",
      publication_allowed: false,
      review_status: text(row.review_status),
      age_min_grade: grade(row.age_min_grade),
      age_max_grade: grade(row.age_max_grade),
    });
  }
  if (byId.size !== 152) throw new Error("AN-05 Iteration 5.1 candidate must have 152 steps");
  return byId;
}

let cached: Map<string, An05SelfGuidedStep> | null = null;

export function an05SelfGuidedCatalog(): Map<string, An05SelfGuidedStep> {
  if (!cached) cached = loadAn05Steps();
  return cached;
}

export function findAn05SelfGuidedStep(stepId: string): An05SelfGuidedStep | null {
  return an05SelfGuidedCatalog().get(stepId.toLowerCase()) ?? null;
}
