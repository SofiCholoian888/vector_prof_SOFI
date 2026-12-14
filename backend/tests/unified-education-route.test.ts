import assert from "node:assert/strict";
import test from "node:test";
import { projectUnifiedRoute, readUnifiedRoute, decorateUnifiedRoute, removeUnifiedItemSchema, progressFor, updateUnifiedProgressSchema } from "../lib/unified-education-route.ts";

const SESSION = "11111111-1111-4111-8111-111111111111";
function row(profession_key:string,saved_ids:string[],version=1) {
  return {profession_key,saved_ids,version,completed:[],updated_at:"2026-12-08T09:00:00.000Z"};
}

test("the canonical plan deduplicates program aliases while preserving sources", async () => {
  const data = [
    row("prof_001",["program:prog_001"],2),
    row("prof_002",["trial_002","prog_001","step_001"],3),
    row("prof_003",["trial_9999"],4),
  ];
  const result = await readUnifiedRoute(async (sql,params)=>{
    assert.match(sql,/JOIN personal_routes member ON member\.plan_id = plan\.id/);
    assert.match(sql,/viewer\.account_id IS NOT DISTINCT FROM \$2::uuid/);
    assert.deepEqual(params,[SESSION,null]);
    return {rows:data};
  },SESSION);
  assert.equal(result.length,4);
  assert.deepEqual(result.find(item=>item.key==="program:prog_001")?.sources,[
    {professionKey:"prof_001",savedId:"program:prog_001",version:2},
    {professionKey:"prof_002",savedId:"prog_001",version:3},
  ]);
  assert.equal(result.find(item=>item.key==="trial:trial_002")?.sources[0].professionKey,"prof_002");
  assert.ok(result.some(item=>item.id==="trial_9999"),"historical ID must not disappear");
  assert.deepEqual(projectUnifiedRoute([]),[]);
  assert.deepEqual(projectUnifiedRoute([row("prof_001",["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"])]).map(item=>item.kind),["unknown"]);
});

test("catalog titles survive recommendation regeneration and unavailable items reveal no titles",()=>{
  const items=projectUnifiedRoute([row("prof_005",["step_001","program:prog_024","trial_9999","step_999"])]);
  const senior=decorateUnifiedRoute(items,10);
  assert.ok(senior.find(x=>x.id==="step_001")?.title);
  assert.equal(senior.find(x=>x.id==="step_999")?.title,null);
  assert.equal(senior.find(x=>x.id==="trial_9999")?.title,null);
  assert.ok(decorateUnifiedRoute(items,5).every(x=>x.title===null));
  assert.ok(decorateUnifiedRoute(items,null).every(x=>x.title===null));
  const candidate=items[0];
  assert.ok(removeUnifiedItemSchema.safeParse({key:candidate.key,sources:candidate.sources}).success);
  assert.equal(removeUnifiedItemSchema.safeParse({key:candidate.key,sources:[...candidate.sources,...candidate.sources]}).success,false);
});

test("progress accepts only the SA-04 statuses and reflection codes",()=>{
  const item=projectUnifiedRoute([row("prof_005",["step_001"])])[0];
  const base={key:item.key,sources:item.sources};
  for(const status of ["planned","in_progress","done","skipped"])assert.ok(updateUnifiedProgressSchema.safeParse({...base,progress:{status,reflection:null}}).success);
  assert.equal(updateUnifiedProgressSchema.safeParse({...base,progress:{status:"completed",reflection:null}}).success,false);
  assert.equal(updateUnifiedProgressSchema.safeParse({...base,progress:{status:"done",reflection:"free text"}}).success,false);
  assert.deepEqual(progressFor(item.key,{}),{status:"planned",reflection:null,completedAt:null,updatedAt:null});
  const stored={status:"done",reflection:"useful",completedAt:"2026-12-08T09:00:00Z",updatedAt:"2026-12-08T09:00:00Z"};
  assert.deepEqual(progressFor(item.key,{[item.key]:stored}),stored);
  assert.equal(progressFor("other", {[item.key]:stored}).status,"planned");
});

test("junior plans recover saved catalog activities without revealing older-tier content",()=>{
  const items=projectUnifiedRoute([
    row("none",["trial_005","trial_102","trial_9999"]),
    row("prof_005",["trial_001"]),
  ]);
  const grade2=decorateUnifiedRoute(items,2);
  assert.match(grade2.find(item=>item.id==="trial_005")?.title??"",/Человек и природа/);
  assert.match(grade2.find(item=>item.id==="trial_102")?.title??"",/Замечательные животные/);
  assert.equal(grade2.find(item=>item.id==="trial_001")?.title,null);
  assert.equal(grade2.find(item=>item.id==="trial_9999")?.title,null);
  assert.equal(decorateUnifiedRoute(items,5).find(item=>item.id==="trial_102")?.title,null);
});
