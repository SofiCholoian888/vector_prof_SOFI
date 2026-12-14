import { createHmac } from "node:crypto";

// Only operator-approved rollout steps; default remains shadow/rules.
// This is a technical gate, not evidence that the approval actually occurred.
export const CANARY_STEPS = [500,1000,2500,5000,10000] as const;
export type CanarySettings = {basisPoints:number;version:string;seed:string};
export function canarySettings(env:NodeJS.ProcessEnv):CanarySettings|null {
 const raw=env.ASSISTANT_OOD_CANARY_BPS??"";
 const bps=Number(raw);
 const version=env.ASSISTANT_OOD_ACCEPTED_VERSION??"";
 const seed=env.ASSISTANT_OOD_CANARY_SEED??"";
 if(!/^\d+$/.test(raw)||!CANARY_STEPS.some(s=>s===bps)||!version||
   !/^[a-z0-9_.-]{1,80}$/i.test(version)||env.ASSISTANT_OOD_RELEASE_APPROVED_VERSION!==version||
   seed.length<32)return null;
 return {basisPoints:bps,version,seed};
}
export function canaryBucket(ownerKey:string,seed:string):number {
 // Stable per account; anonymous assignment is stable only for its server-owned session.
 // Never forward ownerKey or bucket to OOD or logs. Fixed seed across rollout steps.
 const digest=createHmac("sha256",seed).update("vector:ood-canary:v1\0"+ownerKey).digest();
 return Math.floor(digest.readUInt32BE(0)/4294967296*10000);
}
export function canarySelected(ownerKey:string|undefined,settings:CanarySettings|null):boolean {
 return !!(ownerKey&&settings&&canaryBucket(ownerKey,settings.seed)<settings.basisPoints);
}
