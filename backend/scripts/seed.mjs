// Validate the same canonical source as the explicit catalog sync; never write on startup.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const result = spawnSync(process.execPath,[fileURLToPath(new URL("./sync-hybrid-catalog.mjs",import.meta.url))],{stdio:"inherit"});
if(result.error) throw result.error;
if(result.status!==0) process.exitCode=result.status??1;
