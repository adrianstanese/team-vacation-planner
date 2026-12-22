# Owner statistics (22 Dec 2026)

`GET /api/v1/admin/stats` gives the private admin page on stanese.app this site's counts, in the shared format
`owner-stats/1`. Code: `lib/ownerStats.ts`; test: `node --test tests/ownerStats.test.mjs`.

- **Access:** `Authorization: Bearer <TVP_STATS_TOKEN>`. 401 unless the variable is set on the server, has at least 24
  characters, and matches (constant time, over SHA-256 digests). The token opens nothing else, and the admin login does
  not open this route. The variable needs a new deployment to take effect.
- **Cost:** one read-only SQL statement, kept in memory for 60 seconds per server instance. The response is `no-store`.
- **Privacy:** numbers only, with fixed labels. Never a team or member name, id, country, PIN or key.

| Number | Meaning |
| --- | --- |
| Teams stored / Active teams | rows in `teams` / those not past `expires_at` |
| Updated (1 · 7 · 30 days) | teams whose last save falls in the window; viewing alone leaves no trace |
| New teams (per day, today, 1 · 7 · 30 days) | by `createdAt` in the team document, UTC; includes teams deleted in the last 30 days; the oldest teams may have no date |
| Members, with a PIN, average, largest, 2+, without members | people listed in active teams; they are not user accounts |
| Deleted (1 · 7 · 30 days) / Expired | latest copy per team in `team_trash`, which is erased after 30 days, so no all-time number exists |
| Visits | rows in `visits`, all time; the table has no date in production |

The public demo team (`demo`) is never counted. There are no accounts, subscriptions or cancellations on this site.
