// Owner statistics in the shared `owner-stats/1` format: counts only, never a name, id, text or token.
// Its own token, TVP_STATS_TOKEN, opens nothing else (the admin login and its session do not open this either).
//
// Cost: one read-only SQL statement, answered from memory for STATS_CACHE_SECONDS per server instance; parallel
// requests share the running query and a failed one is not kept. It never goes through adminDb(), which creates tables.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Sql } from "@/lib/db";

export const STATS_CACHE_SECONDS = 60;
export const STATS_TOKEN_MIN_LENGTH = 24;

type Env = Record<string, string | undefined>;
type Tile = { label: string; value: number | null; note?: string };
type StatRow =
  | { label: string; value: number | null }
  | { label: string; windows: { d1: number; d7: number; d30: number } }
  | { label: string; values: number[] };
export type OwnerStats = {
  format: "owner-stats/1"; app: string; generatedAt: string; cachedForSeconds: number; schemaVersion: number | null;
  summary: string; hero: Tile[]; tiles: Tile[];
  perDay: { label: string; note: string; days: { day: string; count: number }[] };
  sections: { title: string; note?: string; rows: StatRow[] }[];
};

const sha = (s: string) => createHash("sha256").update(s).digest();

/** Closed unless the token is set, at least 24 characters long, and matches (constant time, over SHA-256 digests). */
export function statsAuthorized(req: Request, env: Env = process.env): boolean {
  const want = env.TVP_STATS_TOKEN || "";
  const m = /^Bearer (\S+)$/.exec(req.headers.get("authorization") || "");
  if (want.length < STATS_TOKEN_MIN_LENGTH || !m) return false;
  return timingSafeEqual(sha(m[1]), sha(want));
}

const n = (v: unknown) => Number(v ?? 0) || 0;

/**
 * The public demo team (id `demo`, rebuilt every day) is never counted. `made` adds teams that were deleted since (their
 * copy stays in team_trash for 30 days), so a team created and deleted this month still counts as created.
 * createdAt is ISO text inside the team document; the oldest teams may not have one.
 */
export async function computeStats(sql: Sql, now = new Date()): Promise<OwnerStats> {
  const [r = {}] = await sql`
    WITH
      live AS (
        SELECT id, updated_at, expires_at > now() AS active, data->>'createdAt' AS created,
          CASE WHEN jsonb_typeof(data->'members') = 'array' THEN data->'members' ELSE '[]'::jsonb END AS members
        FROM teams WHERE id <> 'demo'),
      sizes AS (SELECT jsonb_array_length(members) AS people FROM live WHERE active),
      gone AS (
        SELECT DISTINCT ON (id) id, deleted_at, COALESCE(expires_at < deleted_at, false) AS expired, data->>'createdAt' AS created
        FROM team_trash WHERE id <> 'demo' AND id NOT IN (SELECT id FROM live) ORDER BY id, deleted_at DESC),
      made AS (
        SELECT created FROM (SELECT created FROM live UNION ALL SELECT created FROM gone) c
        WHERE created ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'),
      days AS (SELECT to_char((now() AT TIME ZONE 'UTC')::date - g, 'YYYY-MM-DD') AS d FROM generate_series(0, 29) g),
      since AS (SELECT
        to_char((now() - interval '1 day') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS d1,
        to_char((now() - interval '7 days') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS d7,
        to_char((now() - interval '30 days') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS d30)
    SELECT
      (SELECT COUNT(*)::int FROM live) AS teams,
      (SELECT COUNT(*)::int FROM live WHERE active) AS active,
      (SELECT COUNT(*)::int FROM live WHERE updated_at > now() - interval '1 day') AS updated1,
      (SELECT COUNT(*)::int FROM live WHERE updated_at > now() - interval '7 days') AS updated7,
      (SELECT COUNT(*)::int FROM live WHERE updated_at > now() - interval '30 days') AS updated30,
      (SELECT COALESCE(SUM(people), 0)::int FROM sizes) AS members,
      (SELECT COALESCE(ROUND(AVG(people), 1), 0)::float8 FROM sizes) AS members_avg,
      (SELECT COALESCE(MAX(people), 0)::int FROM sizes) AS members_max,
      (SELECT COUNT(*)::int FROM sizes WHERE people = 0) AS empty,
      (SELECT COUNT(*)::int FROM sizes WHERE people >= 2) AS two_plus,
      (SELECT COUNT(*)::int FROM live, jsonb_array_elements(members) m WHERE active AND m->>'pinHash' IS NOT NULL) AS pins,
      (SELECT COUNT(*)::int FROM made WHERE left(created, 10) = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD')) AS made_today,
      (SELECT COUNT(*)::int FROM made, since WHERE created > since.d1) AS made1,
      (SELECT COUNT(*)::int FROM made, since WHERE created > since.d7) AS made7,
      (SELECT COUNT(*)::int FROM made, since WHERE created > since.d30) AS made30,
      (SELECT json_agg(json_build_object('day', d, 'count', (SELECT COUNT(*)::int FROM made WHERE left(created, 10) = d)) ORDER BY d) FROM days) AS per_day,
      (SELECT COUNT(*)::int FROM gone WHERE NOT expired AND deleted_at > now() - interval '1 day') AS deleted1,
      (SELECT COUNT(*)::int FROM gone WHERE NOT expired AND deleted_at > now() - interval '7 days') AS deleted7,
      (SELECT COUNT(*)::int FROM gone WHERE NOT expired AND deleted_at > now() - interval '30 days') AS deleted30,
      (SELECT COUNT(*)::int FROM gone WHERE expired AND deleted_at > now() - interval '30 days') AS expired30,
      (SELECT COUNT(*)::int FROM visits) AS visits`;
  const perDay = (typeof r.per_day === "string" ? JSON.parse(r.per_day) : r.per_day || []) as { day: string; count: number }[];

  return {
    format: "owner-stats/1",
    app: "Team Vacation Planner",
    generatedAt: now.toISOString(),
    cachedForSeconds: STATS_CACHE_SECONDS,
    schemaVersion: null,
    summary: "Free website: teams share a link, so there are no user accounts and no subscriptions.",
    hero: [
      { label: "Active teams", value: n(r.active), note: "not expired" },
      { label: "Members", value: n(r.members), note: "in active teams" },
      { label: "New teams this week", value: n(r.made7), note: "last 7 days" },
      { label: "Teams updated, 7 days", value: n(r.updated7) },
    ],
    tiles: [
      { label: "New today", value: n(r.made_today), note: "UTC" },
      { label: "New 30 days", value: n(r.made30) },
      { label: "Deleted 30 days", value: n(r.deleted30), note: "by their owner or the admin" },
      { label: "Visits", value: n(r.visits), note: "all time" },
    ],
    perDay: {
      label: "New teams, last 30 days",
      note: "Teams created per day (UTC), today on the right.",
      days: perDay.map(d => ({ day: String(d.day), count: n(d.count) })),
    },
    sections: [
      {
        title: "Teams",
        note: "The public demo team is not counted. Updated = the last save falls in the window; opening a team without a change leaves no trace.",
        rows: [
          { label: "Teams stored", value: n(r.teams) },
          { label: "Active teams", value: n(r.active) },
          { label: "Updated (1 · 7 · 30 days)", windows: { d1: n(r.updated1), d7: n(r.updated7), d30: n(r.updated30) } },
          { label: "New (1 · 7 · 30 days)", windows: { d1: n(r.made1), d7: n(r.made7), d30: n(r.made30) } },
        ],
      },
      {
        title: "Members",
        note: "People listed in active teams, added by name; not user accounts.",
        rows: [
          { label: "Members", value: n(r.members) },
          { label: "Members with a PIN", value: n(r.pins) },
          { label: "Average per team", value: n(r.members_avg) },
          { label: "Largest team", value: n(r.members_max) },
          { label: "Teams with 2+ members", value: n(r.two_plus) },
          { label: "Teams without members", value: n(r.empty) },
        ],
      },
      {
        title: "Deleted",
        note: "Deleted teams are erased after 30 days, so there is no all-time number.",
        rows: [
          { label: "Deleted (1 · 7 · 30 days)", windows: { d1: n(r.deleted1), d7: n(r.deleted7), d30: n(r.deleted30) } },
          { label: "Expired, last 30 days", value: n(r.expired30) },
        ],
      },
      {
        title: "Website",
        note: "One visit per browser session on the front page. Visits are stored without a date, so only the total exists.",
        rows: [{ label: "Visits, all time", value: n(r.visits) }],
      },
    ],
  };
}

const g = globalThis as { __tvpStats?: { at: number; value: Promise<OwnerStats> } };

/** The cached answer when younger than STATS_CACHE_SECONDS, else one new query shared by parallel callers. */
export function cachedStats(getSql: () => Promise<Sql>, nowMs = Date.now()): Promise<OwnerStats> {
  const c = g.__tvpStats;
  if (c && nowMs - c.at < STATS_CACHE_SECONDS * 1000) return c.value;
  const value = (async () => computeStats(await getSql(), new Date(nowMs)))();
  g.__tvpStats = { at: nowMs, value };
  value.catch(() => { if (g.__tvpStats?.value === value) g.__tvpStats = undefined; });
  return value;
}

export function clearStatsCache() { g.__tvpStats = undefined; }

const HEADERS = { "Cache-Control": "no-store", "Vercel-CDN-Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: HEADERS });

export async function answerStats(req: Request, getSql: () => Promise<Sql>, env: Env = process.env): Promise<Response> {
  if (!statsAuthorized(req, env)) return json({ error: "Unauthorized" }, 401);
  try {
    return json(await cachedStats(getSql));
  } catch (e) {
    console.error("owner stats failed", (e as { code?: string })?.code || (e instanceof Error ? e.name : "error"));
    return json({ error: "Statistics are not available right now" }, 500);
  }
}
