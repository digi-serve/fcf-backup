# 07: Dry-run mode

Status: ready-for-agent
Type: AFK

## Parent

`.scratch/PRD.md` (FCF backup tool rewrite)

## What to build

A `--dry-run` flag for safely checking a new server or a settings change.

A dry run does the same start-up work as a real run: loads and checks settings, checks `docker` and `zstd`, and finds the containers. Then it prints, for each tenant, what it would back up (DB name, file folder in the container, run folder it would write to) and what cleanup would delete, with reasons. The delete list comes from the same cleanup planner the real run uses.

A dry run writes, deletes and pings nothing. Settings or container errors still exit 1 so they are easy to spot.

## Acceptance criteria

- [ ] `--dry-run` checks settings, tools and containers, and reports any problem the same way a real run would.
- [ ] It prints each tenant's DB name, file folder and target run folder.
- [ ] It prints each folder cleanup would delete and why, using the same planner as a real run.
- [ ] It creates no folders or files, deletes nothing, runs no dump or tar, and sends no ping.
- [ ] Exit code is 0 when everything checks out, 1 otherwise.

## Blocked by

- 03-settings-checks-and-tests.md
- 05-cleanup-planner-and-tests.md

## User stories covered

40, 41
