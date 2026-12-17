# Metric definitions

The snapshot fields are defined in `src/lib/schema.ts` and `src/lib/types.ts`.
Two sources feed them:

- **Legacy monthly figures** (`users`, `jobs`, `usage`): computed at each site
  by `collector/kui.sh` from gxadmin queries and published in every public
  snapshot.
- **gxrdb figures** (`compute`, `engagement`, `outcomes`, `tools`, `storage`):
  computed centrally from retained job, account and storage observations. They
  exist for usegalaxy.org only so far and are published as development data,
  so definitions and values can still change.

Unless stated otherwise, months are UTC calendar months.

## Legacy monthly figures

`kui.sh` runs these gxadmin queries for the previous month:

| Field | gxadmin source |
| --- | --- |
| `total_registered` | `query users-total` at the month's end |
| `new_registrations` | `query monthly-users-registered` |
| `engaged` | `query monthly-users-active` |
| `engaged_day_plus`, `new_engaged_day_plus` | `query users-engaged-multiday` |
| `total_jobs`, `month_jobs` | `query total-jobs`, `query monthly-jobs` |
| `by_new_users`, `by_new_users_engaged_day_plus` | `query monthly-jobs-by-new-users`, `query monthly-jobs-by-new-multiday-users` |
| `errored`, `errored_by_new_users` | the same job queries with `--state=error` |
| `total_histories`, `total_datasets`, `total_workflows`, `total_workflow_invocations` | `query history-count` and similar, at the month's end |
| `tool_installs` | Galaxy's tools API, visible tools, when the collector runs |

Totals are counters at the month's end; the dashboard shows their monthly
changes. The tools count is an observation at collection time and cannot be
reconstructed for earlier months.

## Allocated core-hours

`compute.allocated_core_hours` sums, per job-creation month, runtime seconds
times declared Galaxy slots divided by 3,600. A job contributes when it is
settled, neither copied nor imported, and reports both values. Each job's
canonical metric is the one with the highest source metric ID among rows with
the same plugin and name. `monthly_compute` also records the eligible settled
jobs, those with both values, and jobs still pending, so coverage can be
reported.

Allocated core-hours describes allocation over elapsed runtime, including idle
time. It does not establish consumed CPU or billing; declared slots are not an
enforced CPU limit.

## Raw job metrics and future normalization

gxadmin exports approved job fields and raw numeric metric observations, and
`collector/gxrdb.py` uploads them to gxrdb. Metric source row IDs, exact raw
values, plugin/name, job/source identity, placement, execution timestamps when
available, and collection/schema provenance are retained. Source observations
survive changes in canonical interpretations or units. Source INT64 IDs never
pass through JavaScript floating-point numbers.

Collection includes core allocation/runtime, cgroup CPU and memory counters,
and the node diagnostics required to evaluate those measurements. Only approved
plugin/metric pairs are exported. Job-level records stay private and exclude
identifying or free-text payloads.

Metric names provide candidate unit conventions, not evidence that every
destination and period follows them. Normalization, not yet implemented, must
account for resource replacement/reconfiguration, mixed populations, and
counters that measure a launcher or shared processes. Keep raw values,
candidate factors, interpretation rules, confidence, and validity periods
separately. Ambiguous measurements remain unavailable in trusted consumed-CPU
totals. A utilization ratio uses matched jobs for its consumed and allocated
populations.

## Job outcomes

`outcomes` counts, per job-creation month, finished jobs: settled, neither
copied nor imported, and not deleted by the user. Failed jobs (state `error`)
among them are split three ways:

- **Tool reported an error** (`tool_error_jobs`): the job has structured
  failure evidence, such as a tool error message or exit code.
- **Failed during the run** (`run_failed_jobs`): it reached `running` but left
  no tool error.
- **Failed before running** (`never_ran_jobs`).

Failure shares divide by finished jobs. `new_user_finished_jobs` and
`new_user_failed_jobs` cover accounts registered in the job's month and stay
null until every account is collected. Months without a breakdown fall back to
the legacy errored share (`errored / month_jobs`), which counts over all jobs.

## Dataset storage

**Dataset storage** is a logical byte total at an observation time, a storage
level rather than a cumulative creation counter; reclamation can reduce it.
Bytes are stored without conversion. The dashboard shows binary units (for
example PiB), as operations dashboards report disk.

### Source and scope

Galaxy's `dataset` table records `file_size`, `total_size`, `purged`, `deleted`,
`state`, `object_store_id`, and `external_filename`. `total_size` includes the
primary file and extra dataset files. Dataset associations in histories and
libraries can refer to the same dataset; sum each dataset row once rather than
joining associations and multiplying its size.

gxadmin's `dataset-storage-v1` definition (merged in gxadmin PR #198) implements
this
contract:

- Include non-purged stored datasets in configured and user-owned object stores,
  including library datasets and deleted datasets awaiting purge.
- Exclude externally linked files (`external_filename` is nonempty) and
  deferred or discarded datasets not materialized into an object store.
  Datasets in other unexpected states are counted and reported as scope
  exceptions.
- Prefer `total_size`; fall back to `file_size` only with a recorded fallback
  count. That fallback can omit extra files and makes the figure an estimate.
- If both sizes are absent, count the missing observation rather than assigning
  zero. Retain a known-byte subtotal and coverage; present incomplete coverage
  explicitly, and use null when no usable measurements exist. A verified empty
  population has a zero total.
- Record observation time, definition version, included dataset count,
  unknown-size count, fallback count and scope-exception count with the byte
  total. The observation is one server total, without a backend breakdown.

This includes storage managed through Galaxy even when the user supplies the
object store. It does not claim that the server operator owns that capacity.
Physical filesystem occupancy can additionally include caches, replicas,
backups, job working directories, temporary files, metadata, and orphaned files.
Database dataset sizes cannot establish that physical total or backend free
capacity.

The older gxadmin `query disk-usage` differs: it sums
`COALESCE(total_size, file_size, 0)` per `object_store_id`, includes linked and
deferred records, and treats absent sizes as zero.

### Quotas and storage options

The server can use a disk backend, distributed backends, hierarchical storage,
or remote object stores. Backend configuration controls user selection, privacy,
quota source, and whether usage counts against quota. User-owned object stores
are configured through templates and represented by `user_object_store` records;
their dataset IDs use the `user_objects://` object-store scheme.

`galaxy_user.disk_usage` and `user_quota_source_usage.disk_usage` are quota
accounting surfaces. They are not a complete server storage inventory: Galaxy's
accounting excludes library datasets and user-owned object stores and can
separate or exclude backend usage according to configuration. Summing user
quotas or quota usage is therefore not the chosen dataset-storage metric.

The initial dashboard does not need a quota/backend breakdown. usegalaxy.* is
free to users; quotas limit resources and are not user charges.

### Time and backfill

The collector captures the current level once per monthly cycle and keeps
the actual timestamp. `monthly_storage` keeps the newest observation of each
calendar month. Because the monthly collection that takes it completes the
previous month, the dashboard shows each observation for the month before the
one it was taken in, with its observation date; it is not relabelled as a
month-end measurement. Summing datasets created before a historical
date cannot reconstruct storage at that date after purges and size changes.
Earlier periods remain unavailable unless genuine historical observations exist.
Fleet figures disclose contributing sites, coverage, and observation dates.

### Source references

These definitions were checked against Galaxy's model and sample configurations
and gxadmin's query implementation:

- [Galaxy dataset model and size calculation](https://github.com/galaxyproject/galaxy/blob/a8304c80dc86127e72d79346217e1803a05af41f/lib/galaxy/model/__init__.py#L4811)
- [Galaxy quota accounting](https://github.com/galaxyproject/galaxy/blob/a8304c80dc86127e72d79346217e1803a05af41f/lib/galaxy/model/__init__.py#L711)
- [Object store configuration examples](https://github.com/galaxyproject/galaxy/blob/a8304c80dc86127e72d79346217e1803a05af41f/config/object_store_conf.sample.yml)
- [User-owned S3 storage template](https://github.com/galaxyproject/galaxy/blob/a8304c80dc86127e72d79346217e1803a05af41f/lib/galaxy/objectstore/templates/examples/production_aws_s3.yml)
- [gxadmin disk-usage query](https://github.com/galaxyproject/gxadmin/blob/f79d41b7bb4d22b392a3774d43407e346d57ca33/parts/22-query.sh#L1352)

## New and returning engaged accounts

gxrdb counts an account as engaged in a month when it created at least one job
then, in any state. Imported jobs are left out: they keep the original
server's creation time, so an import would count as activity months earlier.
Per-user daily activity from 2016 (`user_activity`) supplies the history before
the job collection floor. On usegalaxy.org this matches legacy `engaged`
exactly in most months and within 0.1% otherwise.

`engaged_new` counts the engaged accounts registered in the same month; the
rest are returning (`engaged_returning`). Fleet sums count site accounts, not
unique people.

## Trailing-year and long-standing accounts

`engaged_12m` counts distinct site accounts that created at least one job, by
the same activity definition, in the trailing 12 UTC months ending with the
month. It cannot be summed from monthly counts, since an account active in
several months counts once. Those accounts are also split by how many of the
months they were active: 1, 2–3, 4–6 or 7–12. 12-month retention is
`retained_12m`, the accounts active in both the trailing 12 months and the 12
before them, divided by `engaged_12m` a year earlier. The dashboard calls it
user retention and shows it for every month of the selected range.

`loyal_6m` through `loyal_120m` measure loyalty: accounts registered at least
6, 12, 24, 36, 60 or 120 months before the month's end that created a job in
the trailing 1, 3, 3, 6, 6 or 12 months. The recent period is about a tenth of
the tenure, so a long-standing user need not be active every month. Counts with
different recent periods are not nested, so a longer tenure can show more
accounts than a shorter one.

A trailing count whose period reaches back before a site's collected activity
is null, and so is a loyalty count whose age is longer than the site's oldest
account: a two-year-old site has no 3-, 5- or 10-year figures.

## Tool rankings

`monthly_tools` keeps, per month and recorded tool ID (version included), the
jobs that were neither copied nor imported, how many reported runtime and
slots, and their allocated core-hours. Jobs of user-defined tools are left
out, because users choose those tool IDs. The snapshot combines versions of one
Toolshed tool, leaves out Galaxy's internal tools (`__*`, `CONVERTER_*`,
`upload1`), and keeps every tool that reaches any month's top 200 by jobs or by
core-hours. The dashboard ranks the top 100 over the selected range by either
measure; network rankings combine servers before truncating.

Each month's snapshot also counts the distinct Toolshed tools run (IDs with
`/repos/`, versions combined). User-defined and other local tools are left out:
on org in mid-2026, one user re-versioning tools added up to 6,500 IDs a month
with one or two jobs each. The "Tools run" card shows the monthly average over
the range and a sparkline. The network page shows it only while one server
reports counts, as tools overlap between servers and counts cannot be added.

## User-defined tools

`monthly_user_tools` counts, per creation month, jobs that were neither copied
nor imported and ran a user-defined tool (`dynamic_tool_format` is
`GalaxyUserTool`), with the accounts that ran them, the distinct tools run,
the tools reused (run on at least two days in the month), finished and failed
jobs (finished as in job outcomes) and allocated
core-hours. A month is published only when every job in it reports its dynamic
tool columns, which needs gxadmin with jobs schema version 2; before that the
columns are missing, not zero. First-time users ran their first user-defined
tool job that month, counted from the first collected month, and are null
while an earlier month is incomplete. Tool names are not published: users
write them and they can be personal.

Galaxy stores every save of a user-defined tool as a new dynamic tool, so a
tool is counted by its owner and the ID written in it, not by the saved copy a
job ran. A renamed tool, such as `_v2` after `_v1`, still counts as a new
one. Some users write a new tool for almost every job, which inflates the
count; the reused figure leaves those one-off tools out.

