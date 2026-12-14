import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import { pgAccountStore } from "../lib/auth/account-store-pg.ts";

test("deleteAccount commits only the owner data removal after all current migrations", async () => {
  const db = new PGlite();
  const state = globalThis as typeof globalThis & { pgPool?: Pool };
  const old = state.pgPool;
  const query = db.query.bind(db);
  state.pgPool = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
  try {
    for (const name of (await readdir("migrations")).filter(n => n.endsWith(".sql")).sort()) {
      await db.exec((await readFile(`migrations/${name}`, "utf8")).replace("CREATE EXTENSION IF NOT EXISTS pgcrypto;", ""));
    }
    const owned = randomUUID(), other = randomUUID(), anonymous = randomUUID();
    const account = randomUUID(), foreign = randomUUID();
    for (const id of [account, foreign]) {
      await query("INSERT INTO accounts(id, email, status) VALUES ($1, $2, 'active')", [id, `${id}@example.invalid`]);
    }
    for (const [id, actor] of [[owned, account], [other, foreign], [anonymous, null]]) {
      await query("INSERT INTO sessions(id, track_type, account_id) VALUES($1,'explore',$2)", [id, actor]);
      await query("INSERT INTO profiles(session_id, school_grade) VALUES($1,9)", [id]);
    }
    await pgAccountStore.deleteAccount(account);
    await pgAccountStore.deleteAccount(account);
    assert.deepEqual((await query<{ id: string }>("SELECT id FROM sessions ORDER BY id")).rows.map(r => r.id), [other, anonymous].sort());
    assert.deepEqual((await query<{ session_id: string }>("SELECT session_id FROM profiles ORDER BY session_id")).rows.map(r => r.session_id), [other, anonymous].sort());
    assert.deepEqual((await query("SELECT id FROM accounts")).rows, [{ id: foreign }]);
  } finally {
    state.pgPool = old;
    await db.close();
  }
});
