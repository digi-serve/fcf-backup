# PRD: FCF backup tool rewrite

As of 2026-12-22. Setup, cron and restore steps are in `README.md` in the project root. Bugs, decisions and open items are in `PLAN.md` next to this file.

## Problem Statement

We run a nightly cron script that backs up AppBuilder tenants (right now only FCF HR) from Docker containers. For each tenant it dumps the MySQL database and copies the uploaded files, then pings Healthchecks.io and deletes old backups.

The script works most nights, but we can't trust it:

- **One failed run can wipe our backups.** When a backup fails, its cleanup step also matches every older archive for that tenant and deletes them all.
- **If backups keep failing, cleanup can leave us with nothing.** Old backups are deleted every night by age, even when no new backup was made.
- **It leaks the database password.** The full dump command, password included, is printed to the log every night.
- **Its alerts are wrong.** If one try fails and a retry works, it still reports "fail." So we learn to ignore red pings.
- **It can back up the wrong thing, or nothing.** It finds containers with a loose text match. Two matches get glued into one bad ID, and zero matches give an empty ID that it uses anyway.
- **Tenants are hard-coded.** Changing which tenants get backed up means editing code.
- **It is slow.** Every byte is written several times: the dump inside the container, a copy out, a copy of all the files, a gzip archive on one CPU core, then deleting the copies.
- **It is hard to change.** It's one file full of nested shell strings with escaped quotes, plus two dependencies (`dotenv`, `shelljs`) that Node now does itself.
- **Cron can trip it up.** Nothing stops two runs from overlapping, and cron's small `PATH` and working folder aren't handled.

## Solution

Rewrite the tool in TypeScript as a set of small modules, run directly by Node 24 LTS with no build step and no runtime dependencies.

From the operator's point of view:

- Each night, each tenant listed in `.env` gets a folder for that run, holding a compressed DB dump, a compressed archive of its files, and a `manifest.json` that marks it as finished and records sizes and step timings.
- A failed try cleans up only its own unfinished folder, waits, and tries again, up to 3 times. Finished backups are never touched by a failure.
- Old backups are deleted only after a tenant's backup works that night, and the newest few are always kept.
- One Healthchecks ping per run: green if every tenant worked, red with a short summary if any tenant failed all its tries.
- The password never appears in logs or the process list.
- The tool stops with a clear error and a red ping if settings are wrong or the containers can't be found clearly.
- A small wrapper script makes it safe to call from cron: it sets `PATH`, moves to the right folder, and skips the run if the last one is still going.
- A dry-run mode shows what would be backed up and deleted, and changes nothing.
- The log shows how long each step took, so we can find out what is slow.

## User Stories

1. As the server operator, I want failed backups to never delete finished backups, so that one bad night can't wipe our history.
2. As the server operator, I want old backups deleted only after that tenant's backup worked tonight, so that a string of failures can't leave us with zero backups.
3. As the server operator, I want the newest few finished backups kept no matter how old they are, so that we always have something to restore.
4. As the server operator, I want to set how many backups are always kept, so that I can trade disk space for safety.
5. As the server operator, I want to set how many days backups are kept, so that disk use stays under control.
6. As the server operator, I want cleanup to touch only folders this tool created, so that other files in the storage folder are safe.
7. As the server operator, I want broken leftover folders (no manifest) older than a day removed, so that failed runs don't slowly fill the disk.
8. As the server operator, I want the tenant list in `.env`, so that I can add or remove a tenant without changing code.
9. As the server operator, I want a clear error if a tenant ID in `.env` isn't a valid UUID, so that typos are caught before a run quietly skips a tenant.
10. As the server operator, I want the DB username, password and database name read from the AppBuilder config, so that a password change in AppBuilder doesn't break backups.
11. As the server operator, I want a clear error if the AppBuilder config is missing or lacks DB details, so that I know exactly what to fix.
12. As the server operator, I want the DB password kept out of logs and the process list, so that anyone who can read logs or run `ps` can't see it.
13. As the server operator, I want the tool to find the DB and file processor containers by name filter and require exactly one match each, so that it never backs up the wrong container or uses an empty ID.
14. As the server operator, I want to change the container name filters in `.env`, so that it keeps working if the Docker stack is renamed.
15. As the server operator, I want a clear error naming the matched containers when the filter finds zero or several, so that I can fix the filter quickly.
16. As the server operator, I want each tenant tried up to 3 times with a wait between tries, so that brief problems like a busy DB don't cause a failed night.
17. As the server operator, I want to set the number of tries and the wait time, so that I can tune retries for our server.
18. As the server operator, I want one tenant's failure not to stop the other tenants, so that one problem doesn't cost us every backup.
19. As the person on call, I want a green ping when every tenant worked, even if some needed a retry, so that red pings always mean a real problem.
20. As the person on call, I want a red ping with a short summary of which tenants failed and why, so that I can start fixing it from the alert.
21. As the person on call, I want a skipped run (last run still going) not to send a red ping, so that I'm not paged for something that isn't broken.
22. As the person on call, I want Healthchecks to alert me when no ping arrives at all, so that a crashed or never-started run still gets noticed.
23. As the server operator, I want a warning in the log if no Healthchecks URL is set, so that I know alerts are off.
24. As the server operator, I want the DB dump streamed straight from the container into a compressed file on the host, so that it's written once instead of several times.
25. As the server operator, I want the dump taken as a steady snapshot without locking tables, so that AppBuilder keeps working normally during backups.
26. As the server operator, I want tenant files streamed straight out of the container into a compressed archive, so that we skip the copy, archive, delete cycle.
27. As the server operator, I want compression to use all CPU cores, so that backups finish faster.
28. As the server operator, I want each step's time in the log and in the manifest, so that I can see which part is slow before deciding on bigger changes.
29. As the server operator, I want each backup's file sizes in the manifest, so that I can spot a backup that's suddenly much smaller than usual.
30. As the server operator, I want unfinished output written so it never looks like a finished backup, so that I never restore from a half-written file.
31. As the server operator, I want each run in its own folder per tenant, named by time, so that I can find and restore one night easily.
32. As the person restoring, I want the DB dump and the files in separate files, so that I can restore just the DB without opening a big archive.
33. As the person restoring, I want the manifest to tell me if a backup is complete, so that I pick a good one.
34. As the server operator, I want overlapping runs prevented, so that a slow run can't collide with the next night's run.
35. As the server operator, I want the overlap lock to clear even if the tool crashes, so that I never have to remove a stale lock by hand.
36. As the server operator, I want the cron wrapper to set its own `PATH` and working folder, so that cron's small setup doesn't break it.
37. As the server operator, I want the tool to check at start that `docker` and `zstd` are available, so that a missing tool gives a clear error and a red ping.
38. As the server operator, I want exit code 0 when every tenant worked and 1 otherwise, so that cron and other tools can tell success from failure.
39. As the server operator, I want timestamped log lines, so that I can follow a run in the cron log.
40. As the server operator, I want a dry-run mode that checks settings, finds containers, and prints what it would back up and delete, so that I can safely check a new setup or a settings change.
41. As the server operator, I want the dry run to use the same cleanup logic as a real run, so that what it shows is what would really happen.
42. As the server operator, I want no `npm install` needed on the server, so that deploys are just copying files.
43. As the server operator, I want the tool to run `.ts` files directly with Node, so that the server can never run stale compiled code.
44. As the server operator, I want a `.env.example` listing every setting with comments, so that setting up a new server is easy.
45. As the server operator, I want the old script kept next to the new one during the rollout week, so that I can run both and compare.
46. As a developer, I want the code split into small modules that each do one job, so that I can change one part without reading all of it.
47. As a developer, I want commands run with argument lists instead of shell strings, so that there's no quoting mess and no shell injection risk.
48. As a developer, I want TypeScript types checked by a single command, so that type mistakes are caught before deploy.
49. As a developer, I want fast unit tests for cleanup, settings and retry logic with no extra dependencies, so that the risky decisions are checked on every change.
50. As a developer, I want the cleanup decision split from the actual deleting, so that it can be tested against real temp folders without risk.

## Implementation Decisions

**Runtime and dependencies**

- TypeScript, run directly by Node 24 LTS (at least 22.18) using Node's built-in type stripping. No build step and no compiled output.
- Types are checked with the TypeScript compiler in no-emit mode during development only.
- No runtime dependencies. `dotenv` is replaced by Node's built-in env-file flag. `shelljs` is replaced by Node's child process and file system APIs.
- Dev dependencies only: `typescript` and `@types/node`.
- The code only uses TypeScript syntax that type stripping supports. That means no enums, no namespaces, and no constructor parameter properties.

**Modules**

- **Entry point:** reads arguments (including dry-run), loads settings, finds containers, runs each tenant through the retry runner, runs cleanup for tenants that worked, sends the ping, and sets the exit code.
- **Settings loader:** takes the raw env values and the loaded AppBuilder config object, and returns one checked, typed settings object or a clear error listing every problem. It owns defaults (keep at least 3, 3 tries, 30-second wait, container filters `_db` and `_file_processor`). Loading the AppBuilder config file (CommonJS) happens in a thin wrapper around it, so the loader stays pure.
- **Docker helper:** finds a container by name filter and requires exactly one match. Runs commands inside a container with arguments as a list, and passes chosen env variables through from our own process by name only (never by value on the command line).
- **Stream helper:** runs a command, pipes its output through zstd using all cores into a file, and reports bytes written, time taken, and any failure from either side of the pipe, including stderr text.
- **Tenant backup:** for one tenant, makes the run folder, streams the DB dump, streams the files archive, then writes the manifest last. On any failure it removes only its own run folder.
- **Retry runner:** generic. Takes a task, a number of tries, and a wait function. Returns success or the final error, plus a record of each try. Only the final failure counts as a failure.
- **Cleanup planner:** takes a tenant's storage folder, the current time, and the retention settings. Returns a list of folders to delete, each with a reason (expired, or broken leftover). The real run deletes that list. Dry run prints it.
- **Healthcheck client:** sends one success ping, or one fail ping with a short body that summarizes failed tenants. A network error is logged and doesn't change the exit code.
- **Logger:** timestamped lines and a step timer. Never prints secrets.

**Backup layout and manifest**

- One folder per tenant, and inside it one folder per run, named by the run's start time in UTC (ISO format, with colons replaced by dots).
- Each run folder holds the compressed DB dump, the compressed files archive, and a manifest.
- The manifest is written last, and its presence is what marks a run as finished. It records the tenant, start and end time, each file's size, each step's duration, and the tool version.
- The cleanup planner only looks at folders whose names match the run-folder pattern.

**Commands**

- The DB dump runs `mysqldump` inside the DB container with single-transaction and quick mode, and the same max packet size as today (512M). The password reaches it through the `MYSQL_PWD` env variable, passed by name.
- The DB name keeps today's pattern: the AppBuilder database name, a dash, then the tenant UUID.
- The files archive runs `tar` inside the file processor container on the tenant's folder under `/data`, writing to standard output.
- A missing tenant folder in the file processor means an empty files archive, not a failure, which matches today's behavior of creating the folder if it's missing.

**Cleanup rules**

- Runs per tenant, and only if that tenant's backup worked this run.
- Finished backups older than the expiration setting are deleted, except the newest N finished backups, which are always kept.
- Broken folders (no manifest) older than one day are deleted. The current run's folder is never a candidate.
- Anything not matching the run-folder pattern is never touched.

**Cron**

- A small shell wrapper sets `PATH`, changes to the tool's folder, and runs the entry point under `flock -n`, so an overlapping run exits right away.
- Crontab sends stdout and stderr to a log file, which logrotate rotates.

**Settings (env)**

- Required: AppBuilder path, storage path, tenant UUID list (comma separated), expiration in days.
- Optional: Healthchecks URL, minimum backups to keep, container name filters, number of tries, retry wait in seconds.
- The old `NODE_ENV` check around loading `.env` goes away. The wrapper always loads `.env`.

## Testing Decisions

**What makes a good test here**

- Tests check what a module decides from its inputs, not how it does it inside. A test should still pass after a refactor that keeps the behavior.
- No mocks of Docker or MySQL. Faking them would mostly test the fake. The real Docker path is checked by the dry run on the server and the rollout week.
- Tests use Node's built-in test runner and assertion library, so they need no extra dependencies.

**Seams (agreed)**

1. **Cleanup planner (highest priority).** Tests build real temporary folder trees with finished and broken runs of different ages, plus files and folders that don't match our naming. They check the returned delete list and reasons. Cases include: nothing expired; some expired but protected by the keep-newest rule; more finished backups than the keep number, all expired; broken folders younger and older than a day; foreign files never listed; an empty or missing tenant folder.
2. **Settings loader.** Tests pass plain env objects and AppBuilder config objects. Cases include: all valid; missing required values; a bad UUID in the list; extra spaces and empty entries in the list; non-numeric numbers; defaults applied; missing DB user, password or name in the AppBuilder config; every problem listed in one error rather than just the first.
3. **Retry runner.** Tests pass a fake wait function so they run instantly. Cases include: success on the first try; failure then success (counts as success, with the failed try recorded); failure on every try (final error reported once); the right number of waits between tries.

**Prior art**

- None in this codebase. There are no tests today. These will be the first.

**Outside unit tests**

- Dry run on the server before the first real run.
- Run the new tool next to the old one for one week, at a different time and into a different storage path. Compare the output daily, and do at least one test restore, before removing the old cron line.

## Out of Scope

- Copying backups off the server. A separate sync job may come later. The manifest marker is designed so that job can skip unfinished runs.
- Switching file backups to rsync with hard-link snapshots. We decide after a week of step timings.
- Finding tenants automatically from the database. The list stays in `.env`.
- Backing up the main FCF tenant. It stays off until someone confirms why it was turned off.
- Putting the project in git.
- Encrypting backups at rest.
- A restore command in the tool. Restore stays manual, as described in `README.md`.
- Moving the DB credentials out of the AppBuilder config.

## Further Notes

- Facts to confirm on the server before rollout: Node version, `zstd` installed, `tar` available in the file processor container, the cron schedule (assumed daily at 02:00), and that nothing else reads the old `.tar.gz` files.
- The backup format changes from one `.tar.gz` per tenant to a folder holding `zstd` files. Anyone restoring needs `zstd`.
- The old script stays as a legacy copy until the rollout week ends, and is then removed.
- No issue tracker is set up for this project, so this PRD lives in the project folder. The `ready-for-agent` label was not applied anywhere.
