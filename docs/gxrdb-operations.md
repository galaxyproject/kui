# gxrdb development operations

Start with the [architecture overview](architecture.md). The org-only development
pipeline accepts jobs and numeric metrics, retains their raw observations, and
builds private job facts and monthly allocated core-hours. Existing KUI collection
and public snapshots continue using their current tables. Production onboarding,
monthly collection queues and public indicator cutover are later steps.

## Configuration and ownership

`gxrdb/dev.json` names the project, region, datasets, source epoch, identities,
query-byte budget and maximum bundles per run. `GXRDB_CONFIG` selects another
configuration file. This pilot supports only `usegalaxy-org` and isolated
`gxrdb_dev*` datasets.

| Resource | Purpose |
| --- | --- |
| `gxrdb_dev_org_intake` | Component uploads and completion submissions |
| `gxrdb_dev` | Retained observations, receipts, quarantine, facts and publication bookkeeping |
| Org development service account | Load/read its intake; read its receipts |
| Central development service account | Read intake; write central tables; inspect load-job metadata |

Both datasets are private, with explicit cleanup and no automatic table/partition
expiry. Source IDs and generations are exact INT64s; raw numeric measurements
remain STRINGs. Component observations use ingestion-time partitions. Facts and
monthly summaries use creation-month partitions and require partition filters.
Schemas are generated at runtime from the shared
[export contract](gxrdb-export-contract.md). `node scripts/gxrdb/schema.mjs` prints the complete BigQuery definitions for inspection.

## Provisioning and access checks

Use the maintainer's normal Google Cloud credentials, `gcloud`, Node and Google
Application Default Credentials. Never put credentials in configuration or Git.

```sh
npm ci
npm run gxrdb:plan
npm run gxrdb:provision
npm run gxrdb:verify-access
```

Provisioning reconciles the development accounts, schemas and explicit dataset
permissions, and allows the operator to impersonate the two accounts. It creates
no service-account keys and leaves legacy KUI resources alone. Additive schema
updates permit nullable suffix columns; incompatible existing schemas fail.

Independent verification of org's load jobs also requires a custom project role
containing only `bigquery.jobs.get`. Granting it is a separate explicit action:

```sh
node scripts/gxrdb/provision.mjs --apply --grant-load-inspector
```

This was approved for the central development account. It permits reading other
accounts' job metadata across the project, including query text; it provides no
table-read or IAM-management permission. The normal provisioning command does
not introduce this grant implicitly.

The access check uses short-lived impersonation of both development accounts.
It submits a header-only zero-row load, verifies central inspection of its
metadata, checks receipt access, and verifies denial of org reads/writes to
retained data and facts. Negative query checks are dry runs. It works with a
populated intake and does not accept bundles or run Galaxy queries. These are
live cloud checks, separate from routine CI.

The workload-identity provider restricts authentication to immutable GitHub
owner/repository IDs, `main`, and this repository's `gxrdb-process.yml` workflow.
The repository variables `GXRDB_WIF_PROVIDER` and `GXRDB_SERVICE_ACCOUNT` select
that provider and the central account. No other server identity is provisioned.

## Collector runtime and a bounded manual capture

The site needs a gxadmin build containing `galaxy export-job-observations`, psql,
Python 3.11 or later, gcloud/bq and jq, Galaxy connection configuration, and a
private writable state directory. Empty exported fields are loaded as null.
Keep `collector/` and `schemas/gxrdb/export-v1.json` in their repository layout;
the collector derives its schemas from that contract. The exporter is developed in gxadmin; KUI contains no Galaxy SQL.
gxadmin derives the recorded Galaxy release from the latest version-bearing
job and requires 26.1 or later. Confirm the site's UTC interpretation. This source
value is provenance, not a separate application-version inventory.

1. Copy `collector/gxrdb.conf.sample.json` to a private configuration file and
   set source identity, destination and absolute state path.
2. In `kui.conf`, set `GXRDB_ENABLED=true` and `GXRDB_COLLECTOR_CONFIG` to that
   file. Use the site's own intake identity through the normal gcloud setup.
3. Provide a bounded selection JSON, with IDs encoded as decimal strings:

```json
{"entity":"jobs","mode":"id_range","lowExclusive":"100","highInclusive":"200"}
```

```sh
KUI_CONFIG=/private/path/kui.conf ./collector/kui.sh --gxrdb-only selection.json
# Resume uploads and consume receipts without selecting new source data:
KUI_CONFIG=/private/path/kui.conf ./collector/kui.sh --gxrdb-only
```

The explicit mode does not require legacy monthly collector variables. Normal
monthly collection continues on its existing path; automatic discovery and
pending-job refresh follow in the monthly lifecycle step.

Galaxy commits a job's metrics together with its final state and does not move
a finished job back to an unfinished state, so each job is exported once after
it settles. The rule is defined in `jobStates` in
`schemas/gxrdb/export-v1.json`: `ok`, `error`, `deleted`, `failed`, `stopped`
and `skipped` are settled. Any other job stays on the pending list and is
re-exported by ID on later runs until it settles or has not been updated for
30 days. The age limit covers paused jobs and jobs stuck in `new` or
`deleting`, which rarely change again. On usegalaxy.org this keeps roughly
15,000 jobs pending in a typical month and about 48,000 in a burst month.

Development sizing targets 50,000-ID ranges, with an independent 50,000-row
cap, 256 MiB of source/packaged output, 8 GiB of local spool and 32 unaccepted
bundles. Measure output on each source before adjusting these limits. The collector bounds each run to one
hour, 4 GiB of billed query bytes and 50,000 pending jobs. gxadmin uses one
read-only repeatable-read transaction,
120-second statement and three-second lock timeouts. The collector holds an
exclusive lock and preserves unfinished work. Budgets stop collection without
truncating source data.

## Upload, acceptance and recovery

The collector saves a generation and UUID before extraction. gxadmin writes
`jobs.csv`, `numeric_metrics.csv` and `metadata.json` from one source snapshot.
Its format-version-1 interface contains Galaxy fields, schema capabilities,
selection, observed time and snapshot ID. It does not know
site identities, observation generations, gxrdb manifests or BigQuery.

The collector validates the source metadata and headers, adds the common
site/bundle/generation columns, and produces deterministic gzipped JSON Lines parts,
checksums, the wire capability record and the v1 completion manifest. IDs and numeric
counters remain strings throughout packaging and are never
converted through floating point. `sourceFormatVersion` in the capability
record identifies the native export format. Completed files are immutable. Repeated upload attempts inspect the original deterministic load-job ID;
a new attempt ID is allowed only after a confirmed atomic load failure.

Component uploads are followed by a completion submission containing the source
manifest, capability record and load-job references. Central processing checks
manifest and capability compatibility, actual load owner/destination/options,
checksums encoded in deterministic load-job IDs, component row counts and
selection membership. The source owns the metric allow-list. Per-part row counts
are checked against load metadata, without repeated SQL assertions. Site uploads
use `bq load --job_id`, `bq show -j` and `bq query`; no custom REST client is needed. The checksum identifies the collector's immutable upload;
BigQuery metadata does not provide an independent digest of uploaded file bytes.
Partial uploads have no completion submission and cannot be accepted.

Acceptance copies validated observations and provenance into central tables
and commits an acceptance record plus a read-only site receipt in one transaction.
The internal acceptance ledger spans sources; a separate receipt table keeps the
site account's read permission restricted to its own outcomes. Both records commit
together.
Invalid submissions enter private quarantine. Transient API/infrastructure errors
remain retriable. Acceptance is separate from fact publication: accepted raw data
can be replayed if a later transformation fails.

A crash between extraction and packaging retains the completed source snapshot
under `source/`. The next run packages that snapshot without querying Galaxy
again. Source files are removed after the final bundle is durably written.

Only an accepted receipt matching both UUID and manifest hash advances the local
checkpoint and pending-job list. Receipt application follows generation order.
Accepted files are removed after the configured grace period; unaccepted and
rejected files are preserved. Disk exhaustion stops collection instead of dropping
unacknowledged data. A checkpoint records its accepted selection, not proof of
complete discovery or date coverage.

A rejected bundle stops automatic processing. After diagnosing and correcting the
cause, explicitly re-extract its selection with a fresh identity/generation:

```sh
python3 collector/gxrdb.py /private/path/gxrdb.json --retry-rejected BUNDLE_UUID
```

The old spool remains in `rejected/`. An interrupted rejection transition can be
resumed with the same command. Do not edit a completed bundle or delete state to
force a retry. A source-epoch change requires deliberate onboarding; it must not
be used to hide generation conflicts. Lost-state generation recovery consults
intake and receipts, but full discovery/pending reconstruction is later lifecycle
work. Retain the private state directory across routine deployments.

## Run central processing

The **Process gxrdb development data** workflow is manually dispatched after an
upload batch. There is no recurring trigger. For local validation using the
configured central account:

```sh
GXRDB_IMPERSONATE=kui-gxrdb-dev-central@anvil-cost-modeling.iam.gserviceaccount.com npm run gxrdb:process
```

Publishing workflow/code changes requires push approval. A local impersonated run
checks actual central permissions; a published Actions run also checks federation.

Accepted manifests store selection bounds or IDs as typed columns. Facts choose
the newest accepted generation covering each job, without parsing selection JSON
for each job/manifest pair. A newer empty
metric set replaces older children; an omitted job in an authoritative selection
becomes a tombstone. Corrections rebuild old and new creation-month slices.
Facts, summaries, revision records and the applied-bundle ledger commit together.
Replays and older delayed uploads cannot inflate totals or reverse newer data.

Allocated core-hours are runtime seconds times declared slots divided by 3,600.
Only present, non-copied, explicitly non-imported, execution-finished jobs
(`ok`, `error`, `deleted`) with usable core metrics contribute. For each `(job, plugin, metric_name)`, the highest source metric ID supplies
the canonical value. Unusable or absent canonical values remain unknown.
Runtime zero is valid; slots must be a positive integer. Reopened jobs remain
pending even if old metrics persist. Declared slots do not establish an enforced
CPU limit. Memory allocation status is independent of allocated core-hours.

Raw cgroup counters remain exact and unresolved. CPU, memory and OOM presence
and trust are separate fields; no consumed-resource normalization is claimed.
All summaries remain `provisional` with `coverage_verified=false`. Bounded fixture
capture does not establish coverage from the proposed 2026 job floor. There is no
public snapshot export from these facts yet.

## Budgets, logs and tests

Every query is capped by the remaining per-run
[`maximumBytesBilled`](https://docs.cloud.google.com/bigquery/docs/reference/rest/v2/Job#jobconfigurationquery); billed bytes
are deducted even after failed queries. Unknown completion exhausts the remaining
budget. Central processing accepts up to 128 bundles per run, with a 64 GiB billed-byte
cap, a 60-minute workflow limit and 120-second query timeouts. These are upper
limits for monthly/backfill batches; reaching a cap leaves remaining work pending. GitHub allows one processing run at a time.
Run summaries include accepted jobs, query count, total billed bytes and billed
bytes per accepted job. That ratio includes whole-month rebuilds and fixed query
minimums; it is a measured batch diagnostic, not a linear cost model. These are query-byte limits,
not a reservation or source-coverage guarantee.

Public Actions logs contain statuses, run/bundle IDs, counts and billed bytes.
Site administrators receive useful errors locally; collector export logs retain
gxadmin stderr. Raw rows, SQL-error bodies and credentials stay out of public logs. The workflow opens one issue per
unresolved failure streak with a link to the run. Check private quarantine and
receipts when diagnosing rejected data.

`npm run test:gxrdb` runs offline Node protocol/budget tests and Python collector
recovery tests. ea-dev fixtures and live failure-injection scripts are temporary
local development artifacts, outside this repository; they are not CI commands.
