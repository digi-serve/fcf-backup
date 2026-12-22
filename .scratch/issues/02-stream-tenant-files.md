# 02: Stream tenant files into the run folder

Status: ready-for-agent
Type: AFK

## Parent

`.scratch/PRD.md` (FCF backup tool rewrite)

## What to build

Add the tenant's uploaded files to each run folder. After the DB dump, run `tar` inside the file processor container on the tenant's folder under `/data`, writing to stdout, and stream it through the same `zstd` stream helper into `files.tar.zst` on the host. Nothing is copied out first and no temp files are made.

If the tenant has no folder in the file processor container, that is not a failure. Write a valid empty archive instead (this matches the old script, which created the folder if it was missing).

The manifest is still written last, and now records the size and step time for both files, so a run folder fully describes one night's backup.

## Acceptance criteria

- [ ] A real run writes `db.sql.zst`, `files.tar.zst` and then `manifest.json` in the run folder.
- [ ] `files.tar.zst` unpacks with `zstd -d` and `tar -x` to the tenant's files as they are in the container.
- [ ] A tenant with no folder under `/data` gives an empty but valid archive, and the run counts as success.
- [ ] A `tar` failure (other than a missing folder) fails the try and removes only this run's folder.
- [ ] The manifest lists the byte size and duration of both the DB step and the files step.
- [ ] The log shows how long the files step took.
- [ ] The DB dump and the files are in separate files, so the DB can be restored without opening the files archive.

## Blocked by

- 01-tracer-bullet-db-backup.md

## User stories covered

26, 28, 29, 32, 33
