// Owner statistics (lib/ownerStats.ts). Run: node --test tests/ownerStats.test.mjs (Node 24+, which reads .ts files).
// The numbers are checked against an in-memory Postgres (PGlite, a dev dependency), never a real database.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { answerStats, clearStatsCache, statsAuthorized } from "../lib/ownerStats.ts";

const TOKEN = "test-owner-stats-token-000000001";
const env = { TVP_STATS_TOKEN: TOKEN };
const req = auth => new Request("https://example.test/api/v1/admin/stats", { headers: auth ? { authorization: auth } : {} });
const ok = () => req(`Bearer ${TOKEN}`);

let db, queries = 0;
const sql = async (strings, ...values) => {
  queries++;
  return (await db.query(strings.reduce((a, s, i) => a + s + (i < values.length ? `$${i + 1}` : ""), ""), values)).rows;
};
const getSql = async () => sql;
const ago = days => new Date(Date.now() - days * 864e5).toISOString();

before(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE TABLE teams (id text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz, expires_at timestamptz);
    CREATE TABLE visits (id serial PRIMARY KEY, country text);
    CREATE TABLE team_trash (tid bigserial PRIMARY KEY, id text NOT NULL, data jsonb NOT NULL, updated_at timestamptz, expires_at timestamptz, deleted_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO visits (country) VALUES ('RO'), ('DE'), ('OTHER');`);
  const team = (id, data, updated, expires) => db.query("INSERT INTO teams VALUES ($1, $2, $3, $4)", [id, data, updated, expires]);
  const trash = (id, data, expires, deleted) => db.query("INSERT INTO team_trash (id, data, expires_at, deleted_at) VALUES ($1, $2, $3, $4)", [id, data, expires, deleted]);
  const people = k => Array.from({ length: k }, (_, i) => ({ id: `secretid${i}`, name: "Zanzibar Quux", ...(i ? {} : { pinHash: "hushhash" }) }));
  await team("demo", { name: "Demo", createdAt: ago(0), members: people(10) }, ago(0), ago(-900));
  await team("aaaa1", { name: "Secret Team", createdAt: ago(0), members: people(3) }, ago(0), ago(-900));
  await team("aaaa2", { name: "Secret Team", createdAt: ago(5), members: people(2) }, ago(3), ago(-900));
  await team("aaaa3", { name: "No date", members: "broken" }, ago(20), ago(-900));
  await team("aaaa4", { name: "Expired", createdAt: ago(1200), members: people(4) }, ago(1100), ago(1));
  await trash("bbbb1", { createdAt: ago(9), members: people(1) }, ago(-900), ago(2));
  await trash("bbbb1", { createdAt: ago(9), members: people(1) }, ago(-900), ago(4));
  await trash("bbbb2", { createdAt: ago(1300), members: [] }, ago(11), ago(10));
});
beforeEach(() => { clearStatsCache(); queries = 0; });

test("closed unless the token is set, long enough and equal", async () => {
  assert.equal(statsAuthorized(ok(), env), true);
  for (const h of [null, TOKEN, `Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(0, -1)}`, `Basic ${TOKEN}`, "Bearer ", `Bearer ${TOKEN} x`])
    assert.equal(statsAuthorized(req(h), env), false, String(h));
  assert.equal(statsAuthorized(ok(), {}), false);
  assert.equal(statsAuthorized(req("Bearer undefined"), {}), false);
  const short = "a".repeat(23);
  assert.equal(statsAuthorized(req(`Bearer ${short}`), { TVP_STATS_TOKEN: short }), false);
  const res = await answerStats(req(null), getSql, env);
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(queries, 0);
});

test("owner-stats/1 shape, right numbers, counts only", async () => {
  const res = await answerStats(ok(), getSql, env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(res.headers.get("x-robots-tag"), /noindex/);
  assert.equal(res.headers.get("access-control-allow-origin"), null);
  const text = await res.text(), s = JSON.parse(text);
  assert.equal(s.format, "owner-stats/1");
  assert.ok(s.hero.length <= 4 && s.tiles.length <= 8 && s.sections.length <= 12);
  assert.equal(s.perDay.days.length, 30);
  assert.equal(s.perDay.days[29].day, new Date(s.generatedAt).toISOString().slice(0, 10));
  assert.equal(s.perDay.days.reduce((a, d) => a + d.count, 0), 3);
  const row = label => s.sections.flatMap(x => x.rows).find(x => x.label === label);
  assert.equal(row("Teams stored").value, 4);
  assert.equal(row("Active teams").value, 3);
  assert.deepEqual(row("Updated (1 · 7 · 30 days)").windows, { d1: 1, d7: 2, d30: 3 });
  assert.deepEqual(row("New (1 · 7 · 30 days)").windows, { d1: 1, d7: 2, d30: 3 });
  assert.equal(row("Members").value, 5);
  assert.equal(row("Members with a PIN").value, 2);
  assert.equal(row("Average per team").value, 1.7);
  assert.equal(row("Largest team").value, 3);
  assert.equal(row("Teams without members").value, 1);
  assert.deepEqual(row("Deleted (1 · 7 · 30 days)").windows, { d1: 0, d7: 1, d30: 1 });
  assert.equal(row("Expired, last 30 days").value, 1);
  assert.equal(row("Visits, all time").value, 3);
  for (const leak of ["Zanzibar", "Secret", "secretid", "hushhash", "aaaa", "bbbb", TOKEN]) assert.ok(!text.includes(leak), leak);
});

test("one query for parallel and repeated requests; a failure is not kept", async t => {
  await Promise.all([answerStats(ok(), getSql, env), answerStats(ok(), getSql, env)]);
  await answerStats(ok(), getSql, env);
  assert.equal(queries, 1);
  clearStatsCache();
  t.mock.method(console, "error", () => {});
  const bad = await answerStats(ok(), async () => { throw new Error("secret detail"); }, env);
  assert.equal(bad.status, 500);
  assert.ok(!(await bad.text()).includes("secret detail"));
  assert.equal((await answerStats(ok(), getSql, env)).status, 200);
});
