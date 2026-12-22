# 04: Retry runner and keeping tenants separate, with tests

Status: ready-for-agent
Type: AFK

## Parent

`.scratch/PRD.md` (FCF backup tool rewrite)

## What to build

Make brief problems (like a busy DB) not cost a night's backup, and make one tenant's problem not cost the others.

A generic retry runner takes a task, a number of tries and a wait function. It returns success or the final error, plus a record of each try (when, and the error if it failed). Only the final failure counts as a failure. It waits between tries, not after the last one.

The entry point runs each tenant through the retry runner, using the tries and wait settings (defaults 3 tries, 30 seconds). Each failed try removes only its own unfinished run folder before the next try. A tenant that fails every try is recorded as failed, and the run moves on to the next tenant. The result of the run is a per-tenant outcome list that later slices (cleanup, ping) use.

Unit tests for the retry runner use `node:test` and a fake wait function so they run instantly.

## Acceptance criteria

- [ ] A tenant that fails once and then works is logged as a success, with the failed try in the log.
- [ ] A tenant that fails every try is reported as failed once, with the final error.
- [ ] Each failed try removes only its own run folder. Finished backups are never touched.
- [ ] One tenant failing every try does not stop the other tenants from being backed up.
- [ ] The number of tries and the wait time come from settings.
- [ ] Exit code is 0 only if every tenant worked, else 1.
- [ ] Tests cover: success on the first try; failure then success (success, with the failed try recorded); failure on every try (final error reported once); the right number of waits between tries.
- [ ] `npm test` and `npm run check` pass.

## Blocked by

- 01-tracer-bullet-db-backup.md

## User stories covered

1, 16, 17, 18, 49 (retry tests)
