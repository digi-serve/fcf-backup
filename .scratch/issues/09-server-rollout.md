# 09: Rollout on the server

Status: needs-human
Type: HITL (needs a person with server access, not an AFK agent)

## Parent

`.scratch/PRD.md` (FCF backup tool rewrite)

## What to build

Prove the new tool on the real server before the old one goes away.

1. Confirm the server facts: Node version (upgrade to 24 LTS if older than 22.18), `zstd` installed, `tar` available in the file processor container, the cron schedule (assumed daily at 02:00), and that nothing else reads the old `.tar.gz` files.
2. Copy the tool to the server and fill in `.env` from `.env.example`, with a different `STORAGE_PATH` from the old script.
3. Run the dry run through the wrapper and check the output.
4. Add a cron line for the new tool at a different time from the old one.
5. For one week, compare the old and new output each day: sizes, Healthchecks pings, and step timings.
6. Do at least one test restore of both the DB and the files, following `README.md`.
7. Remove the old cron line and the `legacy` folder.

## Acceptance criteria

- [ ] Server facts confirmed, and the open items in `PLAN.md` updated.
- [ ] Dry run on the server is clean.
- [ ] Seven nights of side-by-side runs with no unexplained differences.
- [ ] At least one test restore of the DB and files worked.
- [ ] Old cron line and `legacy` folder removed.
- [ ] Step timings from the week written down for the rsync decision (out of scope here).

## Blocked by

- 02-stream-tenant-files.md
- 06-healthchecks-ping.md
- 07-dry-run-mode.md
- 08-cron-wrapper.md

## User stories covered

Further Notes in the PRD, and the open items in `PLAN.md`
