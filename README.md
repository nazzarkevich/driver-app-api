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

## Web registration and admin approval

`POST /auth/signup/staff` creates an email-confirmed Supabase identity using the
server-only Admin API and a Pending application in the default business. It sends
no verification email and returns no session. Web registrations (`app: "admin"`)
always start as Customer; administrators choose the final Customer/Driver/Courier/
Manager role. Pending accounts remain blocked by every application auth path.

`STAFF_WEB_CONFIRMATION_URL` is no longer used and can be removed. No global
Supabase email setting or database migration is required. The separate verified
customer-portal registration endpoint retains its verification requirements.

Approval confirms older unverified applicants before committing approval. If
identity confirmation fails, the application stays pending. Ordinary managers
cannot list or approve applications; older tablet clients receive 403 for those
calls. Approval writes remain limited to the actor's own business. Tablet source
files are unchanged.

Customer approval may receive `customerProfileId` for explicit linking to an
active unlinked profile in the same business. Without a selection, a new profile
is created only when no normalized-phone match exists. Existing matches require
administrator selection; contacts and parcel history are not overwritten.
Customer accounts retain portal-only permissions.

Public registration is limited to ten attempts per IP per fifteen minutes per API
process. HTTP 429 includes Retry-After. The Supabase service key stays server-side.
