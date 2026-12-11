# Production security release

## Courier parcel read and test-suite follow-up

`GET /courier-journeys/:id/parcels` now passes the authenticated business to the
service. The service rejects missing/invalid scope, checks journey ownership
before reading parcels, and filters parcel rows and pagination counts by business
and undeleted status. A caller-supplied `businessId` does not override this endpoint's
scope. Database errors are no longer converted to a misleading 404 with the raw
database error as its payload. No schema migration is needed.

The obsolete journey-start assertion has been aligned with the current admin
lifecycle policy: admins retain start, cancellation, and completion authority
independently of their base account type. This follow-up does not broaden runtime
journey permissions. Ordinary courier/customer accounts remain denied.

Generated dependency-free construction tests have been replaced with behavior
tests for business boundaries, profile eligibility, address defaults, token
refresh/revocation, pagination, and database lifecycle. HTTP tests also cover the
courier parcel endpoint's authentication, permissions, scope, and input parsing.
The full default backend suite passes. The optional report SQL integration test
still needs an explicitly configured isolated `REPORTS_TEST_DATABASE_URL`; do not
point test commands at the production database.

This release fixes audit credential persistence and business isolation, adds
database-backed readiness, and hardens public authentication defaults. Deploy the
backend before completing the admin-panel launch checklist. It makes no schema
changes and does not automatically modify existing audit records or revoke users.

## Configuration

| Setting                       | Production behavior                                                                                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV=production`         | Required for production defaults below.                                                                                                                              |
| `SWAGGER_ENABLED=false`       | Swagger UI and OpenAPI JSON are not registered. Production defaults to disabled; development defaults to enabled. Explicit `true` deliberately restores public docs. |
| `LEGACY_SIGNUP_ENABLED=false` | `POST /auth/signup` returns 404. Production defaults to disabled. The panel's approval-based `/auth/signup/staff` remains available.                                 |
| `PORT`                        | Server listens on this port; defaults to 3000 for local development.                                                                                                 |
| Railway healthcheck path      | Set to `/health`; returns 200 only when a database probe completes within three seconds, otherwise a generic 503.                                                    |
| `TRUST_PROXY`                 | Configure for the actual trusted ingress. Never trust arbitrary forwarded IP headers.                                                                                |

`/health` intentionally does not require a user token and exposes no database or
provider diagnostics. The probe checks the database, not Resend or Supabase Auth
availability. It does not replace ongoing external uptime monitoring. A timed-out
probe does not cancel the underlying Prisma query; keep database connection and
socket timeouts bounded and avoid excessive probe frequency.

Login, OAuth, and customer registration share a 30-request/minute/IP budget.
Refresh uses a separate 120-request/minute/IP budget so session rotation does not
consume login capacity. Legacy signup also uses the existing registration limiter.
Limits return HTTP 429 with Retry-After and use bounded, process-local storage.
Multiple replicas and restarts need equivalent shared ingress limits; evaluate
office/mobile-network NAT behavior and tune the deployment policy before scaling.
Apply ingress protections to every exposed Railway/custom hostname.

## Audit behavior

HTTP audit events retain actor, business, action, entity, method, registered route,
status, timing, request ID, and outcome. They no longer retain request bodies,
response bodies, raw query strings, arbitrary error messages, or stacks. Domain
audit events still retain their explicit business-change metadata. A shared
recursive sanitizer filters credential fields and legacy transport payloads on
service writes and audit reads. Password-recovery and public tracking exclusions
are preserved.

Authenticated events use the trusted request actor's business, not request body
or query data. Successful login/OAuth/legacy signup can obtain actor IDs from the
server-produced authentication result. Unauthenticated failures have no fabricated
business attribution. Writes that have an actor but cannot resolve a valid business
are rejected by the audit writer rather than stored unscoped; the application
action retains the existing best-effort audit behavior.

All audit list, per-user, and statistics endpoints default to the authenticated
business, including ordinary admins and superadmins. Only a superadmin can provide
an explicit `businessId` override. The service rejects missing/invalid scope;
neither queries nor counts can silently cover all companies. Legacy null-business
events are excluded from these business-scoped endpoints. Do not backfill them
from untrusted request payloads or a user's current business without reviewing
historical membership.

## Existing credential exposure: required operational follow-up

The code fix prevents future HTTP payload capture and filters legacy payloads
from the audit API. It does **not** erase previously stored credentials from the
database, exported logs, replicas, or backups and cannot invalidate existing tokens
on its own.

1. Restrict access to affected audit endpoints and database roles while deploying
   the fix. Record the affected release interval and who had audit/database access.
2. Identify affected records using counts and timestamps only. For example, this
   read-only query identifies legacy HTTP authentication payload capture without
   printing credentials:

   ```sql
   SELECT count(*) AS potentially_affected,
          min("createdAt") AS first_record,
          max("createdAt") AS last_record
   FROM "AuditLog"
   WHERE "endpoint" ~ '^/(api/)?auth/(login|signup|oauth|refresh)(/|[?]|$)'
     AND (
       "metadata" ? 'responseData'
       OR "metadata" ? 'requestBody'
     );
   ```

   This is an initial inventory, not a complete secret scan. Review other token
   names, nested/manual events, infrastructure logs, and exports without dumping
   payloads into terminals, tickets, or monitoring systems.

3. If credentials were retained, use the Supabase administration process to revoke
   affected sessions/refresh tokens. Existing access JWTs can remain valid until
   expiry; restrict affected access until the residual window is addressed. Do not
   rotate every project key as a substitute for revoking user sessions. Rotate
   service/provider keys only if their exposure is established or suspected.
4. Prepare and review a targeted data cleanup that removes credential-bearing
   payloads while preserving legitimate action history. Check counts before/after
   in a transaction and test the cleanup on an isolated restored copy. Review
   retained exports and backups under the incident/retention policy. No destructive
   cleanup is part of application startup or schema migration.
5. Assess cross-business disclosure and follow your incident-response process.
   Verify sentinel credentials never reach stored audits after deployment and
   confirm another business's audit records cannot be read.

## Release checks

- Run the audit security/privacy, auth limiter, runtime configuration, and health
  regression suites and the backend build/type checks.
- Verify production `NODE_ENV`, disabled Swagger and legacy signup, approved staff
  signup/login/recovery, frontend CORS and the configured Railway port.
- Verify unauthenticated `/health` returns 200 when ready and 503 during a controlled
  database outage on staging. Test a failed deployment does not receive live traffic.
- Test two companies: ordinary managers/admins cannot use audit list/per-user/stats
  to cross the boundary; superadmin overrides require an explicit company.
- Keep Supabase Data API/RLS, backups/restore, ingress limits, provider delivery,
  and production panel DNS checks open until verified separately.
