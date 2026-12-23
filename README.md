# FCF backup

[![CI](https://github.com/digi-serve/fcf-backup/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/digi-serve/fcf-backup/actions/workflows/ci.yml)

Nightly backups for AppBuilder tenants that run in Docker. For each tenant, it dumps the MySQL database, copies the tenant's new uploaded files, pings Healthchecks.io, and cleans up old backups.

> **Status:** the TypeScript rewrite described here is in progress. Until it ships, the old script `index.js` is what runs. It moves to `legacy/index.js` during the rewrite. See `.scratch/PLAN.md` and `.scratch/PRD.md` for the plan.

## How it works

Each run, for each tenant listed in `TENANT_UUIDS`:

1. Finds the `_db` and `_file_processor` containers (exactly one of each, or it stops).
2. Streams `mysqldump` from the DB container into `db.sql.zst`.
3. Lists the tenant's files in the file processor container and copies only the new ones into `files/<YYYY-MM>/` (UTC month). A file counts as backed up when any month folder already has the same path with the same size. Past months stay plain folders. Files are kept forever, even if deleted from the container.
4. Writes `manifest.json` last. A folder with a manifest is a finished backup.
5. Tries up to 3 times, 30 seconds apart. A failed try removes only its own folder.
6. After a good backup, deletes that tenant's expired backups under `db/`, always keeping the newest few. Old-layout run folders right under the tenant folder age out by the same rules.

Then it sends one Healthchecks ping (success, or fail with a summary) and exits 0 if every tenant worked, or 1 if not.

Backups on disk:

```
$STORAGE_PATH/
  <tenant-uuid>/
    db/
      2026-12-22T02.00.00Z/
        db.sql.zst
        manifest.json      sizes, files copied and step timings
    files/
      2026-12/             plain files, paths start with <tenant-uuid>/
```

## Requirements

- Linux server with Docker
- Node 22.18 or newer (Node 24 LTS is best), installed system-wide
- `zstd` (for the DB dump)
- `flock` (part of util-linux, almost always there)

There are no runtime dependencies, so there's no `npm install` on the server.

## Settings

Copy `.env.example` to `.env` and fill it in.

| Name | Required | Default | What it does |
| --- | --- | --- | --- |
| `AB_PATH` | yes | | AppBuilder folder. DB user, password and name are read from its `config/local.js`. |
| `STORAGE_PATH` | yes | | Where backups are written |
| `TENANT_UUIDS` | yes | | Tenants to back up, comma separated |
| `DB_EXPIRATION_IN_DAYS` | yes | | Delete finished DB backups older than this. The old name `FILE_EXPIRATION_IN_DAYS` still works if this is missing. |
| `MIN_BACKUPS_TO_KEEP` | no | `3` | Always keep this many newest backups, however old |
| `HEALTH_CHECK_URL` | no | | Healthchecks.io ping URL. If empty, no pings are sent. |
| `DB_CONTAINER_FILTER` | no | `_db` | Docker name filter for the DB container |
| `FILES_CONTAINER_FILTER` | no | `_file_processor` | Docker name filter for the file processor container |
| `RETRY_COUNT` | no | `3` | Tries per tenant |
| `RETRY_DELAY_SECONDS` | no | `30` | Wait between tries |

## Server setup

1. Check what is already there:
    ```sh
    node --version     # need v22.18+
    docker --version
    zstd --version
    flock --version
    ```
2. Install Node 24 system-wide, so cron can find it. Avoid `nvm` here, because cron won't load it.
    ```sh
    curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
    sudo apt-get install -y nodejs
    ```
3. Install zstd (used for the DB dump):
    ```sh
    sudo apt-get install -y zstd
    ```
4. Copy the project to the server:
    ```sh
    sudo mkdir -p /opt/fcf-backup
    sudo chown "$USER" /opt/fcf-backup
    # run this on your machine, from the project folder
    rsync -av --exclude node_modules --exclude .env --exclude .scratch ./ <server>:/opt/fcf-backup/
    # back on the server
    chmod +x /opt/fcf-backup/run.sh
    ```
5. Make sure the user that runs cron can use Docker and read the AppBuilder config:
    ```sh
    docker ps                              # must work without sudo
    ls -l "$AB_PATH/config/local.js"       # must be readable
    ```
    If `docker ps` fails, either run the cron job as root, or `sudo usermod -aG docker "$USER"` and log in again.
6. Create the settings file:
    ```sh
    cd /opt/fcf-backup
    cp .env.example .env
    chmod 600 .env
    nano .env
    ```
7. Do a dry run. It checks everything and prints what it would do, without changing anything:
    ```sh
    ./run.sh --dry-run
    ```
8. Do one real run and check the result:
    ```sh
    ./run.sh; echo "exit code: $?"
    ls -lh "$STORAGE_PATH"/*/
    cat "$STORAGE_PATH"/*/db/*/manifest.json
    ```
    Exit code 0 and a `manifest.json` in each new folder means it worked.

## Cron setup

`run.sh` is the cron entry point. It sets `PATH` (cron's is tiny), moves to the project folder, loads `.env`, and uses `flock` so a run is skipped, quietly and with no ping, if the last one is still going. The lock clears by itself if the tool crashes. Extra arguments go to the tool, so `./run.sh --dry-run` does a dry run from any folder.

1. Make the log file:
    ```sh
    sudo touch /var/log/fcf-backup.log
    sudo chown "$USER" /var/log/fcf-backup.log
    ```
2. Add the job with `crontab -e` (or `sudo crontab -e` if it runs as root). This runs daily at 02:00 server time:
    ```
    0 2 * * * /opt/fcf-backup/run.sh >> /var/log/fcf-backup.log 2>&1
    ```
3. Check it was saved:
    ```sh
    crontab -l
    ```
4. Rotate the log. Create `/etc/logrotate.d/fcf-backup`:
    ```
    /var/log/fcf-backup.log {
      weekly
      rotate 8
      compress
      missingok
      notifempty
      copytruncate
    }
    ```
5. In Healthchecks.io, set the check's schedule to match the crontab line, use the server's time zone, and set a grace time longer than the slowest run (start with 3 hours).

After the first night:

```sh
tail -n 50 /var/log/fcf-backup.log
grep CRON /var/log/syslog | tail      # did cron start it?
ls -lt "$STORAGE_PATH"/*/ | head
```

## Moving to the monthly layout (backfill)

The old version wrote a full `files.tar.zst` into every run folder. The new version keeps one copy of each file in `files/`. The backfill is a one-time script that fills `files/` from the live file processor container. It sorts files into months by modified time (UTC) and copies each month into its plain `files/<YYYY-MM>/` folder, the same way the nightly job does. Files dated in the current month or later go into the current month's folder. It does not touch DB dumps or old run folders.

It runs through the same wrapper and lock as the nightly job, so the two can't run together. Run it by hand:

```sh
cd /opt/fcf-backup
./run.sh backfill --dry-run     # prints file count and size per month, plus a total. Writes nothing.
./run.sh backfill               # the real run
echo "exit code: $?"
```

The dry run prints lines like these for each tenant:

```
Tenant <tenant-uuid>:
  files/2026-10/: would copy 1520 files, 2.1 GB
  files/2026-11/: would copy 830 files, 1.4 GB
  Total: 2350 files, 3.5 GB
```

If it fails, run it again. A file counts as backed up when any month folder already has the same path with the same size, so a rerun copies only what is missing.

Rollout order:

1. Ship the new version with the nightly cron job paused.
2. Delete old `files.tar.zst` files by hand to free space. Keep the newest one if there is room.
3. Run `./run.sh backfill --dry-run`. Check that the totals for all tenants together fit in the free disk space (`df -h "$STORAGE_PATH"`). The plain copy should be about the size of one old `files.tar.zst`.
4. Run `./run.sh backfill`.
5. Spot-check a few months. The file count in each month folder should match the dry run, and a few files you know about should be there:
    ```sh
    F=$STORAGE_PATH/<tenant-uuid>/files
    find "$F/2026-10" -type f | wc -l       # same as "would copy" for files/2026-10/
    find "$F" -name '<known file name>'
    ```
6. Delete the last old `files.tar.zst`.
7. Turn the nightly cron job back on.

Known risk: a file that was deleted from the container before the backfill, and exists only in an old `files.tar.zst`, is not carried over. We accepted this to save space.

Old run folders (right under the tenant folder, with a `files.tar.zst` inside) are from the old layout. They age out by the same rules as DB dumps.

## Restoring a backup

These commands overwrite live data. Try a scratch database first.

### DB

```sh
B=$STORAGE_PATH/<tenant-uuid>/db/<run-folder>
DB=$(docker ps --filter name=_db -q)
FP=$(docker ps --filter name=_file_processor -q)
export MYSQL_PWD='<db password>'

# check the dump is not damaged
zstd -t "$B"/db.sql.zst

# DB, into a scratch database first
docker exec -e MYSQL_PWD "$DB" mysql -u <user> -e 'CREATE DATABASE restore_test'
zstd -dc "$B"/db.sql.zst | docker exec -i -e MYSQL_PWD "$DB" mysql -u <user> restore_test
```

### Whole tenant's files

Copy every month folder into `/data`, oldest first. The names sort by month, so the glob is already oldest first. Paths inside start with the tenant UUID, so they land in the right place.

```sh
FP=$(docker ps --filter name=_file_processor -q)
F=$STORAGE_PATH/<tenant-uuid>/files

for M in "$F"/*/; do
  tar -C "$M" -cf - . | docker exec -i "$FP" tar -xf - -C /data
done
```

A full restore also brings back files that were deleted on purpose, because files are kept forever.

### One file

Find it across the month folders. The path inside a month folder starts with the tenant UUID.

```sh
FP=$(docker ps --filter name=_file_processor -q)
F=$STORAGE_PATH/<tenant-uuid>/files
find "$F" -name '<file name>'
```

If it prints `$F/2026-10/<tenant-uuid>/path/to/file`, copy that one file back from the `2026-10` folder:

```sh
tar -C "$F/2026-10" -cf - '<tenant-uuid>/path/to/file' | docker exec -i "$FP" tar -xf - -C /data
```

Only restore a DB from a folder that has a `manifest.json`. A folder without one is from a run that didn't finish.

## Development

```sh
npm install          # dev tools only: typescript, @types/node
npm run check        # type check (tsc --noEmit)
npm test             # unit tests (node --test)
```

Node runs the `.ts` files directly, so there is no build step. Use only TypeScript syntax that Node can strip: no `enum`, no `namespace`, and no constructor parameter properties.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `found 0 containers` or `found 2 containers` | The name filter doesn't match exactly one container. Run `docker ps` and set `DB_CONTAINER_FILTER` or `FILES_CONTAINER_FILTER`. |
| `node: not found` in the cron log | Node isn't in `/usr/local/bin` or `/usr/bin`. Install it system-wide (setup step 2). |
| `zstd: not found` | Install it (setup step 3). |
| Run exits right away with nothing in the log | The last run still holds the lock. Check with `ps aux \| grep main.ts`. |
| `permission denied` from Docker | The cron user isn't in the `docker` group (setup step 5). |
| Red Healthchecks ping | The ping body and the log say which tenant failed and why. |
