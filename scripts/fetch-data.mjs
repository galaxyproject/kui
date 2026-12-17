#!/usr/bin/env node
// Fetch per-server KUI metrics from BigQuery and write JSON snapshots that are
// committed to the repo, so the site builds with no GCP access.
//
// Usage: node scripts/fetch-data.mjs [--server <id>] [--dry-run] [--gxrdb <config>]
//
// gxrdb summaries (allocated compute, engaged users, job outcomes, top tools
// and stored data) are read through the config's publication dataset, views
// of the private tables. A normal refresh writes data/snapshots/ and adds them
// for the server gxrdb/dev.json publishes while it says "publish": true.
// --gxrdb <config> instead previews that config's server, with its summaries,
// in data/snapshots-local/, which is not committed and which the site prefers
// over data/snapshots/ when present.

import { BigQuery } from '@google-cloud/bigquery';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { validateConfig } from './gxrdb/lib.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const publicSnapshotDir = join(repoRoot, 'data', 'snapshots');
const localSnapshotDir = join(repoRoot, 'data', 'snapshots-local');

const COLUMNS = {
  users: [
    'total_registered',
    'new_registrations',
    'engaged',
    'engaged_day_plus',
    'new_engaged_day_plus',
  ],
  jobs: [
    'total_jobs',
    'month_jobs',
    'by_new_users',
    'by_new_users_engaged_day_plus',
    'errored',
    'errored_by_new_users',
  ],
  usage: [
    'total_histories',
    'total_datasets',
    'total_workflows',
    'total_workflow_invocations',
    'tool_installs',
  ],
};

function parseArgs(argv) {
  const args = { server: null, dryRun: false, gxrdb: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--server') args.server = argv[++i];
    else if (argv[i] === '--dry-run') args.dryRun = true;
    else if (argv[i] === '--gxrdb') args.gxrdb = argv[++i];
  }
  // A missing config path would otherwise fall back to a public refresh.
  if (argv.includes('--gxrdb') && !args.gxrdb?.endsWith('.json')) throw new Error('--gxrdb needs a config file');
  if (args.gxrdb && args.server) throw new Error('--gxrdb previews its config\'s server; leave out --server');
  return args;
}

function monthKey(value) {
  // BigQuery DATE comes back as a BigQueryDate wrapper ({ value: 'YYYY-MM-DD' }).
  const raw = typeof value === 'string' ? value : value?.value;
  if (!raw) throw new Error(`Unparseable month value: ${JSON.stringify(value)}`);
  return raw.slice(0, 7);
}

function toNumber(value) {
  if (value === null || value === undefined) return null;
  return Number(value);
}

async function fetchTable(bq, project, dataset, table, kind) {
  const columns = COLUMNS[kind].map((c) => `\`${c}\``).join(', ');
  const query = `SELECT month, ${columns} FROM \`${project}.${dataset}.${table}\` ORDER BY month`;
  const [rows] = await bq.query({ query, location: 'US' });
  return rows;
}

// Months are published once the collection cutoff has passed their end and
// their jobs have been collected. Unfinished jobs are left out of the totals
// until a later collection sees them finish.
async function fetchCompute(bq, gxrdb) {
  const table = (name) => `\`${gxrdb.projectId}.${gxrdb.publicationDataset}.${name}\``;
  const query = `
    SELECT m.created_month AS month, CAST(ROUND(m.allocated_core_hours, 2) AS STRING) AS allocated_core_hours
    FROM ${table('monthly_compute')} m
    JOIN ${table('published_job_months')} p ON p.server_id = m.server_id AND p.source_epoch = m.source_epoch
      AND p.month = m.created_month
    WHERE m.server_id = @server AND m.source_epoch = @epoch AND m.created_month >= '1970-01-01'
    ORDER BY month`;
  const [rows] = await bq.query({
    query,
    location: gxrdb.location,
    params: { server: gxrdb.serverId, epoch: gxrdb.sourceEpoch },
  });
  return new Map(
    rows.map((row) => [
      monthKey(row.month),
      {
        allocated_core_hours: toNumber(row.allocated_core_hours),
      },
    ]),
  );
}

const ENGAGEMENT_COLUMNS = ['engaged_12m', 'active_1_month', 'active_2_3_months', 'active_4_6_months', 'active_7_12_months',
  'retained_12m', 'loyal_6m', 'loyal_12m', 'loyal_24m', 'loyal_36m', 'loyal_60m', 'loyal_120m'];

async function fetchEngagement(bq, gxrdb) {
  const [rows] = await bq.query({
    query: `
      SELECT activity_month AS month, engaged_new, engaged - engaged_new AS engaged_returning, ${ENGAGEMENT_COLUMNS.join(', ')}
      FROM \`${gxrdb.projectId}.${gxrdb.publicationDataset}.monthly_engagement\`
      WHERE server_id = @server AND source_epoch = @epoch AND status = 'complete'
      ORDER BY month`,
    location: gxrdb.location,
    params: { server: gxrdb.serverId, epoch: gxrdb.sourceEpoch },
  });
  return new Map(
    rows.map((row) => [
      monthKey(row.month),
      {
        engaged_new: toNumber(row.engaged_new),
        engaged_returning: toNumber(row.engaged_returning),
        ...Object.fromEntries(ENGAGEMENT_COLUMNS.map((column) => [column, toNumber(row[column])])),
      },
    ]),
  );
}

const OUTCOME_COLUMNS = ['finished_jobs', 'tool_error_jobs', 'run_failed_jobs', 'never_ran_jobs',
  'new_user_finished_jobs', 'new_user_failed_jobs'];

async function fetchOutcomes(bq, gxrdb) {
  const [rows] = await bq.query({
    query: `
      SELECT created_month AS month, ${OUTCOME_COLUMNS.join(', ')}
      FROM \`${gxrdb.projectId}.${gxrdb.publicationDataset}.monthly_outcomes\`
      WHERE server_id = @server AND source_epoch = @epoch AND status = 'complete'
      ORDER BY month`,
    location: gxrdb.location,
    params: { server: gxrdb.serverId, epoch: gxrdb.sourceEpoch },
  });
  return new Map(
    rows.map((row) => [
      monthKey(row.month),
      Object.fromEntries(OUTCOME_COLUMNS.map((column) => [column, toNumber(row[column])])),
    ]),
  );
}

async function fetchStorage(bq, gxrdb) {
  const table = (name) => `\`${gxrdb.projectId}.${gxrdb.publicationDataset}.${name}\``;
  const [rows] = await bq.query({
    query: `
      SELECT FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', observation_time) AS observed_at,
        CAST(known_bytes AS STRING) AS known_bytes, included_dataset_count, unknown_size_count
      FROM ${table('monthly_storage')}
      WHERE server_id = @server AND source_epoch = @epoch
      ORDER BY observation_time`,
    location: gxrdb.location,
    params: { server: gxrdb.serverId, epoch: gxrdb.sourceEpoch },
  });
  return rows.map((row) => ({
    observed_at: row.observed_at,
    known_bytes: toNumber(row.known_bytes),
    included_dataset_count: toNumber(row.included_dataset_count),
    unknown_size_count: toNumber(row.unknown_size_count),
  }));
}

// Galaxy's own upload, conversion, metadata and collection-operation tools
// are left out of the ranking; versions of one Toolshed tool are combined.
// Every month's top 200 by jobs or by core-hours are kept, so the dashboard
// can rank any selected range without carrying ~2,400 tools a month. Each
// month also carries its count of distinct Toolshed tools run: user-defined
// and other local tools are left out, as one user re-versioning a tool can
// add thousands of IDs in a month.
const TOOL_CANDIDATES_PER_MONTH = 200;
async function fetchTools(bq, gxrdb) {
  const table = (name) => `\`${gxrdb.projectId}.${gxrdb.publicationDataset}.${name}\``;
  const query = `
    WITH published AS (
      SELECT month FROM ${table('published_job_months')}
      WHERE server_id = @server AND source_epoch = @epoch
    ), tools AS (
      SELECT t.created_month AS month,
        REGEXP_REPLACE(t.tool_id_raw, r'^(.*/repos/[^/]+/[^/]+/[^/]+)/[^/]+$', r'\\1') AS tool,
        SUM(t.job_count) AS jobs, SUM(t.allocated_core_hours) AS core_hours
      FROM ${table('monthly_tools')} t JOIN published p ON p.month = t.created_month
      WHERE t.server_id = @server AND t.source_epoch = @epoch AND t.created_month >= '1970-01-01'
        AND t.tool_id_raw IS NOT NULL AND NOT STARTS_WITH(t.tool_id_raw, '__')
        AND NOT STARTS_WITH(t.tool_id_raw, 'CONVERTER_') AND t.tool_id_raw != 'upload1'
      GROUP BY month, tool
    ), candidates AS (
      SELECT DISTINCT tool FROM (
        SELECT tool, core_hours,
          RANK() OVER (PARTITION BY month ORDER BY jobs DESC) AS by_jobs,
          RANK() OVER (PARTITION BY month ORDER BY core_hours DESC) AS by_core_hours
        FROM tools)
      WHERE by_jobs <= ${TOOL_CANDIDATES_PER_MONTH}
        OR (core_hours IS NOT NULL AND by_core_hours <= ${TOOL_CANDIDATES_PER_MONTH})
    ), tool_months AS (SELECT month, COUNTIF(STRPOS(tool, '/repos/') > 0) AS distinct_tools FROM tools GROUP BY month)
    SELECT FORMAT_DATE('%Y-%m', p.month) AS month, p.distinct_tools, c.tool, t.jobs,
      CAST(ROUND(t.core_hours, 1) AS STRING) AS core_hours
    FROM tool_months p CROSS JOIN candidates c LEFT JOIN tools t ON t.month = p.month AND t.tool = c.tool
    ORDER BY c.tool, month`;
  const [rows] = await bq.query({
    query,
    location: gxrdb.location,
    params: { server: gxrdb.serverId, epoch: gxrdb.sourceEpoch },
  });
  const months = [...new Set(rows.map((row) => row.month))].sort();
  const distinctTools = months.map(() => 0);
  const byTool = new Map();
  for (const row of rows) {
    if (!byTool.has(row.tool)) {
      byTool.set(row.tool, { id: row.tool, jobs: months.map(() => 0), core_hours: months.map(() => 0) });
    }
    const entry = byTool.get(row.tool);
    const index = months.indexOf(row.month);
    distinctTools[index] = toNumber(row.distinct_tools);
    // Collected months are complete, so a tool with no jobs that month ran
    // zero jobs; core-hours stay null when its jobs reported no metrics.
    entry.jobs[index] = toNumber(row.jobs) ?? 0;
    entry.core_hours[index] = row.jobs === null ? 0 : toNumber(row.core_hours);
  }
  return { months, distinct_tools: distinctTools, entries: [...byTool.values()] };
}

const USER_TOOL_COLUMNS = ['udt_jobs', 'udt_finished_jobs', 'udt_failed_jobs', 'udt_users', 'udt_first_time_users', 'udt_tools', 'udt_reused_tools'];

// Months whose every job has its user-defined tool columns, among the
// published job months. A first-time count also needs every earlier month
// complete, since a gap could hide a user's first month.
async function fetchUserTools(bq, gxrdb) {
  const table = (name) => `\`${gxrdb.projectId}.${gxrdb.publicationDataset}.${name}\``;
  const [rows] = await bq.query({
    query: `
      WITH months AS (
        SELECT u.*, u.observed_jobs = u.job_count AND p.month IS NOT NULL AS complete
        FROM ${table('monthly_user_tools')} u
        LEFT JOIN ${table('published_job_months')} p ON p.server_id = u.server_id AND p.source_epoch = u.source_epoch
          AND p.month = u.created_month
        WHERE u.server_id = @server AND u.source_epoch = @epoch
          AND u.created_month >= (SELECT MIN(month) FROM ${table('published_job_months')}
            WHERE server_id = @server AND source_epoch = @epoch)
      ), history AS (
        SELECT *, LOGICAL_AND(complete) OVER (ORDER BY created_month) AS complete_so_far FROM months
      )
      SELECT created_month AS month, ${USER_TOOL_COLUMNS.filter((c) => c !== 'udt_first_time_users').join(', ')},
        IF(complete_so_far, udt_first_time_users, NULL) AS udt_first_time_users,
        CAST(ROUND(udt_core_hours, 2) AS STRING) AS udt_core_hours
      FROM history WHERE complete
      ORDER BY month`,
    location: gxrdb.location,
    params: { server: gxrdb.serverId, epoch: gxrdb.sourceEpoch },
  });
  return new Map(
    rows.map((row) => [
      monthKey(row.month),
      Object.fromEntries([...USER_TOOL_COLUMNS, 'udt_core_hours'].map((column) => [column, toNumber(row[column])])),
    ]),
  );
}

function allMonthsBetween(first, last) {
  const months = [];
  let [year, month] = first.split('-').map(Number);
  const [lastYear, lastMonth] = last.split('-').map(Number);
  while (year < lastYear || (year === lastYear && month <= lastMonth)) {
    months.push(`${year}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
}

// `families` maps each gxrdb family (compute, engagement) to its rows by month.
function mergeIntoMonths(tableRows, families = {}) {
  const byMonth = new Map();
  const empty = () => ({
    users: null,
    jobs: null,
    usage: null,
    ...Object.fromEntries(Object.keys(families).map((name) => [name, null])),
  });
  for (const [kind, rows] of Object.entries(tableRows)) {
    for (const row of rows) {
      const key = monthKey(row.month);
      if (!byMonth.has(key)) byMonth.set(key, empty());
      const metrics = {};
      for (const column of COLUMNS[kind]) metrics[column] = toNumber(row[column]);
      byMonth.get(key)[kind] = metrics;
    }
  }
  for (const [name, rows] of Object.entries(families)) {
    for (const [key, metrics] of rows) {
      if (!byMonth.has(key)) byMonth.set(key, empty());
      byMonth.get(key)[name] = metrics;
    }
  }
  if (byMonth.size === 0) return [];

  // Emit a continuous month axis so gaps stay visible as nulls rather than
  // collapsing into a misleading straight line.
  const sorted = [...byMonth.keys()].sort();
  return allMonthsBetween(sorted[0], sorted[sorted.length - 1]).map((month) => ({
    month,
    ...(byMonth.get(month) ?? empty()),
  }));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const registry = parse(await readFile(join(repoRoot, 'servers.yml'), 'utf8'));
  const preview = Boolean(args.gxrdb);
  const gxrdb = validateConfig(JSON.parse(await readFile(join(repoRoot, args.gxrdb ?? 'gxrdb/dev.json'), 'utf8')));
  // The committed snapshots carry gxrdb figures only while the config
  // publishes them; setting "publish": false takes them back out.
  const gxrdbServer = preview || gxrdb.publish === true ? gxrdb.serverId : null;
  const only = preview ? gxrdb.serverId : args.server;
  const servers = only ? registry.servers.filter((s) => s.id === only) : registry.servers;

  if (servers.length === 0) {
    console.error(`No server matching '${only}' in servers.yml`);
    process.exit(1);
  }

  const bq = new BigQuery({ projectId: registry.project });
  const snapshotDir = preview ? localSnapshotDir : publicSnapshotDir;
  const generatedAt = new Date().toISOString();
  const failures = [];
  const indexEntries = [];

  for (const server of servers) {
    const failuresBefore = failures.length;
    const tableRows = {};
    for (const kind of ['users', 'jobs', 'usage']) {
      const table = server.tables?.[kind];
      if (!table) {
        console.warn(`  ${server.id}: no '${kind}' table in registry, skipping`);
        continue;
      }
      try {
        tableRows[kind] = await fetchTable(bq, registry.project, registry.dataset, table, kind);
        console.log(`  ${server.id}: ${table} → ${tableRows[kind].length} rows`);
      } catch (error) {
        failures.push(`${server.id}/${table}: ${error.message}`);
      }
    }

    const families = {};
    let tools = null;
    let storage = null;
    if (gxrdbServer === server.id) {
      try {
        families.compute = await fetchCompute(bq, gxrdb);
        console.log(`  ${server.id}: gxrdb compute → ${families.compute.size} months`);
        families.engagement = await fetchEngagement(bq, gxrdb);
        console.log(`  ${server.id}: gxrdb engagement → ${families.engagement.size} complete months`);
        families.outcomes = await fetchOutcomes(bq, gxrdb);
        console.log(`  ${server.id}: gxrdb job outcomes → ${families.outcomes.size} complete months`);
        families.user_tools = await fetchUserTools(bq, gxrdb);
        console.log(`  ${server.id}: gxrdb user-defined tools → ${families.user_tools.size} complete months`);
        tools = await fetchTools(bq, gxrdb);
        console.log(`  ${server.id}: gxrdb tools → ${tools.entries.length} candidates`);
        storage = await fetchStorage(bq, gxrdb);
        console.log(`  ${server.id}: gxrdb storage → ${storage.length} observations`);
      } catch (error) {
        failures.push(`${server.id}/gxrdb: ${error.message}`);
      }
    }

    const months = mergeIntoMonths(tableRows, families);
    const snapshot = { schemaVersion: 1, server: server.id, generatedAt, months, ...(tools ? { tools } : {}), ...(storage ? { storage } : {}) };

    indexEntries.push({
      server: server.id,
      firstMonth: months.length ? months[0].month : null,
      latestMonth: months.length ? months[months.length - 1].month : null,
      monthCount: months.length,
    });

    // A failed read must not replace a complete snapshot with a partial one.
    if (!args.dryRun && failures.length === failuresBefore) {
      await mkdir(snapshotDir, { recursive: true });
      await writeFile(join(snapshotDir, `${server.id}.json`), `${JSON.stringify(snapshot, null, 2)}\n`);
    }
  }

  if (failures.length) {
    console.error('\nFailed to read tables:');
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }

  // A server that is behind on the latest month is worth flagging but is not
  // an error: admins run the collector on their own cron.
  const latest = indexEntries.map((e) => e.latestMonth).filter(Boolean).sort().pop();
  for (const entry of indexEntries) {
    if (entry.latestMonth !== latest) {
      console.warn(`WARNING: ${entry.server} latest month is ${entry.latestMonth}, behind ${latest}`);
    }
  }

  if (!args.dryRun && !args.server && !preview) {
    const index = { schemaVersion: 1, generatedAt, servers: indexEntries };
    await writeFile(join(snapshotDir, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  }

  console.log(
    `\n${args.dryRun ? 'Would write' : 'Wrote'} ${indexEntries.length} snapshot(s) through ${latest}.`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
