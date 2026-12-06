# Dental API

Backend of the dental clinic management app (`../Dental-App`). NestJS 12, Prisma 7.10.0, MySQL 9.7.2.

## Requirements

- Node.js 24 or newer
- Docker (for the local MySQL container)

## First run

```bash
npm install
cp .env.example .env      # then set the two MySQL passwords, DATABASE_URL and JWT_SECRET
npm run db:up             # start MySQL and wait until it is healthy
npm run db:deploy         # apply the migrations
npm run db:generate       # generate the Prisma client into src/generated/prisma
npm run db:seed           # reference data (permissions, staff types...) and the dev clinic; no sample data
npm run clinic:create     # choose a new or existing clinic, then enter the admin details
npm run start:dev
```

The server listens on `PORT` (default 3000):

| URL | What |
|---|---|
| `/health` | Liveness and database check |
| `/api/docs` | Swagger UI, when `SWAGGER_ENABLED=true` |
| `/api/v1/...` | The API |

The app refuses to start if an environment variable is missing or malformed (`src/config/env.ts`) or if the database cannot be reached.

## Deploy to a server

GitHub Actions builds on pushes to `main` and on manual runs from `main`. It publishes the image to `ghcr.io/vitra-life/dental-api` and deploys that digest over SSH. The server checks `/health` and restores the previous container if the new one fails to start or become healthy. The single-container switch briefly interrupts traffic.

### One-time setup

1. Use a Linux server with Docker, Bash and `flock`, and an SSH account that can run Docker. Under that account, create the Docker network with `docker network create dental`. Use a MySQL address reachable from the network. For MySQL running in Docker on the same host, attach it to `dental` and use its container name in `DATABASE_URL`.
2. Create `~/.config/dental-api/api.env` owned by the SSH account with mode `0600`. Use Docker env-file syntax, with one unquoted `KEY=value` entry per line. Set `DATABASE_URL`, `JWT_SECRET` (at least 32 characters), and `CORS_ORIGINS` (the frontend origin). The deployment sets `NODE_ENV=production` and `PORT=3000`.
3. If the GHCR package is private, log in to `ghcr.io` as the SSH account using a classic GitHub personal access token with `read:packages` and access to the package. Run `docker login ghcr.io -u YOUR_GITHUB_USERNAME` and enter the token at the password prompt.
4. In GitHub Actions settings, set repository variables `DEPLOY_HOST` and `DEPLOY_USER`. The runner defaults to x64. Set `DEPLOY_PORT` if SSH uses a port other than `22`, and set `DEPLOY_RUNNER=ubuntu-24.04-arm` for an ARM64 server. Add `DEPLOY_SSH_KEY` as a secret using a passphrase-free key whose public key is authorized on the server. Add `DEPLOY_KNOWN_HOSTS` with the verified SSH host-key entry for that address and port.
5. Point the server's HTTPS reverse proxy to `http://127.0.0.1:3000`. To check the service from the server, run `curl -fsS http://127.0.0.1:3000/health`.

### Manual migrations

Before the first deployment, and before deploying a release that requires a schema change, run the migrations from a checkout of that release on the server. Use a database account with permission to apply the migrations.

```bash
docker build --target maintenance -t dental-api-maintenance .
docker run --rm --network dental --env-file "$HOME/.config/dental-api/api.env" \
  dental-api-maintenance npm run db:deploy
```

Use a separate env file in the migration command if you have a separate database account for schema changes. To initialize reference data or apply catalogue updates, run `npm run db:seed` in the maintenance image with the production env file. The GitHub Actions workflow and API startup leave these database operations manual.

After applying migrations, run `npm run clinic:create` from the running API container's terminal to set up a clinic and its first admin.

## Commands

```bash
npm run start:dev     # watch mode
npm run build         # generates the Prisma client, then compiles to dist/
npm run start:prod    # node dist/main
npm run typecheck
npm run lint
npm run format
npm test              # unit tests (*.spec.ts)
npm run test:e2e      # end-to-end tests (test/*.e2e-spec.ts), needs MySQL running

npm run db:up         # start MySQL
npm run db:down       # stop it (data is kept in a Docker volume)
npm run db:migrate    # create and apply a migration after editing prisma/schema/
npm run db:deploy     # manually apply existing migrations
npm run db:generate   # regenerate the Prisma client
npm run db:seed       # sync reference data (safe in production); outside production also the dev clinic
npm run clinic:create # a clinic (or select an existing one) and its first admin
npm run db:studio     # browse the data
```

The generated Prisma client (`src/generated/prisma`) is git-ignored. Run `npm run db:generate` after `npm install` and after every schema change; `npm run build` does it for you.

## Layout

```
prisma/
  schema/                data model, one file per area (snake_case fields, returned as-is by the API)
    base.prisma          generator, datasource, Clinic
    clients.prisma
    catalog.prisma       services
    scheduling.prisma    appointments
    identity.prisma      users, auth_sessions, clinic_memberships
    access.prisma        workspaces, workspace_permissions, permissions, permission templates
    staff.prisma         staff types, doctor profiles, relationship types, staff assignments
    audit.prisma         audit_logs
  migrations/            SQL migrations, committed
  seed.ts                `npm run db:seed`
scripts/clinic-create.ts `npm run clinic:create`
prisma7.config.ts        Prisma CLI config; loads .env
docker-compose.yml       local MySQL
src/
  main.ts                bootstrap: logger, helmet, CORS, Swagger
  app.setup.ts           route prefix and versioning, shared with the e2e tests
  app.module.ts          root module; global validation pipe and exception filter
  core/                  app-wide infrastructure, wired once in AppModule
    config/              environment schema
    prisma/              PrismaService (global)
    logger/              request logging and request ids
    http/                AllExceptionsFilter, ErrorResponseDto, request validation
    health/              /health
  common/                building blocks shared by two or more features
    auth/                AuthGuard (global), PermissionGuard, decorators, the permission catalogue,
                         workspace visibility (access-scope.ts), delegation, passwords and tokens
    clinic/              @ClinicScoped(), @ClinicId(): the active workspace's clinic
    workspace/           WorkspaceGuard (the session's active workspace), workspace labels
    audit/               audit(): writes audit_logs
    staff/               doctor lookups shared by appointments and staff
    dto/                 pagination
    validators/          mobile, national id, dates, money, uuid, digit and trim transforms
  modules/               features, grouped by business area
    clients/             /api/v1/clients
    catalog/services/    /api/v1/services
    scheduling/appointments/  /api/v1/appointments (edit, status changes, cancel)
    identity/auth/       /api/v1/auth (login, refresh, switch-clinic, me, change-password, logout)
    access/              /api/v1/permission-templates, /permissions, /staff-types, /relationship-types,
                         /audit-logs; reference-data.ts (catalogue sync, old codes → new items)
    staff/               /api/v1/staff (incl. reset-password), /workspaces, /doctors
test/                    end-to-end tests, mirroring src/modules
  support/               app, clinic and request helpers
```

## Where code goes

1. **A feature folder holds everything for that feature:** `x.module.ts`, `x.controller.ts`, `x.service.ts`, `dto/`, and any logic files with their `.spec.ts` beside them.
2. **An area folder** (`scheduling/`, later `billing/`, `lab/`, `sms/`, `clinical/`) only groups features. Each feature keeps its own Nest module, and `AppModule` imports it.
3. **A feature may import from `common/` and `core/`.** It uses another feature only through that feature's exported service, never its DTOs or private files.
4. **`common/` holds only code used by two or more features.** Code used by one feature lives in that feature (for example `modules/clients/blood-type.ts`).
5. **`core/` is infrastructure features don't change:** config, database, logging, the HTTP error format, health.
6. **New models** go in the `prisma/schema/` file of their area; a new area gets a new file.

## Conventions

- **ES modules:** relative imports end in `.js`.
- **JSON is snake_case**, in requests and responses.
- **Errors** all have the shape of `ErrorResponseDto`: `status_code`, `error`, `message`, optional `details`, `path`, `request_id`, `timestamp`. Throw Nest's HTTP exceptions; do not build error bodies by hand.
- **No foreign keys, triggers or views.** Every table stands alone, so it can be moved or exported by itself. Models have plain id columns and no `@relation`; services check that referenced rows exist in the same clinic, and join in code. Index every id column you look up by.
- **Login:** `POST /api/v1/auth/login` with mobile and password returns a 15-minute access token (`Authorization: Bearer …`) and a refresh token that is replaced on every `POST /auth/refresh`. Five wrong passwords lock the account for 15 minutes. Every route needs a token unless marked `@Public()`.
- **Clinic sessions:** A session selects a clinic membership. Login selects the only eligible clinic automatically. With multiple clinics, call `POST /api/v1/auth/switch-clinic` with `clinic_id`. The API checks membership, clinic and assignment activity on each protected request.
- **Permissions:** `src/common/auth/permission-catalog.ts` lists every action as one `resource.action` item, in groups; `npm run db:seed` copies it into `permissions` (and moves grants on the old tree codes onto the new items). Grants belong to a workspace and start empty; an admin workspace holds every item. A route declares `@RequirePermission(P.someAction)` (several codes = any of them).
- **Visibility:** For each action, combine the doctors covered by that member’s active assignments. A clinic-wide grant applies to that action across the clinic. Clients are associated through their registration doctor and non-deleted appointments. Use the shared helpers in `access-scope.ts` for lists, details and mutations.
- **Granting:** nobody can grant a permission they don't hold (`grants.ts`). Templates are a clinic's reusable sets; applying one copies its items into a workspace. Only an admin can create or change admin workspaces, and the clinic always keeps one active admin workspace.
- **Audit:** call `audit()` for sensitive changes (memberships, workspaces and their grants, templates, client updates and deletions, appointment cancellations and deletions).
- **Dates:** date-times are ISO 8601 with a time zone and are returned in UTC. Date-only fields (`birth_date`) are `YYYY-MM-DD`.
- **Money** is integer Rial.
- **Updates** are `PATCH` with any subset of fields; `null` clears an optional field and is rejected for a required one.
- **Validation:** DTO classes with `class-validator` decorators. Fields the DTO does not declare are rejected.
- **Request ids:** every response carries `x-request-id`; the same id is on every log line of that request.
- **Dependency versions are pinned exactly** (`npm install --save-exact`).
