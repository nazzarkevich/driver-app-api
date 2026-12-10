# Journey delivery lists

Delivery lists are persisted company data belonging to a journey. Any user with
`JOURNEY_READ` access to that company can read the same lists, parcel memberships
and PDFs. Creation does not make a list private, and responsibility does not grant
additional access. The panel's endpoints and JSON shapes are implemented by
`DeliveryListsModule`, imported by `JourneysModule`.

## Storage and lifecycle

The migration `20261210120000_journey_delivery_lists` adds `JourneyDeliveryList`,
nullable `Parcel.deliveryListId`, per-parcel UUID membership versions, and a journey
UUID revision. Composite foreign keys prevent a list or responsible staff member
from another company and prevent assigning a parcel to another journey's list.
Unassigned is a virtual bucket, not a database row.

PostgreSQL triggers cover all clients and existing write paths, including parcel
creation, journey creation with connected parcels, group/single reassignment,
cancellation, soft deletion, restoration and hard deletion. Membership updates
therefore share the original write transaction. No new dependency from ParcelsModule
to JourneysModule is needed.

GB/UK→UA journeys receive one permanent «Нова Пошта» list. Newly attached Nova Post
warehouse parcels enter it; other parcels start unassigned. Manual removal or
moves persist through reads, same-journey reassignment and destination edits.
Changing a route into GB→UA ensures the system list but does not redistribute
existing parcels. Changing away preserves its contents. Detachment clears the
membership; attachment to another journey initializes it for that journey.

The migration backfills existing nondeleted journeys, including closed/archived
ones. Its initialization block skips already initialized journeys, so rerunning
that block does not undo manual overrides. The partial unique index protects the
system list from duplicate creation. A list cannot change journey/company, and
system lists cannot be renamed or deleted. Empty journey deletion can cascade its
lists through the existing journey deletion rules.

Every meaningful attachment/membership change rotates the parcel's UUID and the
journey revision. List edits rotate the revision. A batch can rotate a revision
several times inside its transaction; clients see only the final opaque value.
Existing `updatedAt` checks continue to operate and may require a refetch after
organization changes. Parcel status/payment changes do not move memberships.

Each Parcel row represents one physical piece. Delivery rows use `places: 1`;
weights and amounts are counted once per row, never multiplied by `groupSize`.
Different pieces from the same group can be organized into different lists.
Amounts use the payment ledger and Decimal arithmetic; reversals are included,
overpayments clamp to zero, unreconciled balances stay unknown, and currencies
remain separate. Saved destination/phone snapshots take priority over mutable
customer records.

## API and permissions

Base: `/journeys/:journeyId/delivery-lists`, with optional `businessId` query scope.
All reads are scoped to the business and nondeleted journey. Foreign-company
superadmin reads use the existing scope resolver; writes remain own-company only.

| Method/path                | Behavior                                                            |
| -------------------------- | ------------------------------------------------------------------- |
| GET `/`                    | `{revision,items,unassigned}` with totals across all parcels        |
| POST `/`                   | Create `{name,responsibleUserId,expectedRevision}`; return list     |
| PUT `/:listId`             | Edit the same shape; return list                                    |
| DELETE `/:listId`          | Body `{expectedRevision}`; unassign members and delete; 204         |
| GET `/:listId/parcels`     | Paginated list rows, including `unassigned`                         |
| GET `/candidates`          | Paginated search with `excludeListId`, `page`, `search`             |
| POST `/selection`          | `{parcelIds}`; current scoped live rows for conflict review         |
| POST `/assignments`        | `{targetListId,parcels:[{id,membershipVersion}]}`; atomic move; 204 |
| GET `/responsible-options` | Paginated approved, unblocked company staff                         |
| GET `/pdf`                 | Entire journey, grouped by list, Unassigned last                    |
| GET `/:listId/pdf`         | One list, including `unassigned`                                    |

Nullable IDs must be present as a positive integer or JSON null. List names are
trimmed and limited to 1–120 characters. Pages contain 15 rows; list order is
creation time/ID and parcel order is ID. Search runs before pagination across
recipient, tracking number, city and region. All required nullable response fields
are emitted explicitly, matching the admin panel's Zod contracts.

Writes require `JOURNEY_UPDATE` plus transaction-time checks for a Scheduled or
InTransit journey that is neither closed nor archived. Existing management/admin
roles may edit; international drivers must be assigned to that journey. Read and
export require `JOURNEY_READ`. Choosing a responsible user does not require access
to the user registry. Existing inactive assignees remain visible and can be kept
or cleared; newly chosen assignees must be eligible.

Writes use Serializable transactions and row locks. CRUD checks the journey
revision; moves validate every selected membership version before any update.
Stale/missing membership batches and serialization conflicts return 409. No-op
moves with current versions are idempotent. List operations and explicit moves
write AuditLog metadata containing actor, journey and affected membership data.
Database-triggered lifecycle changes continue to use the originating operation's
existing audit trail.

## PDFs

PDFKit creates buffered A4 landscape documents using bundled Noto Sans regular
and bold fonts (OFL license included). Each list begins a new page. Table headings
repeat, long cells continue across pages, totals stay separated by currency, and
footers contain page counts. The font assets are copied to `dist/src/delivery-lists`
by Nest because this application's entrypoint is `dist/src/main.js`.

Exports read a RepeatableRead snapshot, release the database transaction, then
render. HTTP success is sent only after a complete PDF buffer exists. Responses
use `application/pdf`, attachment filenames and `private, no-store` caching;
there are no publicly stored PDF URLs.

## Verification and rollout

```sh
yarn install --frozen-lockfile
npx prisma generate
npx prisma validate
yarn build
node node_modules/eslint/bin/eslint.js src/delivery-lists src/journeys/journeys.module.ts test/delivery-lists.integration.ts
yarn test --runInBand src/delivery-lists
yarn test:delivery-lists:integration
```

The integration command uses an isolated PGlite PostgreSQL runtime and applies the
actual migration to a minimal pre-change domain schema. It checks SQL triggers,
foreign keys, backfill and transactional membership behavior without any access
to the configured database. It requires Node's VM-module flag, which is isolated
to this command. Concurrent networked PostgreSQL sessions and deployment database
configuration still require staging smoke tests; PGlite does not establish
multi-session production lock behavior.

Deploy the backend and apply the migration with the normal controlled database
release (`npx prisma migrate deploy`) before using the panel feature. Backfill is
part of that migration; it is not performed during reads. Schedule a short write
maintenance window because the migration alters populated tables and backfills
historical rows. Keep the additive schema/triggers on application rollback.
Do not run the production migration as part of unit or integration tests.

After deployment, verify two distinct staff accounts see the same created list,
move a parcel and verify the other account sees it after refetch, then download
single/all PDFs. Confirm only one Nova Post list exists per eligible journey and
that old manual moves remain after refresh. Do not infer deployment success from
mocked controller tests alone.
