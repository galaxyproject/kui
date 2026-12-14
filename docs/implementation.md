# Implementation reference

This reference is for developers and agents. Start with the
[architecture overview](architecture.md) for the purpose and data flow.

## Stack, registry, and snapshots

KUI uses Astro, Vue, Tailwind CSS, and ECharts. The repository's `package.json`,
lockfile, and `.nvmrc` define the toolchain.

```text
Galaxy → gxadmin → collector/kui.sh → per-site BigQuery aggregate tables
  → scripts/fetch-data.mjs → committed JSON → Astro build → GitHub Pages
```

`servers.yml` defines server identities, display colors, and exact table names.
Table names are never derived: org uses `users`, `jobs`, and `usage-us`.
Other registry entries may omit unpopulated data families.

The fetch script explicitly selects known columns from each registered table
and merges them into ascending monthly records. Missing months and families
remain null. Each server has a JSON snapshot; `index.json` records first/latest
months and row counts. Builds and frontend contributions need no GCP access.

Snapshots currently use schema version 1 and contain `server`, `generatedAt`,
and `months`. Each month contains nullable `users`, `jobs`, and `usage` groups.
Snapshots of the server gxrdb publishes add optional month groups (`compute`,
`engagement`, `outcomes`) and top-level `tools` and `storage`. Local previews
built with `--gxrdb` alone go to `data/snapshots-local/`, which is not
committed and which local builds prefer over `data/snapshots/`. See
`src/lib/types.ts` and `src/lib/schema.ts` for the authoritative fields.
Changing the collection schema requires coordinated changes to collector table
schemas, fetch columns, validation, types, consumers, and fixtures.

## Frontend boundaries

- `src/pages/index.astro` loads the network inputs.
- `src/pages/[server]/index.astro` generates a page for each registered server.
- Each page has one Vue dashboard island using `client:load`; its date range
  drives all cards and charts. `useMonthRange.ts` reads and updates URL
  parameters.
- `metrics.ts` holds pure metric calculations. `aggregate.ts` aligns server
  series and calculates cross-server figures. These calculations depend on the
  selected range and run in the dashboard.
- `ClientChart.vue` imports ECharts and its Vue renderer after mount. Keep DOM
  dependencies out of server rendering. Preserve callers' chart heights; adding
  `h-full` to the wrapper can trigger a grow/measure autoresize loop.
- `src/styles/global.css` defines Galaxy design tokens and shared utilities.
  Fonts are self-hosted under `public/fonts/`.
- Internal links use `withBase()` from `src/lib/paths.ts`. The custom domain
  `https://kui.galaxyproject.org/` uses base `/`; keep the helper so links and
  fonts continue to respect the configured base.

## Data semantics

Missing values remain null. Averages skip nulls; ratios with absent inputs or
zero denominators are unavailable. Counter deltas and moving averages use the
full history before the displayed range is selected. Missing months must remain
visible, and negative counter changes must not be clamped away.

The one- and two-year presets select inclusive spans of 13 and 25 months.
Year-over-year comparisons therefore include matching calendar endpoints.
The per-server dashboard has Users (including long-standing users), Jobs and
compute, Job outcomes, Content, and Tools sections; the network page adds a
servers table. Each gxrdb-backed card or chart appears only when its data is
present, so a page built from legacy snapshots shows the legacy figures alone.
Content shows counter changes per month; tool installs remain an absolute
observation-time count.

Current aggregate headlines sum each server's latest available value inside
the selected range. They disclose missing servers and differing contribution
months; they are not common-cutoff totals. Metric and date definitions must
remain explicit when changing this behavior.

## gxrdb integration

gxadmin remains mandatory for database extraction: its `galaxy
job-observation-bounds` and `galaxy export-job-observations` commands write
source CSVs from one read-only snapshot. `collector/gxrdb.py`, run through
`collector/kui.sh --gxrdb-monthly`, plans the work, attaches identities,
packages bundles and uploads them to the private BigQuery intake tables. The
central code in `scripts/gxrdb/`, run daily by
`.github/workflows/gxrdb-process.yml`, accepts complete bundles, retains
observations and rebuilds facts and monthly summaries.
`scripts/gxrdb/schema.mjs` generates every table schema from
`schemas/gxrdb/export-v1.json`; `gxrdb/dev.json` configures the development
datasets.

Raw job, metric and account tables are private. Public snapshots contain
dashboard summaries, not job or account records. Normalization runs centrally
and can be replayed without source extraction. Consumed-CPU normalization is
not implemented; allocated core-hours does not depend on it.

Only usegalaxy.org runs the pilot. Its gxrdb summaries are published, as
development data, beside the legacy monthly figures that every server still
provides. Retain the legacy sources until each replacement's definitions,
coverage and counts are validated.

- [gxrdb development operations](gxrdb-operations.md): collection, processing,
  recovery and local previews.
- [Metric definitions](metrics.md): legacy and gxrdb metrics.
- [Export contract](gxrdb-export-contract.md): the source bundle contract.
- [Operations](operations.md): setup, refresh, deployment and release checks.
