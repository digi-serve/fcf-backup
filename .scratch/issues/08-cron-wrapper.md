# 08: Cron wrapper and README update

Status: ready-for-agent
Type: AFK

## Parent

`.scratch/PRD.md` (FCF backup tool rewrite)

## What to build

A small shell wrapper that makes the tool safe to call from cron.

The wrapper:

- Sets its own `PATH` so `node`, `docker`, `zstd` and `flock` are found under cron's small setup.
- Changes to the tool's own folder, wherever it is called from.
- Runs the entry point with Node's env-file flag pointing at `.env`, under `flock -n`, so if the last run is still going this one exits right away, quietly, with no ping.
- Passes extra arguments through (for example `--dry-run`).

Because `flock` holds the lock on an open file, the lock clears by itself if the tool crashes.

Update `README.md` with the crontab line (stdout and stderr to a log file), a logrotate example, and how to run a dry run with the wrapper.

## Acceptance criteria

- [ ] Running the wrapper from any folder, with a bare cron-like env (`env -i`), runs the tool correctly.
- [ ] Starting a second copy while the first is running exits right away with no backup and no ping.
- [ ] After the tool is killed mid-run, the next run starts with no manual lock cleanup.
- [ ] Arguments like `--dry-run` reach the tool.
- [ ] The README shows the crontab line, the logrotate example, and the dry-run command.

## Blocked by

- 01-tracer-bullet-db-backup.md

## User stories covered

21, 34, 35, 36
