#!/bin/sh
# Cron entry point for the FCF backup.
# - sets PATH (cron's is tiny)
# - moves to this folder, wherever it is called from
# - skips the run, quietly, if the last one still holds the lock
# - passes extra arguments (like --dry-run) to the tool
# - `./run.sh backfill [--dry-run]` runs the one-time backfill, with the same lock
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH

cd "$(dirname "$0")" || exit 1

entry=src/main.ts
if [ "$1" = "backfill" ]; then
  entry=src/backfill.ts
  shift
fi

# flock holds the lock on an open file, so it clears by itself if the tool dies.
# Exit code 75 means "lock is busy". That is not an error, so exit 0 with no output.
flock -n -E 75 .run.lock node --env-file=.env "$entry" "$@"
code=$?
if [ "$code" -eq 75 ]; then
  exit 0
fi
exit "$code"
