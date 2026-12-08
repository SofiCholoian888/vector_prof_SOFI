import assert from "node:assert/strict";
import test from "node:test";
import { projectUnifiedRoute, readUnifiedRoute } from "../lib/unified-education-route.ts";

const SESSION = "11111111-1111-4111-8111-111111111111";
function row(profession_key:string,saved_ids:string[],version=1) {
  return {profession_key,saved_ids,version,completed:[],updated_at:"2026-12-08T09:00:00.000Z"};
}

test("unified route reads all existing profession rows and deduplicates program aliases while preserving sources", async () => {
  const data = [
    row("prof_001",["program:prog_001"],2),
    row("prof_002",["trial_002","prog_001","step_001"],3),
    row("prof_003",["trial_9999"],4),
  ];
  const result = await readUnifiedRoute(async (sql,params)=>{
    assert.match(sql,/WHERE session_id = \$1/);
    assert.deepEqual(params,[SESSION]);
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
