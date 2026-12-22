# FCF backup refactor plan

As of 2026-12-22. Setup, cron and restore steps are in `README.md`. The full requirements are in `PRD.md` next to this file.

## Summary

We are rewriting the FCF backup script in TypeScript with zero runtime dependencies, fixing the bugs below, and making it faster and safe to run from cron.

The tool backs up AppBuilder tenants that run in Docker. For each tenant it dumps the MySQL database from the `_db` container and copies the tenant's uploaded files from the `_file_processor` container. Then it pings Healthchecks.io and deletes old backups.

Goals:

- Fix the bugs, including one that deletes old backups.
- Clean structure with small modules that each do one job.
- TypeScript, run straight by Node with no build step.
- No runtime dependencies (drop `dotenv` and `shelljs`).
- Faster runs, with timing for each step so we can see what is slow.
- Safe to run from cron: no overlapping runs, clear logs, one ping per run.

## Bugs being fixed

The worst bug can delete every old backup for a tenant after one failed run.

| Bug | What goes wrong | Fix |
| --- | --- | --- |
| Failed run deletes old backups | `rm -rf <tenant>*` also matches `<tenant>_<date>.tar.gz`, so all older archives go | On failure, remove only this run's temp folder. Never touch finished backups. |
| DB password in logs | The full `mysqldump` command, password included, is printed every run | Pass the password with `docker exec -e MYSQL_PWD`. Never log it. |
| False fail pings | Every failed try is recorded, so a retry that works still sends "fail" | Report a tenant as failed only if all 3 tries fail. |
| Fragile container lookup | `docker ps \| grep _db` can match two containers (IDs glued together) or none (empty ID used anyway) | Use `docker ps --filter name=_db` and require exactly one match. |
| Hard-coded tenant list | Tenant UUIDs live in the code, so changing them needs a code edit | Read `TENANT_UUIDS` from `.env`. |
| Cleanup can leave zero backups | Old files are deleted every run, even when backups fail | Clean up only after a good backup, and always keep the newest 3. |
| Cleanup deletes any file | `find $STORAGE_PATH -mtime +N -delete` removes anything there | Only delete folders that match our own naming pattern. |

## Decisions

| Topic | Decision | Why |
| --- | --- | --- |
| Scope | Fix bugs as part of the refactor | Copying buggy behavior on purpose makes no sense |
| Tenant list | `TENANT_UUIDS` in `.env`, comma separated | Someone chose to skip some tenants. A list keeps that choice clear. |
| Language | TypeScript, run directly by Node 24 LTS (`node src/main.ts`) | No build step, so the server can't run stale compiled code |
| Type check | `tsc --noEmit` during development only | Catches type errors without making a `dist/` folder |
| Dependencies | Remove `dotenv` and `shelljs`. Dev only: `typescript`, `@types/node` | Node has `--env-file` and `child_process.execFile` built in |
| DB credentials | Keep reading `${AB_PATH}/config/local.js` | One source of truth. Password changes in AppBuilder just work. |
| Containers | `docker ps --filter name=_db` and `name=_file_processor`, exactly one match each | Stops on a clear error instead of using a bad ID |
| Retries | 3 tries per tenant, 30 seconds apart. One tenant failing does not stop the others. | Retrying right away rarely helps |
| DB dump | Stream `mysqldump --single-transaction --quick` straight to a `zstd` file on the host | One pass, no table locks, no copy inside the container |
| Files | Stream `tar` out of the file processor container straight into `zstd` | One pass instead of copy, tar, then delete |
| Compression | `zstd` using all CPU cores | Much faster than single-core `gzip` |
| Timing | Log how long each step takes, and save it in `manifest.json` | Shows where time goes before we decide on rsync |
| Backup layout | One folder per tenant per run, holding `db.sql.zst`, `files.tar.zst`, `manifest.json` | Restore the DB alone without opening a big archive |
| Finished marker | `manifest.json` is written last. No manifest means a broken run. | Half-written backups never look real |
| Retention | Per tenant, only after a good run: delete finished backups older than `FILE_EXPIRATION_IN_DAYS`, always keep the newest `MIN_BACKUPS_TO_KEEP` (3). Delete broken folders older than 1 day. | Failing runs can never wipe out the last good backups |
| Overlap | `run.sh` wraps the run in `flock -n` | A slow run can't collide with the next one. The lock clears even after a crash. |
| Healthchecks | One ping per run: success, or `/fail` with a short summary | A skipped run (lock held) is not a failure. Healthchecks alerts on a missing ping anyway. |
| Offsite copy | Not part of this tool. A separate sync job (for example `rclone`) can come later and skip folders with no `manifest.json`. | Keeps this tool focused. Not built for now. |
| Testing | Unit tests with built-in `node:test` for cleanup, retry and settings logic. No Docker mocks. | Cleanup is the code that deletes things, so it gets the most tests |
| Dry run | `--dry-run` flag: checks settings, finds containers, prints what it would back up and delete, changes nothing | Safe first run on the server, and after any settings change |
| Rollout | Run the new tool next to the old one for one week, at a different time, into a different `STORAGE_PATH`. Compare daily and do one test restore, then remove the old cron line. | Proves it works on real data before the old script goes away |
| Version control | No git for now. The old script is kept as `legacy/index.js` until the rollout week is over. | The old version stays easy to run and compare |

## Project layout and how a run works

The single `index.js` becomes small modules, each with one job. `main.ts` wires them together and sets the exit code.

```
fcf-backup/
  run.sh            cron entry: cd, flock, node
  .env.example      every setting, with comments
  package.json      dev deps only, plus check and test scripts
  tsconfig.json     for tsc --noEmit
  legacy/
    index.js        old script, kept until the rollout week is over
  test/
    retention.test.ts
    config.test.ts
    retry.test.ts
  src/
    main.ts         runs every tenant, pings, exits 0 or 1
    config.ts       reads .env and AppBuilder config, checks them
    docker.ts       finds containers, runs docker exec
    pipe.ts         streams a command into zstd and a file
    backup.ts       backs up one tenant into a run folder
    retention.ts    deletes old and broken backups
    healthcheck.ts  sends the success or fail ping
    log.ts          timestamped log lines, step timing
```

Backups on disk:

```
$STORAGE_PATH/
  8c793a26-b8f9-438a-ae6d-4a244c43d97d/
    2026-12-22T02.00.00Z/
      db.sql.zst
      files.tar.zst
      manifest.json
```

One run, step by step:

1. `run.sh` takes the lock. If another run holds it, it exits quietly.
2. Load and check settings: `.env` values, DB user, password and name from AppBuilder, and that `docker` and `zstd` exist.
3. Find the `_db` and `_file_processor` containers. Stop with a fail ping unless each has exactly one match.
4. For each tenant in `TENANT_UUIDS`, up to 3 tries, 30 seconds apart:
    1. Make the run folder.
    2. Stream the DB: `docker exec -e MYSQL_PWD <db> mysqldump --single-transaction --quick --max_allowed_packet=512M -u <user> <db>-<uuid>` into `zstd -T0` into `db.sql.zst`.
    3. Stream the files: `docker exec <fp> tar -cf - -C /data <uuid>` into `zstd -T0` into `files.tar.zst`.
    4. Write `manifest.json` with sizes and step times.
    5. If any step fails, delete this run folder only, then retry.
5. For each tenant that worked, run cleanup.
6. Send one Healthchecks ping. Exit 0 if every tenant worked, else exit 1.

`-e MYSQL_PWD` with no value tells Docker to copy the variable from our own process, so the password never shows up in `ps` or the logs.

## Setup, cron and restore

These live in `README.md` in the project root, since they describe how to run the tool rather than the plan.

## Open items

- [ ] Confirm the server's Node version, and upgrade to 24 LTS if it is older than 22.18.
- [ ] Confirm `zstd` is installed, or install it.
- [ ] Confirm the cron schedule (this plan assumes daily at 02:00).
- [ ] Find out why the main FCF tenant (`ddcce6b0-2832-4fd9-b3ba-597170092f83`) is not backed up, and decide if it should be.
- [ ] Confirm the file processor container has `tar` (it should).
- [ ] Confirm nothing else reads the old `.tar.gz` files, like an offsite sync job.
- [ ] After a week of step timings, decide whether to switch file backups to `rsync` with hard-link snapshots.
- [ ] Do a test restore during the rollout week.
- [ ] After the rollout week, remove the old cron line and `legacy/index.js`.
- [ ] Later: set up an offsite sync job so backups don't live only on this server.
- [ ] Later: put the project in git.
