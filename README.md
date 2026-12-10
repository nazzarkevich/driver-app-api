# The Driver API

![image](https://github.com/nazzarkevich/driver-app-api/assets/110843343/50b08d7d-896d-41bc-b3e4-84f1c5a275ea)

## Logistics Project

This project provides an API for managing logistics operations, including users, parcels, vehicles, journeys, drivers, and couriers.

## Features

1. **User Management:** Easily manage user accounts, authentication, and authorization to ensure secure access to the system.
2. **Parcel Tracking:** Track parcels in real-time, from pickup to delivery, enabling stakeholders to monitor shipment progress and ensure timely arrivals.
3. **Vehicle Management:** Efficiently manage a fleet of vehicles, including tracking vehicle locations, maintenance schedules, and driver assignments.
4. **Journey Tracking:** Monitor and optimize journey routes, durations, and schedules to maximize efficiency and minimize delivery times.
5. **Driver and Courier Management:** Assign drivers and couriers to specific journeys or parcels, track their availability, and manage their schedules effectively.

## API Endpoints

- `/users`: CRUD operations for managing user accounts.
- `/parcels`: Track parcels, update statuses, and manage shipments.
- `/vehicles`: Manage vehicle information, including location, status, and maintenance records.
- `/journeys`: Create, update, and monitor journey details, including routes and schedules.
- `/drivers`: Manage driver information, availability, and assignments.
- `/couriers`: Track courier details, assignments, and performance metrics.

## Installation

- Packages

```bash
$ yarn install
```

- PostgreSQL should be installed
- Prisma (.env file should be added to the project)

```bash
$ npx prisma generate
$ npx prisma migrate dev
$ npx prisma db push
```

## Running the app

```bash
# development watch mode
$ yarn start:dev

# production mode
$ yarn run start:prod
```

## DB

![image](https://github.com/nazzarkevich/driver-app-api/assets/110843343/9e8cc89a-3dff-4a04-bb8d-74954144f096)

## Admin panel browser access

Set `CORS_ALLOWED_ORIGINS` to an explicit comma-separated list, for example
`http://localhost:3001,http://127.0.0.1:3001,https://admin.example.com`.
Restart the API after changing it. Unlisted origins receive no CORS permission;
non-browser clients continue to use bearer authentication normally. Browser
cookies are not used. No browser origins are enabled by default.

## Staff registration and admin approval

`POST /auth/signup/staff` creates a confirmed Supabase identity and a Pending
application in the default business, without a session or verification email.
Web applications always start as Driver. Omitted tablet roles default to Driver;
explicit Driver/Courier/Manager roles are supported. Customer is no longer a
valid signup or approval role. Existing Pending Customer applications remain
reviewable and can be approved into a staff role without a data backfill.

Administrators approve applications in their own business. Approval creates or
restores the required operational profile and confirms older Supabase identities
before committing. Pending users remain blocked across every authentication path;
ordinary managers cannot approve. Customer portal onboarding remains separate.

The reusable EmailModule queues one registration email and one initial approval
email using Resend. See [email delivery](docs/email-delivery.md) for configuration,
template publishing, migration, retry behavior, and operational review.
`STAFF_WEB_CONFIRMATION_URL` is unused; no global Supabase Auth setting change is
needed. Public signup retains its ten-attempts-per-IP-per-fifteen-minutes limit.

## Database connections

The Nest API owns one PrismaService through PrismaModule. Feature modules import
PrismaModule rather than declaring PrismaService in their own providers. Paginated
queries use `prismaService.paginated`, an extension of that same client and pool;
do not create a separate PrismaClient for registry queries.

For the Supabase transaction pooler (port 6543), retain `pgbouncer=true` and start
with `connection_limit=5` per API process. Keep explicit pool/connect timeouts in
DATABASE_URL. Budget connections across all replicas, local development servers,
migrations, Auth, and other database users; do not increase the pool merely to
hide slow queries. DIRECT_URL remains separate for migrations.

The API runtime adds `socket_timeout=30` (seconds) when DATABASE_URL does not
specify it, so ordinary database queries have a finite wait budget. An explicit
socket_timeout is preserved, including zero to disable it. Startup pool logs
include the effective socket timeout without printing connection credentials.
This does not change the migration connection or retry business writes.

A closed connection can result from a database/pooler restart, network loss, or
resource pressure. The email worker retries on its next poll; do not reset outbox
jobs or retry arbitrary business writes, whose commit outcome may be ambiguous.
If disconnects recur, correlate their UTC timestamps with Supabase database and
pooler logs, compute metrics, and local sleep/network transitions. Even a slow
`SELECT 1` can include connection establishment or pooler/network delay rather
than expensive SQL execution. Restart the API after changing DATABASE_URL so
existing pools release their old connections.

## Journey delivery lists

Journeys now have company-shared delivery lists, parcel membership management and
PDF exports. Apply migration `20261210120000_journey_delivery_lists` before enabling
the admin panel tab. See [delivery-list API, lifecycle and rollout](docs/journey-delivery-lists.md).
