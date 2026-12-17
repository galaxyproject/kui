import { readJson, isMain } from './lib.mjs';

const types = { uuid: 'STRING', string: 'STRING', int64: 'INTEGER', utc_timestamp: 'TIMESTAMP', utc_date: 'DATE', boolean: 'BOOLEAN', decimal_text: 'STRING', json_array_text: 'STRING' };
// Months since registration, and the trailing months in which an account
// must have run a job to count, about a tenth of the tenure.
export const LOYALTY = [
  { tenure: 6, window: 1 }, { tenure: 12, window: 3 }, { tenure: 24, window: 3 },
  { tenure: 36, window: 6 }, { tenure: 60, window: 6 }, { tenure: 120, window: 12 },
];
const field = (name, type, required = false) => ({ name, type, mode: required ? 'REQUIRED' : 'NULLABLE' });
export function definitions(contract) {
  const out = { contractVersion: contract.contractVersion, tables: {} };
  for (const [name, component] of Object.entries(contract.components)) {
    const fields = [...contract.envelope, ...component.fields].map(f => {
      if (!types[f.type]) throw new Error('unknown_contract_type');
      return field(f.name, types[f.type], !f.nullable);
    });
    for (const [layer, id] of [['intake', name], ['central', `retained_${name}`]]) {
      out.tables[`${layer}.${id}`] = { schema: { fields }, timePartitioning: { type: 'DAY' }, clustering: { fields: ['server_id', 'source_epoch', 'bundle_id'] } };
    }
  }
  out.tables['intake.manifests'] = { schema: { fields: [
    field('bundle_id', 'STRING', true), field('server_id', 'STRING', true), field('source_epoch', 'STRING', true),
    field('observation_generation', 'INTEGER', true), field('manifest_json', 'STRING', true),
    field('submitted_at', 'TIMESTAMP', true), field('transport_json', 'STRING'),
  ] }, timePartitioning: { type: 'DAY', field: 'submitted_at' }, clustering: { fields: ['server_id', 'bundle_id'] } };
  out.tables['central.acceptance_records'] = { schema: { fields: [
    field('bundle_id', 'STRING', true), field('server_id', 'STRING', true), field('source_epoch', 'STRING', true),
    field('observation_generation', 'INTEGER', true), field('manifest_sha256', 'STRING', true),
    field('status', 'STRING', true), field('reason_code', 'STRING'), field('recorded_at', 'TIMESTAMP', true),
  ] }, timePartitioning: { type: 'DAY', field: 'recorded_at' }, clustering: { fields: ['server_id', 'bundle_id'] } };
  // Collector sees only its receipts, never retained observations or processing tables.
  out.tables['central.org_receipts'] = { schema: structuredClone(out.tables['central.acceptance_records'].schema) };
  out.tables['central.org_receipts'].schema.fields.push(field('manifest_json','STRING'), field('pending_jobs_json','STRING'));
  out.tables['central.coverage'] = { schema: { fields: [
    field('server_id', 'STRING', true), field('source_epoch', 'STRING', true), field('family', 'STRING', true),
    field('creation_month', 'DATE', true), field('status', 'STRING', true), field('observed_at', 'TIMESTAMP', true),
    field('details_json', 'STRING', true),
  ] }, timePartitioning: { type: 'MONTH', field: 'creation_month' }, clustering: { fields: ['server_id', 'family'] } };
  out.tables['central.publications'] = { schema: { fields: [
    field('revision_id', 'STRING', true), field('server_id', 'STRING', true), field('creation_month', 'DATE', true),
    field('family', 'STRING', true), field('status', 'STRING', true), field('recorded_at', 'TIMESTAMP', true),
    field('lineage_json', 'STRING', true),
  ] }, timePartitioning: { type: 'MONTH', field: 'creation_month' }, clustering: { fields: ['server_id', 'family'] } };
  out.tables['central.processing_runs'] = { schema: { fields: [
    field('run_id', 'STRING', true), field('started_at', 'TIMESTAMP', true), field('finished_at', 'TIMESTAMP', true),
    field('status', 'STRING', true), field('manifest_count', 'INTEGER', true), field('workflow_run_id', 'STRING'),
  ] }, timePartitioning: { type: 'DAY', field: 'started_at' } };
  out.tables['central.retained_manifests'] = structuredClone(out.tables['intake.manifests']);
  out.tables['central.retained_manifests'].schema.fields.push(
    field('selection_low', 'INTEGER'), field('selection_high', 'INTEGER'),
    { name:'selection_ids', type:'INTEGER', mode:'REPEATED' });
  out.tables['central.quarantine'] = { schema: { fields: [
    field('submission_sha256', 'STRING', true), field('bundle_id', 'STRING'), field('reason_code', 'STRING', true),
    field('manifest_json', 'STRING', true), field('recorded_at', 'TIMESTAMP', true),
  ] }, timePartitioning: { type: 'DAY', field: 'recorded_at' } };
  out.tables['central.applied_bundles'] = { schema: { fields: [
    field('bundle_id', 'STRING', true), field('server_id', 'STRING', true), field('source_epoch', 'STRING', true),
    field('revision_id', 'STRING', true), field('applied_at', 'TIMESTAMP', true),
  ] }, timePartitioning: { type: 'DAY', field: 'applied_at' } };
  // BigQuery appends added columns, so job fields from later schema versions
  // follow the fact columns.
  const jobFields = since => out.tables['intake.jobs'].schema.fields.filter(f => {
    const source = contract.components.jobs.fields.find(x => x.name === f.name);
    return since(source?.since ?? 1);
  });
  out.tables['central.fact_jobs'] = { schema: { fields: [
    ...jobFields(version => version === 1),
    field('content_bundle_id', 'STRING', true), field('observed_at', 'TIMESTAMP', true),
    field('created_month', 'DATE'), field('is_present', 'BOOLEAN', true), field('is_terminal', 'BOOLEAN', true),
    field('compute_eligibility', 'STRING', true), field('runtime_seconds', 'BIGNUMERIC'),
    field('slots_allocated', 'BIGNUMERIC'), field('memory_allocated_mb_raw', 'BIGNUMERIC'),
    field('runtime_status', 'STRING', true), field('slots_status', 'STRING', true), field('memory_allocation_status', 'STRING', true),
    field('allocation_status', 'STRING', true), field('allocated_core_hours', 'BIGNUMERIC'),
    field('cpu_trust_status', 'STRING', true), field('memory_trust_status', 'STRING', true), field('oom_trust_status', 'STRING', true),
    field('cgroup_version', 'STRING', true), field('revision_id', 'STRING', true),
    field('cpu_metric_present', 'BOOLEAN'), field('memory_metric_present', 'BOOLEAN'), field('oom_metric_present', 'BOOLEAN'),
    ...jobFields(version => version > 1),
  ] }, timePartitioning: { type: 'MONTH', field: 'created_month' }, clustering: { fields: ['server_id', 'source_epoch', 'job_id'] }, requirePartitionFilter: true };
  out.tables['central.monthly_compute'] = { schema: { fields: [
    field('server_id', 'STRING', true), field('source_epoch', 'STRING', true), field('created_month', 'DATE', true),
    field('job_count', 'INTEGER', true), field('eligible_terminal_jobs', 'INTEGER', true), field('allocation_jobs', 'INTEGER', true),
    field('pending_jobs', 'INTEGER', true), field('allocated_core_hours', 'BIGNUMERIC'), field('revision_id', 'STRING', true),
  ] }, timePartitioning: { type: 'MONTH', field: 'created_month' }, clustering: { fields: ['server_id', 'source_epoch'] }, requirePartitionFilter: true };
  // Every tool ID as recorded, version included; grouping and ranking happen
  // when the dashboard snapshot is built.
  out.tables['central.monthly_tools'] = { schema: { fields: [
    field('server_id', 'STRING', true), field('source_epoch', 'STRING', true), field('created_month', 'DATE', true),
    field('tool_id_raw', 'STRING'), field('job_count', 'INTEGER', true), field('allocation_jobs', 'INTEGER', true),
    field('allocated_core_hours', 'BIGNUMERIC'), field('revision_id', 'STRING', true),
  ] }, timePartitioning: { type: 'MONTH', field: 'created_month' }, clustering: { fields: ['server_id', 'source_epoch', 'tool_id_raw'] }, requirePartitionFilter: true };
  // User-defined tools per creation month, over jobs that were neither copied
  // nor imported. `observed_jobs` counts those whose source exported the
  // dynamic tool columns; a month is complete only when that is all of them.
  // First-time users ran their first user-defined tool job that month, among
  // the months collected.
  out.tables['central.monthly_user_tools'] = { schema: { fields: [
    field('server_id', 'STRING', true), field('source_epoch', 'STRING', true), field('created_month', 'DATE', true),
    field('job_count', 'INTEGER', true), field('observed_jobs', 'INTEGER', true), field('udt_jobs', 'INTEGER', true),
    field('udt_finished_jobs', 'INTEGER', true), field('udt_failed_jobs', 'INTEGER', true), field('udt_users', 'INTEGER', true),
    field('udt_first_time_users', 'INTEGER', true), field('udt_tools', 'INTEGER', true), field('udt_core_hours', 'BIGNUMERIC'),
    field('revision_id', 'STRING', true), field('udt_reused_tools', 'INTEGER'),
  ] }, clustering: { fields: ['server_id', 'source_epoch'] } };
  // The newest observation in each calendar month stands for that month.
  out.tables['central.monthly_storage'] = { schema: { fields: [
    field('server_id', 'STRING', true), field('source_epoch', 'STRING', true), field('observed_month', 'DATE', true),
    field('observation_time', 'TIMESTAMP', true), field('known_bytes', 'INTEGER'), field('included_dataset_count', 'INTEGER', true),
    field('unknown_size_count', 'INTEGER', true), field('fallback_size_count', 'INTEGER', true), field('scope_exception_count', 'INTEGER', true),
    field('definition_version', 'STRING', true), field('bundle_id', 'STRING', true), field('revision_id', 'STRING', true),
  ] }, clustering: { fields: ['server_id', 'source_epoch'] } };
  // Distinct accounts that created a job in the month (any state), and those
  // registered that month. Imported jobs keep their original creation time and
  // would count an import as activity months earlier, so they are left out.
  out.tables['central.monthly_engagement'] = { schema: { fields: [
    field('server_id', 'STRING', true), field('source_epoch', 'STRING', true), field('activity_month', 'DATE', true),
    field('engaged', 'INTEGER', true), field('engaged_new', 'INTEGER', true), field('status', 'STRING', true),
    field('revision_id', 'STRING', true),
    // Distinct accounts active in the trailing 12 months, those accounts by
    // how many of the months they were active, and how many of them were also
    // active in the 12 months before. Trailing counts are null while their
    // window reaches back before collected activity.
    ...['engaged_12m', 'active_1_month', 'active_2_3_months', 'active_4_6_months', 'active_7_12_months', 'retained_12m'].map(name => field(name, 'INTEGER')),
    // Accounts registered at least `tenure` months before the month's end that
    // ran a job in the trailing `window` months (see LOYALTY).
    ...LOYALTY.map(({ tenure }) => field(`loyal_${tenure}m`, 'INTEGER')),
  ] }, clustering: { fields: ['server_id', 'source_epoch'] } };
  // Finished jobs per creation month (neither copied nor imported, settled,
  // not deleted by the user) and how the failed ones failed.
  out.tables['central.monthly_outcomes'] = { schema: { fields: [
    field('server_id', 'STRING', true), field('source_epoch', 'STRING', true), field('created_month', 'DATE', true),
    field('finished_jobs', 'INTEGER', true), field('tool_error_jobs', 'INTEGER', true), field('run_failed_jobs', 'INTEGER', true),
    field('never_ran_jobs', 'INTEGER', true), field('new_user_finished_jobs', 'INTEGER'), field('new_user_failed_jobs', 'INTEGER'),
    field('status', 'STRING', true), field('revision_id', 'STRING', true),
  ] }, clustering: { fields: ['server_id', 'source_epoch'] } };
  const factKeys = { users: 'user_id', job_states: 'job_id', failure_evidence: 'job_id', job_datasets: 'job_id',
    dataset_features: 'dataset_instance_id', dataset_numeric_features: 'dataset_instance_id' };
  for (const [name, key] of Object.entries(factKeys)) {
    out.tables[`central.fact_${name}`] = { schema: { fields: [...out.tables[`central.retained_${name}`].schema.fields, field('revision_id', 'STRING', true)] },
      clustering: { fields: ['server_id', 'source_epoch', key] } };
  }
  out.tables['central.fact_job_io'] = { schema: { fields: [
    field('server_id', 'STRING', true), field('source_epoch', 'STRING', true), field('job_id', 'INTEGER', true), field('direction', 'STRING', true),
    field('links', 'INTEGER', true), field('missing_references', 'INTEGER', true), field('dataset_count', 'INTEGER'),
    field('resolved_datasets', 'INTEGER', true), field('unknown_sizes', 'INTEGER', true), field('total_bytes', 'INTEGER'),
    field('known_bytes', 'INTEGER', true), field('max_bytes', 'INTEGER'), field('revision_id', 'STRING', true),
  ] }, clustering: { fields: ['server_id', 'source_epoch', 'job_id'] } };
  out.tables['central.fact_user_activity'] = { schema: { fields: [
    field('server_id', 'STRING', true), field('source_epoch', 'STRING', true), field('user_id', 'INTEGER', true),
    field('activity_date', 'DATE'), field('imported', 'BOOLEAN'), field('job_count', 'INTEGER', true), field('revision_id', 'STRING', true),
  ] }, clustering: { fields: ['server_id', 'source_epoch', 'user_id'] } };
  return out;
}
if (isMain(import.meta.url)) console.log(JSON.stringify(definitions(await readJson('schemas/gxrdb/export-v1.json')), null, 2));
