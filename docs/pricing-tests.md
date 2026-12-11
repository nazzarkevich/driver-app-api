# Pricing regression tests

Pricing coverage is split into these suites:

- `src/tariffs/tariff-pricing.spec.ts`: fixed/free and per-kg calculations,
  minimum/threshold boundaries, decimal half-up rounding, invalid weights/rates,
  route/type/business/group eligibility, quote ordering, and transactional lookup.
- `src/parcels/parcel-creation-pricing.spec.ts`: the real quote-to-save calculation,
  tariff changes after quoting, manual overrides, price snapshots, zero charges,
  full/partial cash and transfer collection, invalid amounts, grouped prices,
  idempotent retries, and callback failure before idempotency completion.
- `src/parcels/parcel-repricing.spec.ts`: snapshot history, override retention and
  removal, tariff replacement, currency/reconciliation/version safeguards,
  collected-money floors including reversals, and payment status changes.
- `src/parcels/pricing-validation.spec.ts`: request validation and rejection or
  removal of negative/non-finite values and forged calculated fields.
- `src/parcels/pricing-http.spec.ts`: real HTTP controllers, validation, and
  permissions for quote and creation requests, including business isolation and
  unauthenticated/customer denial.

These add 97 cases. With this change the full default suite passes 817 tests; the
one pre-existing optional report SQL regression requires an explicitly configured
isolated `REPORTS_TEST_DATABASE_URL`. Backend build and changed-file lint/formatting
checks pass. No production pricing behavior or schema changes are included.

Focused coverage instrumentation reaches 100% of statements and branches inside
`calculateTariffAmount`, `findEligibleTariff`, and `findPriceOptions`. This metric
applies to those methods, not every pricing-related path in the application.

Run the pricing suites:

```sh
node node_modules/jest/bin/jest.js --runInBand --runTestsByPath src/tariffs/tariff-pricing.spec.ts src/parcels/parcel-creation-pricing.spec.ts src/parcels/parcel-repricing.spec.ts src/parcels/pricing-validation.spec.ts src/parcels/pricing-http.spec.ts src/tariffs/tariffs-web.spec.ts src/tariff-groups/tariff-groups-web.spec.ts
```

The calculation and parcel services are real; repository and identity adapters are
isolated test substitutes. These are not live Prisma/Supabase transaction tests.
The transaction harness checks callback rejection and idempotency completion, not
database rollback or lock behavior. Verify actual production tariff examples and
saved collections separately before launch.

Quotes use current eligible tariffs again at save time. Existing snapshots remain
unchanged until an explicit repricing action. Automatic discounts are not active
in this pricing path; manual overrides with reasons are covered, including zero.

## Manual price comments in parcel history

New parcel creation events include the original calculated price, final manual
price, currency, and trimmed override reason. This includes zero and an explicit
override equal to the tariff price, so a saved comment is not silently discarded.
The existing event actor and timestamp describe who recorded it and when.

For older `ParcelCreated` events with no reason, the history read can enrich the
response from the earliest price snapshot in the requested business. Its author
must match the creation event and its timestamp cannot be later. A missing reason,
missing snapshot, or mismatched/absent actor leaves the event unchanged. New events
and later repricing events do not need this compatibility lookup. No data backfill
or schema migration is required.

`src/audit/parcel-price-reason-history.spec.ts` covers real creation-to-history
propagation, legacy recovery, page metadata, business scope, independent group
comments, and protection against substituting a later or unattributed reason.
Deploy the backend change before the panel's separate-line reason rendering.
