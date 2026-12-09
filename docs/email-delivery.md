# Staff email delivery

The backend owns application emails through EmailModule and Resend's API.
Supabase continues to own authentication; SMTP is not used for these application
registration and approval notifications. The same module can later support
customer welcome emails without introducing staff approval into that flow.

## Configuration and deployment

Apply the additive Prisma migration before enabling the worker:

```sh
npx prisma migrate deploy
npx prisma generate
```

Set the following only on the backend, then restart/deploy it:

```dotenv
EMAIL_ENABLED=true
RESEND_API_KEY=<server-side Resend API key>
EMAIL_FROM=Solovey UK <noreply@solovey.uk>
ADMIN_PANEL_URL=https://admin-staging.solovey.uk
```

Use `https://admin.solovey.uk` in production. ADMIN_PANEL_URL must be an HTTPS
origin, without credentials, query, fragment, or a path; `/login` is appended.
EMAIL_FROM must use the verified solovey.uk domain. The sender display name is
Solovey UK; an existing Solovey sender setting is normalized for new events. Missing/invalid required
configuration fails startup when EMAIL_ENABLED=true. Delivery is disabled by
default, and disabled requests do not enqueue events or receive a later backfill.
Existing approved accounts receive no retroactive notifications.

Source templates are in `src/email/templates/staff-templates.json`. The aliases
are `staff-registration-pending` and `staff-registration-approved`. The latter
requires LOGIN_URL, supplied from backend configuration rather than request input.
The sync script only changes these aliases and never sends email:

```sh
node --env-file=.env scripts/sync-staff-email-templates.mjs
node --env-file=.env scripts/sync-staff-email-templates.mjs --publish
```

The first command checks status; the second creates/updates and publishes both.
A key with template-management access is needed for synchronization; the runtime
key needs sending access. Templates and sender domain must be ready before
EMAIL_ENABLED is set. Validate on staging before enabling production.

## Transaction and delivery behavior

Registration queues its welcome event inside the user/auth-profile transaction.
Approval queues its event only on the first Pending → Approved transition with
admin-panel access, inside the approval/profile/audit transaction. Unique event
keys prevent duplicate events and include a hash of the configured panel origin
to isolate staging and production in a shared Resend account. Provider requests happen after commit, so a
Resend outage cannot turn a successful save into a failed registration/approval.
Database failures still roll back account changes and their email events together.

The worker polls every five seconds, handles at most ten jobs per poll, and claims
jobs atomically with PostgreSQL row locks and SKIP LOCKED. A 60-second lease and
per-claim token protect multiple API replicas and crash recovery. Approval waits
for an existing welcome event to reach `sent`. Each job snapshots its recipient,
sender, template alias, and variables, preserving the exact request on retry.

Resend requests have a ten-second application timeout. Temporary transport errors,
429, concurrent-idempotency conflicts, and 5xx responses retry with delays of
1 minute, 5 minutes, 15 minutes, 1 hour, 4 hours, 8 hours, and 1 hour. Permanent
provider rejections require review. Retries reuse the stable event key and stop
after eight attempts or before 23 hours from the first attempt, leaving margin
inside Resend's 24-hour idempotency window. This avoids automatically resending an
ambiguous request after provider deduplication expires.

`sent` records provider acceptance, not inbox delivery. No delivery webhook or
bounce processing is introduced in this release. Logs contain job IDs and
sanitized failure codes, never API keys or raw provider responses. The outbox
contains recipient addresses and remains server-only. The migration enables
row-level security without public policies, blocking Supabase anon/authenticated
Data API access. The backend database role must own the table or bypass RLS.

## Review and verification

Monitor warning/error logs and rows with `status = 'review'`. Check the Resend
activity log and providerMessageId before resolving ambiguous delivery. Never
blindly reset old jobs or give them a new event key: provider deduplication may
have expired. A welcome awaiting review also holds its approval email for review
of the sequence. Delayed payloads intentionally retain the original email address
and environment URL; resolve account-address mistakes before manual sending.

Test with a designated staging inbox through signup, Pending login rejection,
administrator approval, and successful login. Confirm the two Ukrainian emails,
correct environment link, and absence of duplicates on repeated approval. Avoid
real applicants when testing outages/retries. Unit tests cover payload snapshots,
configuration, retry limits, timeout, duplicate approval, and legacy applicants;
browser tests cover approval at mobile/tablet/desktop sizes and both themes.

## Password recovery

Password recovery uses the separate `staff-password-reset` Resend template with
`RESET_URL`. Publish it independently with
`node --env-file=.env scripts/sync-password-reset-template.mjs --publish`.
It uses the same verified sender and ADMIN_PANEL_URL; keep domain click tracking
disabled. Supabase owns one-time recovery token expiry and password changes.

Public endpoints are `POST /auth/password/forgot` (`{ email }`) and
`POST /auth/password/reset` (`{ tokenHash, password }`). Both return
`{ success: true }` on success. Requests do not reveal account existence. The
panel's `/forgot-password` and `/reset-password` routes implement the journey.

Recovery emails are sent immediately with a ten-second timeout rather than
queued in the staff outbox, avoiding stored recovery secrets and stale retries.
Failures log sanitized diagnostics; users can request another link after a
one-minute per-address cooldown. IP limits are ten requests per endpoint per
fifteen minutes per API process. Deployments with multiple replicas must enforce
shared limits at ingress. Password changes preserve account permissions and
approval state and request global Supabase session revocation. Existing access
JWTs can survive until expiry. No Prisma migration is needed.
