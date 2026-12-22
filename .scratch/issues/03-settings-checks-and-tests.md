# 03: Full settings checks and tests

Status: ready-for-agent
Type: AFK

## Parent

`.scratch/PRD.md` (FCF backup tool rewrite)

## What to build

Make bad settings fail early and clearly, before any backup starts.

Settings loader (pure: plain env object + AppBuilder config object in, one typed settings object or one error out):

- Required: AppBuilder path, storage path, tenant UUID list (comma separated), expiration in days.
- Optional with defaults: Healthchecks URL, minimum backups to keep (3), number of tries (3), retry wait in seconds (30), DB container filter (`_db`), file processor container filter (`_file_processor`).
- Tenant list: trim spaces, drop empty entries, and reject anything that isn't a valid UUID.
- Numbers must be numeric and sensible (for example, positive where it matters).
- DB user, password and database name must exist in the AppBuilder config.
- Collect every problem and report them all in one error, not just the first.

Start-up checks:

- `docker` and `zstd` must be on the `PATH`, or the run stops with a clear error.
- The container lookup uses the filters from settings. When a filter finds zero or several containers, the error names the filter and lists the matched container names.

Also add `.env.example` listing every setting with a short comment, and remove the old `NODE_ENV` check around loading `.env`.

Unit tests for the settings loader use `node:test` and plain objects, with no file or Docker access.

## Acceptance criteria

- [ ] Changing `TENANT_UUIDS` in `.env` changes which tenants are backed up, with no code change.
- [ ] A typo in a tenant UUID stops the run with an error naming the bad entry.
- [ ] Container filters can be changed in `.env`.
- [ ] Zero or several container matches give an error that names the filter and the matched containers.
- [ ] A missing `docker` or `zstd` gives a clear error at start.
- [ ] A missing AppBuilder config file, or one without DB user, password or name, gives a clear error saying what is missing.
- [ ] `.env.example` lists every setting with a comment.
- [ ] Tests cover: all valid; missing required values; a bad UUID in the list; extra spaces and empty entries in the list; non-numeric numbers; defaults applied; missing DB user, password or name; several problems reported together in one error.
- [ ] `npm test` and `npm run check` pass.

## Blocked by

- 01-tracer-bullet-db-backup.md

## User stories covered

8, 9, 11, 14, 15, 37, 44, 49 (settings tests)
