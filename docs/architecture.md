# Architecture and data flow

## Purpose

KUI presents monthly usage statistics for usegalaxy servers, with a page for
each server and a combined network view. Its audience includes service managers,
funders, and the Galaxy community.

The system collects data from Galaxy, prepares public dashboard data, and
publishes a website. BigQuery stores the collected statistics. JSON files carry
those statistics into the website, so visitors can use the dashboard without
access to BigQuery or a Galaxy database.

## End-to-end sequence

The diagram follows one month of data from the Galaxy database to the public
portal. The upper half is the legacy path every server feeds. The lower half
is the gxrdb path, which only usegalaxy.org feeds so far; its monthly
summaries reach the public snapshots through views in a publication dataset.
Times are UTC.

```mermaid
sequenceDiagram
    autonumber
    participant DB as Galaxy database
    box Each usegalaxy server
        participant Collector as kui.sh + gxadmin<br/>(gxrdb.py for gxrdb)
    end
    box BigQuery
        participant Site as Site tables<br/>users, jobs, usage
        participant Intake as gxrdb intake<br/>(private)
        participant Central as gxrdb central<br/>(private)
    end
    box GitHub
        participant Process as gxrdb processing<br/>workflow
        participant Refresh as Snapshot refresh<br/>workflow
        participant Repo as KUI repository<br/>data/snapshots
        participant Pages as Deploy workflow<br/>+ GitHub Pages
    end
    actor Visitor

    Note over DB,Pages: Public path (current dashboard)
    Collector->>DB: monthly statistics queries (1st of the month)
    Collector->>Collector: installed-tool count from the Galaxy API
    Collector->>Site: append last month's figures
    Refresh->>Site: read all servers (3rd, 08:00)
    Refresh->>Repo: commit validated JSON snapshots
    Repo->>Pages: push to main triggers build and deploy
    Visitor->>Pages: open the portal
    Pages-->>Visitor: static pages, whose charts compute trends<br/>and network totals in the browser

    Note over DB,Central: Private gxrdb path (daily, bounded)
    Collector->>DB: source bounds, then read-only exports<br/>(jobs, metrics, users, activity, storage)
    Collector->>Collector: attach identities, package versioned<br/>bundle, keep it in the local spool
    Collector->>Intake: load bundle components and manifest
    Process->>Intake: read submitted bundles (daily, 06:00)
    Process->>Process: check manifest, counts, schema<br/>and job membership
    alt bundle complete and consistent
        Process->>Central: retain observations, record acceptance<br/>and site receipt in one transaction
        Process->>Central: rebuild affected job facts and monthly<br/>summaries (compute, outcomes, engagement,<br/>tools, storage)
    else incomplete or invalid
        Process->>Central: quarantine or leave in intake,<br/>nothing reaches facts
    end
    Collector->>Central: next run reads its own receipts
    Collector->>Collector: advance progress, release spool files

    Note over Central,Repo: Publication (monthly refresh)
    Refresh->>Central: read monthly summaries through<br/>the publication views only
    Refresh->>Repo: add them to the published<br/>server's snapshot
```

## The public path

```text
Galaxy database
  → gxadmin + kui.sh: calculate monthly statistics
  → BigQuery tables: store those statistics
  → fetch-data.mjs: create public JSON snapshots
  → KUI website: display charts and comparisons
```

### 1. Collect monthly statistics

`collector/kui.sh` runs on each participating usegalaxy server. It uses gxadmin
to query the Galaxy database and calculate statistics such as monthly job counts
and engaged users. It also obtains the installed-tool count from Galaxy's API.
It writes the results into that server's BigQuery tables.

Today, those tables already contain summarized values, grouped into users,
jobs, and service usage. A monthly job count, for example, has already been
calculated before it reaches BigQuery.

### 2. Create public JSON snapshots

A scheduled GitHub Actions workflow runs `scripts/fetch-data.mjs`. This script
reads the BigQuery tables, brings the users/jobs/usage figures together by
month, and writes one JSON snapshot per server into the KUI repository. Missing
months or data groups remain explicitly missing.

This stage packages and aligns the statistics. The monthly counts were computed
by the collection queries; the combined network figures are calculated by the
dashboard.

### 3. Build and display the website

The website is built from the committed JSON snapshots and published on GitHub
Pages. Its charts and cards calculate trends, year-over-year comparisons, and
combined figures across servers as the reader changes the date range.

Collection and snapshot refresh normally happen monthly. The website serves
its published snapshots between refreshes; new activity in Galaxy becomes
visible after a later collection, snapshot refresh, and website publication.

## The private gxrdb path

gxrdb retains detailed observations, including individual jobs, their recorded
resource metrics, accounts, daily activity and storage levels. These support
both KUI summaries and other consumers, such as scripts preparing a research
dataset.

**gxrdb is the private BigQuery data store and its processing rules.** It does
not require another database server at each usegalaxy installation. It runs
for usegalaxy.org as a development pilot, whose summaries are published beside
the legacy figures as development data.

```text
Galaxy database
  → gxadmin: export bounded, read-only source snapshots
  → collector/gxrdb.py (run through kui.sh): package and upload bundles
  → private BigQuery intake tables: receive the uploads
  → central workflow: accept complete bundles and calculate monthly summaries
  → publication views: the only gxrdb data the public refresh can read
  → fetch-data.mjs: add the summaries to public JSON
  → KUI website: display the dashboard
```

The central workflow has two responsibilities:

1. **Accept complete uploads.** Check that the expected pieces arrived and that
   their formats, counts, and relationships are consistent. Retain valid
   observations and record an acceptance receipt. The collector uses that
   receipt to save its progress and safely remove its local upload files.
   Incomplete or invalid uploads stay out of published results.
2. **Prepare consumer data.** Apply agreed metric definitions to accepted
   observations, maintain corrected job records, and calculate monthly
   summaries: allocated core-hours, job outcomes, new, returning and
   long-standing engaged accounts, tool rankings and storage levels. The JSON
   export selects the summaries approved for public use.

For example, a job recording 3,600 runtime seconds and two allocated slots
contributes two allocated core-hours to its month's summary, provided it meets
the counting rules. KUI receives the monthly aggregate; the individual job
record remains private.

Keeping observations lets the project revise calculations without repeating the
original extraction from Galaxy. It also enables future investigation of
resource metrics whose units or measurement scope are uncertain. Raw metric
collection started before that normalization work.

## Why collection and processing have separate schedules

The public statistics are collected monthly. Private collection works in
monthly cycles but runs daily: each run does a bounded amount of work, so a
cycle's new jobs, pending-job refresh and any historical backfill spread over
several days without long database queries. Central acceptance and processing
work on data already uploaded to BigQuery; they do not query Galaxy again.

A monthly cycle or historical backfill can produce several upload batches.
Each batch needs acceptance before the collector can safely release its local
copy and advance its progress. Central processing runs daily at 06:00 UTC, so
the next day's collection sees the previous day's receipts.

## Private collection cycles

The collector handles new jobs, revisits jobs that were still pending at the
previous monthly observation, and backfills older jobs within a separate budget.
Further queues collect accounts, daily activity since 2016 and a storage level
each cycle. Progress survives interruption and is committed locally after
central acceptance. Finished jobs are collected once; explicit corrections can
be re-exported when needed.

Private monthly summaries report pending-job counts. Collection progress also
shows whether discovery or historical backfill is incomplete. A zero pending
count describes the captured jobs as of the recorded cutoff; the requested range
must be collected before the month is considered complete.

The collector takes its source bounds and initial floor from gxadmin on each
run. The [operating guide](gxrdb-operations.md) describes cadence and recovery.

## Privacy and reporting confidence

Detailed job, metric, and account observations in gxrdb remain private. Public
JSON contains approved dashboard summaries. Research-dataset preparation and
release are separate downstream activities.

Missing data stays missing rather than becoming zero. Reports must show their
coverage and observation dates. Current combined headlines use each server's
latest available figure within the selected range, so contributing months can
differ; the dashboard discloses those differences.

New indicators will move to gxrdb individually after validation. Existing data
sources remain active until their replacements are ready. On usegalaxy.org the
gxrdb engaged-user, job and error counts have been checked against the legacy
figures; none is public yet.

## Further reading

- [Implementation reference](implementation.md): code locations, snapshot
  schemas, frontend boundaries, and calculation conventions for developers and
  agents.
- [Metric definitions](metrics.md): what the reported quantities mean.
- [Operations](operations.md): collection, refresh, deployment, and
  verification.
- [gxrdb operations](gxrdb-operations.md): private collection, processing,
  recovery and local previews.
- [Export contract](gxrdb-export-contract.md): the interface between gxadmin,
  the collector and central processing.
