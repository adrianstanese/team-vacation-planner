// GET /api/v1/admin/stats (Authorization: Bearer <TVP_STATS_TOKEN>): owner statistics, counts only.
// Read server-side by the private admin page on stanese.app. Details: lib/ownerStats.ts, docs/ADMIN-STATS.md.
import { getSql } from "@/lib/db";
import { answerStats } from "@/lib/ownerStats";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return answerStats(req, getSql);
}
