# gxrdb development operations

The private pipeline accepts coherent bundles of job, account, activity and
storage observations, retains them, and builds facts and monthly summaries:
allocated core-hours, job outcomes, engaged accounts, tool rankings and storage
levels. Existing public KUI snapshots keep their legacy sources. See the
[architecture](architecture.md) and [export contract](gxrdb-export-contract.md).

## Monthly work

The collector plans three queues, in order:

1. **Discovery:** new ID ranges through a source-visible upper bound at least
   one hour old.
2. **Pending refresh:** explicit ID lists for jobs pending at the start of the
   monthly cycle, split into at most 50,000 IDs per bundle.
3. **Backfill:** historical ranges from a margin below the creation-date floor,
   using its own reserved budget.

Settled states and the 30-day inactivity rule live in `jobStates` in the shared
contract. Settled jobs need no routine re-extraction. Administrator corrections
can be captured through an explicit range export. A retry resumes the same
monthly cycle; it does not start another pending refresh for that month.

Each run asks gxadmin for its source bounds:
`gxadmin galaxy job-observation-bounds <cutoff> [<floor>]` returns the highest
job ID created at or before the cutoff (the run time minus the configured lag)
and, on the first run only, the first job ID at or after the creation floor.
The floor lookup is a binary search on job ID, so it needs no `create_time`
index. A new monthly cycle takes its discovery target from the first run of the
month; later runs that month finish that cycle's work. `--bounds file.json`
overrides the lookup for development tests, with the same fields gxadmin
returns (`createdBefore`, `maxId`, and for initialization `floor`/`floorId`).
Floor timestamps are compared by value, not as strings.

The default creation floor is January 2026. Collection starts below the
candidate ID by a configurable margin. The collector excludes pre-floor jobs and
their metrics before packaging; the native source counts are checked before that
filter. Source extraction stays in gxadmin.

## Configuration and runtime

`gxrdb/dev.json` names the project, region, development datasets, identity,
query-byte cap and central batch size. `GXRDB_CONFIG` selects another file.
The pilot supports `usegalaxy-org`; other sites are not provisioned.

The site needs gxadmin with the job-observation commands, psql, Python 3.11+,
and gcloud/bq. Upstream gxadmin `main` has every component the collector
exports: the bounds lookup and jobs/metrics (since 2026-11-23) and users,
activity, state history, failure evidence, dataset links and features, and
storage (since 2026-12-15, gxadmin PR #198). No gxadmin release includes them
yet, so sites run a pinned build of upstream `main`. Since 2026-12-16 org runs
a build of gxadmin PR #199, which adds jobs schema version 2 to that `main`.
Keep `collector/` and `schemas/gxrdb/export-v1.json` in their repository
layout. Copy `collector/gxrdb.conf.sample.json` to a private config
and set an absolute private state directory. No credentials belong in that file.
The collector uses the normal authenticated `bq` CLI.

`monthly` in the collector config sets the floor, ID margin, lag and separate
bundle/runtime/query-byte budgets. Defaults reserve discovery 16 bundles and 30
minutes, pending refresh four bundles and ten minutes, and backfill 32 bundles
and 50 minutes, all within the global one-hour run limit. The global one-hour
runtime, 4 GiB query-byte cap, 8 GiB spool, 256 MiB output ceiling, 32 pending
bundles and 200,000 pending-job limit still apply. Source/lock timeouts remain
finite, with one reader and a local exclusive lock. Empty ranges advance
progress after acceptance.

Three further queues are off by default and enabled in `monthly.families`:

- `storage`: one whole-table observation per cycle of the stored dataset
  bytes (gxadmin's `dataset-storage-v1`). It runs before the backfill so a
  long backfill or re-export cannot starve it, with a ten-minute
  `storageStatementTimeoutMs` (600,000) and a 15-minute
  `storageMaxRuntimeSeconds` (900). On usegalaxy.org, in December 2026, it
  read 156M dataset rows in 18 s. Budget: one bundle and 15 minutes per run.

- `users`: a one-time backfill of all accounts by user-ID range, then new
  accounts up to each cycle's highest user ID. Account flags are as observed;
  re-export a range explicitly to refresh them. Budget: eight bundles and ten
  minutes per run.
- `activity`: a single pass of per-user daily job counts from
  `monthly.activityFloor` (default 2016-01-01, less the ID margin) up to the job
  collection's starting point, in `activityRangeWidth` (500,000) job-ID ranges
  with `activityMaxRows` (2,000,000) and `activityMaxRuntimeSeconds` (1,800)
  limits. Budget: four bundles and 50 minutes per run.

When `monthly.jobComponents` gains components after jobs were collected, a
one-time `reexport` queue (32 bundles and 50 minutes per run) walks the
collected range again with the new set, once the backfill has finished. Its
progress travels in the bundle lineage like the other queues. When it reaches
the end, the new set is recorded as collected and the queue stops.

The same queue refreshes job columns. The collector records the jobs schema
version its collected range has (`jobsSchemaCollected`). When the site's
gxadmin reports a newer jobs version than that (checked with
`job-observation-capabilities` while it is older than the collector's), the
queue re-exports only `jobs` and `numeric_metrics` over the collected range.
Other components keep their earlier observations and stay recorded as
collected. A site that starts on a current gxadmin records the current version
and never needs the refresh; one whose gxadmin stays older never starts it.

With all seven job components, a 50,000-ID bundle on usegalaxy.org is about 510
MB of uncompressed JSON Lines and its two dataset-feature statements take about
95 s on a warm cache. gxadmin's default statement timeout is two minutes; set
`statementTimeoutMs` (for example 300000) in the collector configuration to give
every export more, which also applies to requests already waiting. Use
`maxRangeWidth` 25000 and `maxOutputBytes` 536870912 (512 MiB) there; activity
can use `activityRangeWidth` 1000000.

`monthly.jobComponents` (default `jobs`, `numeric_metrics`) adds `job_states`,
`failure_evidence`, `job_datasets`, `dataset_features` and
`dataset_numeric_features` to job bundles. Metrics cannot be omitted, and each
dataset feature component needs the component it describes.

In `kui.conf`, set `GXRDB_ENABLED=true` and `GXRDB_COLLECTOR_CONFIG`.
`GXRDB_BOUNDS_FILE` is only for development overrides. Normal monthly `kui.sh`
runs private collection after the legacy aggregate uploads.

To run private collection alone (the daily cron entry below, or development):

```sh
KUI_CONFIG=/private/path/kui.conf ./collector/kui.sh --gxrdb-monthly
```

The existing explicit modes remain useful:

```sh
# Re-extract a correction with a new observation generation:
KUI_CONFIG=/private/path/kui.conf ./collector/kui.sh --gxrdb-only selection.json
# Retry uploads and consume receipts without selecting new jobs:
KUI_CONFIG=/private/path/kui.conf ./collector/kui.sh --gxrdb-only
```

A selection is a `(lowExclusive, highInclusive]` range or explicit string IDs:

```json
{"entity":"jobs","mode":"id_range","lowExclusive":"100","highInclusive":"200"}
```

## Cadence

Keep the site's monthly `kui.sh` cron on the 1st and add a daily private
collection entry, for example:

```cron
0 1 1 * *  KUI_CONFIG=/etc/kui/kui.conf /opt/kui/collector/kui.sh
30 2 * * * KUI_CONFIG=/etc/kui/kui.conf /opt/kui/collector/kui.sh --gxrdb-monthly
```

The daily run consumes the previous day's acceptance receipts and continues any
budget-limited discovery, pending refresh or backfill; when nothing is left it
exits after the bounds lookup. Central processing runs daily at 06:00 UTC, so
bundles are accepted within a day. On org, where both schedules run, the
initial backfill and re-export finished on 2026-12-12, and steady-state monthly
discovery (about 15 bundles) finishes on the 1st or 2nd. The public snapshot
refresh runs at 08:00 UTC on the 3rd, after that day's processing.

## Progress, acceptance and recovery

A UUID and exact generation are persisted before extraction. gxadmin writes the
source CSVs and metadata from one repeatable-read transaction. The collector
attaches identities, packages deterministic gzip JSON Lines, and records counts
and hashes. The source CSV parser treats empty text as missing, consistent with
the current Python 3.11+ collector contract.

Completed files are immutable. `bq load --job_id`, `bq show -j` and `bq query`
handle upload and receipts. Job IDs bind the bundle, component, part, attempt
and digest. A lost response is recovered through the original job; a new attempt
is allowed only after confirmed load failure. Components precede the completion
submission. Partial uploads cannot reach facts.

Acceptance checks the manifest, actual load owner/destination/schema/counts and
job membership. It copies observations and commits the acceptance ledger and
site receipt in one transaction. Source SQL owns the metric allow-list. The
site account reads only its own receipt table, not retained observations.

Each accepted receipt includes the manifest and that bundle's pending job IDs
and creation months. These records allow recovery of watermarks and the pending
list without giving the collector access to private central tables. Rejected
receipts contain no recovery payload.

A checkpoint updates discovery/backfill progress and pending-job changes in one
atomic local write, after acceptance. Issued but unaccepted ranges do not
advance watermarks. Accepted gaps remain explicit; state recovery never jumps
over a missing range. Pending refresh remembers its cursor across retries. All
source IDs and generations remain exact decimal strings.

A new bundle's generation is above every generation in the site's receipts and
in the intake manifests, so a collector whose local state was lost never
reuses one that a submitted bundle could still be accepted with. Component
rows without a manifest can never be accepted and are not consulted.

Monthly mode reconstructs missing local state from accepted receipts in
generation order. Unaccepted ranges can be safely replayed with fresh
generations; latest facts prevent double counting. Preserve unacknowledged spool
files. A source-epoch change is an explicit source-identity decision, not a
recovery trick.

Budget/failure stops leave requests and files available for the next invocation.
Site JSON output reports each queue's submitted count/status, accepted
watermarks, backfill target, pending counts by creation month and unaccepted
bundle count.

A rejected bundle requires diagnosis followed by explicit fresh extraction:

```sh
python3 collector/gxrdb.py /private/path/gxrdb.json --retry-rejected BUNDLE_UUID
```

A `--selection` correction uses the configured components and limits for its
selection (`monthly.jobComponents` for jobs). The retry keeps the original
components, limits and queue, with a new bundle ID and generation and the
current cycle's collection lineage. The rejected files remain archived locally.
Do not edit completed bundles.

## Facts and monthly counts

Facts select the latest accepted job generation and that generation's complete
metric set. The highest source metric ID supplies one canonical value per
job/plugin/name. Unusable values remain missing. Galaxy retains job rows, so
normal collection does not infer deletion from an empty selection.

Affected creation-month slices, summaries and publication revisions commit
together. Allocated core-hours are runtime seconds times declared slots divided
by 3,600. Copied/imported jobs and unsettled jobs do not contribute. Declared
slots are not an enforced CPU limit. Cgroup counters remain raw and unresolved,
with separate CPU/memory/OOM presence and trust.

`monthly_tools` keeps, per month and recorded tool ID (version included), the
jobs that were neither copied nor imported, how many reported runtime and
slots, and their allocated core-hours. Grouping versions and ranking happen
when the dashboard snapshot is built.

`monthly_user_tools` counts jobs that ran user-defined tools per creation
month, and the jobs whose dynamic tool columns were observed. Because
first-time users depend on earlier months, every month is rebuilt whenever job
facts change. See `docs/metrics.md`.

`monthly_compute.pending_jobs` reports unsettled observed jobs. The old
`provisional` and `coverage_verified` summary fields are removed. Collection
progress in private `coverage` distinguishes a still-incomplete backfill or
discovery prefix (`collecting`), a captured month with pending jobs (`pending`),
and zero pending jobs after the requested prefix is collected (`complete`).
Counts are as of the recorded source cutoff, including for an ongoing month.
Missing months do not become zero merely because no rows have arrived.

The same transaction maintains `fact_users` (newest observation per account),
`fact_job_states` and `fact_failure_evidence` (each job's rows from its newest
bundle that requested the component, including an empty set) and
`fact_user_activity` (newest bundle per activity range, summed per user, day and
`imported` flag; overlapping ranges abort the rebuild).

`monthly_engagement` counts, per UTC month, the distinct accounts that created
a job (any state) and those among them registered that month. Activity facts
supply jobs up to the activity range's end and job facts the jobs after it.
Imported jobs are left out: they keep the original server's creation time, so
an import would count as activity months earlier. On usegalaxy.org in 2026 this
matches legacy `engaged` exactly in seven of eleven months and within seven
accounts otherwise. A month is `complete` only once users, activity and job
collection are all caught up, from the activity floor's month (sent with each
activity bundle as `activityFloor`) to the month before the source cutoff, and
users are complete for the current cycle's target. The dashboard reads complete
months only; the table is rebuilt whenever a processing run applies bundles.
Each month also carries trailing-window counts over the same accounts:
`engaged_12m` (distinct accounts with a job in the 12 months ending with it),
those accounts by how many of the months they were active (`active_1_month` to
`active_7_12_months`, which add up to `engaged_12m`), `retained_12m`, the
accounts among them also active in the 12 months before, and `loyal_6m` to
`loyal_120m` (accounts registered at least 6 to 120 months before the month's
end with a job in a trailing 1 to 12 months, set by `LOYALTY` in
`scripts/gxrdb/schema.mjs`). A value is null while its window reaches back
before the activity floor's month; a loyalty count is also null while its age
exceeds the server's oldest account.

`monthly_outcomes` counts, per creation month, finished jobs (neither copied
nor imported, settled, not deleted by the user) and splits the errored ones:
the tool reported an error (failure evidence), the job reached `running` but
left no tool error, or it never ran. New-user counts (accounts registered in
the job's month) are filled once every account is collected. A month is
`complete` once job collection is caught up and state history and failure
evidence cover the collected range, including after a re-export finishes.
The dashboard falls back to the legacy errored share for other months.

`monthly_storage` keeps the newest storage observation of each calendar month:
known bytes, counted datasets, datasets with no recorded size, size fallbacks
and scope exceptions. The figure is data held by Galaxy, not disk in use: it
counts each non-purged dataset once and excludes linked files. Object-store
replication, files outside Galaxy and datasets archived away from the object
store while still unpurged make it differ from disk monitoring.

Dataset links replace a job's links like state history. `fact_dataset_features`
and `fact_dataset_numeric_features` keep the newest observation per dataset
instance and requested version; numeric counts are replaced only by bundles that
requested them. Sizes in `fact_job_io` come from the same bundle as the job's
links, so replaying bundles in any grouping gives the same totals. `fact_job_io`
has one row per job and direction for jobs with dataset links: links, missing
references, distinct datasets and their total, known and maximum logical size
(`dataset.total_size`). The count and totals are null when a reference is
missing or a size is unknown; a job with no links has zero.

## Publishing to the dashboard

The configured server's monthly summaries are published to the public
dashboard while `gxrdb/dev.json` says `"publish": true`. The data is still
development data, published early for review; the tables can change.

`fetch-data.mjs` reads them only through the views in the publication dataset
(`gxrdb_dev_public`): one per `monthly_*` summary table, and
`published_job_months`, the job months whose collection is captured and that
end before the recorded cutoff. The views are authorized on the central
dataset, and the public refresh's identity (`kui-refresh-reader`) can read the
publication dataset only, never the job, account or retained tables.
`npm run gxrdb:provision` creates the dataset, the views and both grants.

- `npm run fetch-data` refreshes every server into `data/snapshots/`, adding
  the gxrdb figures for the configured server while it is published. The
  monthly refresh workflow runs this.
- `node scripts/fetch-data.mjs --gxrdb gxrdb/dev.json` refreshes only that
  server into `data/snapshots-local/`, which is not committed and which local
  builds prefer over `data/snapshots/`, for previewing changes.
- Setting `"publish": false` and refreshing takes the gxrdb figures out of
  the public snapshots; snapshot validation then rejects any left behind.

Each month gets allocated core-hours from `monthly_compute`, and the snapshot
gets monthly jobs and core-hours for every tool that reaches any month's top 200
by either (versions combined; Galaxy's `__*`, `CONVERTER_*` and `upload1` tools
and user-defined tools excluded), so the dashboard can rank any selected range. Complete
`monthly_engagement` months add new and returning engaged accounts, 12-month
retention and the long-standing accounts list, and complete `monthly_outcomes`
months add the failed-job shares. Every `monthly_storage` observation is added.
Each stands for the month before the one it was taken in, because the monthly
collection that takes it completes that month. The server page shows the newest
level standing for a month in the selected range, in binary units (PiB), with
the observation date and the share of datasets without a size.

## Central operation and access

Schemas are generated at runtime from the export contract. To inspect them:

```sh
node scripts/gxrdb/schema.mjs
```

Use the normal Google Cloud account and Application Default Credentials:

```sh
npm run gxrdb:plan
npm run gxrdb:provision
npm run gxrdb:verify-access
```

Provisioning creates isolated development resources, no account keys, and keeps
legacy KUI tables separate. Development schemas must match the generated schema;
coordinate schema changes before processing existing development data.

Central processing uses workload identity restricted to this repository's
processing workflow on `main`. Repository variables `GXRDB_WIF_PROVIDER` and
`GXRDB_SERVICE_ACCOUNT` select the provider and account. Independent load-job
inspection also uses the previously approved custom `bigquery.jobs.get` role;
it permits project job-metadata reads but no table-read or IAM management.
The separate explicit provisioning option is `--grant-load-inspector`.

For local development processing:

```sh
GXRDB_IMPERSONATE=kui-gxrdb-dev-central@anvil-cost-modeling.iam.gserviceaccount.com npm run gxrdb:process
```

Central processing accepts at most 48 bundles per run, with a 128 GiB
billed-byte cap and a 60-minute workflow limit. Every query uses the remaining
byte budget. Acceptance stops once the remaining budget falls below
`rebuildReserveBytes` (80 GiB), kept for the fact rebuild; deferred bundles
stay in intake for the next run. Queries time out after 2 minutes, the fact
rebuild after 20. The rebuild reads retained job rows only from bundles whose
selection can hold the changed jobs, and skips components no new bundle
carries: during the 2026 re-export of all seven job components a run billed
at most 48 GiB, and a run with no job bundles bills under 1 GiB. Finding the
newest observation of each changed dataset still scans every retained dataset
feature row, so that cost grows with history. A failed rebuild still bills the
statements that ran.
Public Actions logs contain counts, statuses and run/revision IDs; detailed
source progress stays in private tables. Site admins receive useful errors and
private gxadmin stderr logs. No development job data enters public snapshots.

`npm run test:gxrdb` runs offline protocol, packaging, lifecycle and recovery
tests. ea-dev fixture/setup/live-validation scripts stay outside the repository.
Accelerated monthly tests demonstrate transitions and recovery; real elapsed
monthly cadence remains a separate pilot validation.
