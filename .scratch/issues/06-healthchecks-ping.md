# 06: One Healthchecks ping per run

Status: ready-for-agent
Type: AFK

## Parent

`.scratch/PRD.md` (FCF backup tool rewrite)

## What to build

Make the alert honest, so a red ping always means a real problem.

At the end of every run, send exactly one ping to the Healthchecks URL from settings:

- Every tenant worked (even if some needed a retry): success ping.
- Any tenant failed every try: fail ping (`/fail`) with a short body listing each failed tenant and its final error.
- The run stopped early because of a setup problem (bad settings, missing `docker` or `zstd`, container lookup failed): fail ping with the error, as long as the Healthchecks URL itself could be read.

If no Healthchecks URL is set, log a warning that alerts are off. A network error while pinging is logged and does not change the exit code. The ping body never contains secrets.

A skipped run (lock held, see issue 08) sends no ping, and Healthchecks' own "no ping arrived" alert covers runs that crash or never start.

## Acceptance criteria

- [ ] A run where every tenant worked sends one success ping, even if a retry was needed.
- [ ] A run where any tenant failed sends one fail ping whose body names each failed tenant and why.
- [ ] A setup error sends one fail ping with the error and exits 1.
- [ ] No Healthchecks URL gives a warning in the log and the run still completes.
- [ ] A ping network error is logged and the exit code stays as it would have been.
- [ ] Only one ping is sent per run.
- [ ] The ping body never includes the DB password.

## Blocked by

- 03-settings-checks-and-tests.md
- 04-retry-runner-and-tenant-isolation.md

## User stories covered

19, 20, 22, 23, 38
