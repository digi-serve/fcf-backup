# 05: Cleanup planner and deleting, with tests

Status: ready-for-agent
Type: AFK

## Parent

`.scratch/PRD.md` (FCF backup tool rewrite)

## What to build

Replace the old "delete any file older than N days" cleanup with safe, per-tenant cleanup that can never leave us with zero backups.

A cleanup planner takes a tenant's storage folder, the current time, the current run's folder name, and the retention settings (expiration in days, minimum backups to keep). It returns a list of folders to delete, each with a reason: `expired` or `broken`. It deletes nothing itself.

Rules:

- Only folders whose names match the run-folder pattern are looked at. Anything else (files, other folders) is never listed.
- A finished backup is a run folder with `manifest.json`. Finished backups older than the expiration are deleted, except the newest N finished backups, which are always kept no matter how old.
- A broken folder (no manifest) older than one day is deleted. Younger ones are left alone in case a run is still writing.
- The current run's folder is never a candidate.
- A missing or empty tenant folder gives an empty list.

The entry point runs cleanup only for tenants whose backup worked this run, deletes the planned list, and logs each deletion with its reason. A tenant that failed tonight keeps everything.

Unit tests use `node:test` and build real temp folder trees (no mocks).

## Acceptance criteria

- [ ] Cleanup runs only for tenants whose backup worked this run.
- [ ] The newest `MIN_BACKUPS_TO_KEEP` finished backups are always kept.
- [ ] Files and folders not made by this tool are never deleted.
- [ ] Each deleted folder is logged with its reason.
- [ ] Tests cover: nothing expired; some expired but protected by keep-newest; more finished backups than the keep number, all expired; broken folders younger and older than a day; foreign files and folders never listed; current run folder never listed; empty tenant folder; missing tenant folder.
- [ ] `npm test` and `npm run check` pass.

## Blocked by

- 01-tracer-bullet-db-backup.md

## User stories covered

2, 3, 4, 5, 6, 7, 49 (cleanup tests), 50
