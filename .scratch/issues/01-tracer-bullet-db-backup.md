# 01: Tracer bullet: back up one tenant's DB from start to finish

Status: ready-for-agent
Type: AFK

## Parent

`.scratch/PRD.md` (FCF backup tool rewrite)

## What to build

The first thin path through the new TypeScript tool. Running the entry point with Node 24 (no build step) backs up the DB of the tenants in `.env` into a new run folder and exits 0 on success or 1 on failure.

This slice sets up the project and every layer the later slices build on:

- Move the old script into a `legacy` folder, unchanged, so it can still be run during the rollout week.
- `package.json` with no runtime dependencies. Dev dependencies are only `typescript` and `@types/node`. Add a `check` script (type check, no emit) and a `test` script (Node's built-in test runner). Add a `tsconfig` that fits Node's type stripping: no enums, no namespaces, no constructor parameter properties.
- Settings: enough to run. That means AppBuilder path, storage path and tenant list from `.env`, plus DB user, password and database name from the AppBuilder config file. Load `.env` with Node's built-in env-file flag. Keep the settings loader pure (env object + config object in, typed settings out) with a thin wrapper that loads the CommonJS config file. Full checks come in issue 03.
- Logger: timestamped lines and a step timer. It never prints secrets.
- Docker helper: find a container by name filter (`docker ps --filter name=...`) and require exactly one match, or stop with an error. Run commands in a container with an argument list, never a shell string. Pass chosen env variables through by name only (`-e MYSQL_PWD` with no value), so the password never shows in logs or `ps`.
- Stream helper: run a command, pipe its stdout through `zstd` using all cores into a file, and report bytes written, time taken, and any failure from either side of the pipe, including stderr text.
- Tenant backup: make the run folder (`<storage>/<tenant uuid>/<UTC ISO start time with colons as dots>`), stream `mysqldump --single-transaction --quick --max_allowed_packet=512M` for database `<appbuilder db>-<tenant uuid>` into `db.sql.zst`, then write `manifest.json` last. The manifest records the tenant, start and end time, file sizes, step durations and tool version. On failure, remove only this run's folder.
- Entry point: wires the above together and sets the exit code.

## Acceptance criteria

- [ ] The old script sits in a `legacy` folder and still runs as before.
- [ ] `npm run check` passes with no emitted files.
- [ ] `npm test` runs (even if there are no tests yet) using only Node built-ins.
- [ ] The tool runs with `node` on the `.ts` entry point directly. No compile step, no `dist` folder.
- [ ] Nothing is listed under `dependencies` in `package.json`. `dotenv` and `shelljs` are gone.
- [ ] A real run writes `<storage>/<uuid>/<run time>/db.sql.zst` and then `manifest.json`.
- [ ] The DB dump streams straight to the host. No temp file is written inside the DB container.
- [ ] The DB password does not appear in any log line or in the process list during a run.
- [ ] Zero or several matching containers stop the run with an error before any backup starts.
- [ ] A failed dump removes only its own run folder. Other folders for that tenant are untouched.
- [ ] Every log line has a timestamp, and each step logs how long it took.
- [ ] Exit code is 0 when the backup worked and 1 when it did not.
- [ ] Every command is run with an argument list. No shell strings anywhere.

## Blocked by

None - can start immediately

## User stories covered

10, 12, 13, 24, 25, 27, 30, 31, 39, 42, 43, 45, 46, 47, 48
