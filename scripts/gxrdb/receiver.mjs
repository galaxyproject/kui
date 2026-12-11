import { contract, definitions, BundleError, check, sha256, settledSQL, validateBundle, verifyLoadJobs } from './bundle.mjs';
import { tableName } from './lib.mjs';

export function selectionSQL(selection, column = 'job_id') {
  return selection.mode === 'id_range' ? `(${column} > @low AND ${column} <= @high)` : `${column} IN UNNEST(@ids)`;
}
export function selectionParameters(m) {
  if (m.selection.mode === 'observation') return { params: {}, types: {} };
  return m.selection.mode === 'id_range' ? { params: { low: m.selection.lowExclusive, high: m.selection.highInclusive }, types: { low: 'INT64', high: 'INT64' } } : { params: { ids: m.selection.ids }, types: { ids: ['INT64'] } };
}
export function acceptanceSQL(bundle, c) {
  const { manifest: m } = bundle;
  const central = id => tableName(c, c.centralDataset, id);
  const intake = id => tableName(c, c.intakeDataset, id);
  let sql = `BEGIN TRANSACTION;
    DELETE FROM ${central('acceptance_records')} WHERE FALSE;
    ASSERT NOT EXISTS (SELECT 1 FROM ${central('acceptance_records')} WHERE bundle_id=@id
      AND (status != 'accepted' OR manifest_sha256 != @hash OR server_id != @server OR source_epoch != @epoch OR observation_generation != @generation)) AS 'gxrdb_validate_bundle_identity';
    ASSERT NOT EXISTS (SELECT 1 FROM ${central('acceptance_records')} WHERE server_id=@server AND source_epoch=@epoch
      AND observation_generation=@generation AND bundle_id!=@id) AS 'gxrdb_validate_generation_identity';
    IF NOT EXISTS (SELECT 1 FROM ${central('acceptance_records')} WHERE bundle_id=@id AND status='accepted') THEN
  `;
  for (const comp of m.components) {
    sql += `CREATE TEMP TABLE stage_${comp.name} AS SELECT DISTINCT * FROM ${intake(comp.name)} WHERE bundle_id=@id;
      ASSERT (SELECT COUNT(*) FROM stage_${comp.name})=${comp.rows} AS 'gxrdb_validate_component_rows';
    `;
  }
  const names = m.components.map(x => x.name);
  if (m.selection.entity === 'jobs') {
    sql += `ASSERT NOT EXISTS (SELECT 1 FROM stage_jobs WHERE NOT ${selectionSQL(m.selection)}) AS 'gxrdb_validate_selection';\n`;
    for (const child of names.filter(x => x !== 'jobs' && contract.components[x].fields.some(f => f.name === 'job_id'))) {
      sql += `ASSERT NOT EXISTS (SELECT 1 FROM stage_${child} c LEFT JOIN stage_jobs j USING(job_id) WHERE j.job_id IS NULL) AS 'gxrdb_validate_job_membership';\n`;
    }
    const sameInstance = (a, b, version) => `${a}.dataset_instance_type=${b}.dataset_instance_type AND ${a}.dataset_instance_id=${b}.dataset_instance_id AND ${a}.requested_version IS NOT DISTINCT FROM ${b}.${version}`;
    if (names.includes('dataset_features')) {
      sql += `ASSERT NOT EXISTS (SELECT 1 FROM stage_dataset_features f WHERE NOT EXISTS (SELECT 1 FROM stage_job_datasets l WHERE ${sameInstance('f', 'l', 'dataset_version')})) AS 'gxrdb_validate_dataset_membership';\n`;
    }
    if (names.includes('dataset_numeric_features')) {
      sql += `ASSERT NOT EXISTS (SELECT 1 FROM stage_dataset_numeric_features n WHERE NOT EXISTS (SELECT 1 FROM stage_dataset_features f WHERE ${sameInstance('n', 'f', 'requested_version')})) AS 'gxrdb_validate_dataset_membership';\n`;
    }
  }
  if (m.selection.entity === 'users') {
    sql += `ASSERT NOT EXISTS (SELECT 1 FROM stage_users WHERE NOT ${selectionSQL(m.selection, 'user_id')}) AS 'gxrdb_validate_selection';\n`;
  }
  const pendingJobs = names.includes('jobs')
    ? `TO_JSON_STRING(ARRAY(SELECT AS STRUCT CAST(j.job_id AS STRING) AS id, FORMAT_DATE('%Y-%m',DATE(j.create_time)) AS month
          FROM stage_jobs j WHERE NOT ${settledSQL('j','TIMESTAMP(@observed)')} ORDER BY j.job_id))`
    : `'[]'`;
  for (const comp of m.components) {
    const columns = definitions.tables[`central.retained_${comp.name}`].schema.fields.map(f => f.name).join(',');
    sql += `INSERT INTO ${central(`retained_${comp.name}`)} (${columns}) SELECT ${columns} FROM stage_${comp.name};\n`;
  }
  sql += `INSERT INTO ${central('retained_manifests')}
    (bundle_id,server_id,source_epoch,observation_generation,manifest_json,submitted_at,transport_json,selection_low,selection_high,selection_ids)
    VALUES (@id,@server,@epoch,@generation,@manifest,TIMESTAMP(@observed),@transport,@selection_low,@selection_high,@selection_ids);
    INSERT INTO ${central('acceptance_records')} (bundle_id,server_id,source_epoch,observation_generation,manifest_sha256,status,reason_code,recorded_at)
      VALUES (@id,@server,@epoch,@generation,@hash,'accepted',NULL,CURRENT_TIMESTAMP());
    INSERT INTO ${central('org_receipts')} (bundle_id,server_id,source_epoch,observation_generation,manifest_sha256,status,reason_code,recorded_at,manifest_json,pending_jobs_json)
      VALUES (@id,@server,@epoch,@generation,@hash,'accepted',NULL,CURRENT_TIMESTAMP(),@manifest,${pendingJobs});
    END IF;
    COMMIT TRANSACTION;`;
  return sql;
}
export async function acceptBundle(raw, transport, c, budget, jobClient, options = {}) {
  const bundle = validateBundle(raw, transport, c, options.envelope);
  const m = bundle.manifest;
  const params = { id: m.bundleId, server: m.serverId, epoch: m.sourceEpoch, generation: m.observationGeneration,
    hash: bundle.hash, manifest: raw, transport, observed: m.observedAt };
  const types = Object.fromEntries(Object.keys(params).map(k => [k, k === 'generation' ? 'INT64' : 'STRING']));
  // A matching retained acceptance survives BigQuery's load-job history expiry.
  const prior = await budget.query(`SELECT manifest_sha256,status,server_id,source_epoch,CAST(observation_generation AS STRING) AS generation FROM ${tableName(c,c.centralDataset,'acceptance_records')} WHERE bundle_id=@id`, {id:m.bundleId}, {id:'STRING'});
  if (prior.length) {
    check(prior.length === 1 && prior[0].manifest_sha256 === bundle.hash && prior[0].server_id === m.serverId && prior[0].source_epoch === m.sourceEpoch && prior[0].generation === m.observationGeneration && prior[0].status === 'accepted', 'bundle_identity');
    return { manifest: m, replay: true };
  }
  await verifyLoadJobs(bundle, c, jobClient);
  const selection = selectionParameters(m);
  Object.assign(selection.params, {selection_low: m.selection.lowExclusive ?? null,
    selection_high: m.selection.highInclusive ?? null, selection_ids: m.selection.ids ?? []});
  Object.assign(selection.types, {selection_low:'INT64', selection_high:'INT64', selection_ids:['INT64']});
  try { await budget.query(acceptanceSQL(bundle,c), {...params,...selection.params}, {...types,...selection.types}); }
  catch (error) {
    const marker = /gxrdb_validate_([a-z_]+)/.exec(error.message ?? '');
    if (marker) throw new BundleError(marker[1]);
    throw error;
  }
  return { manifest: m, replay: false };
}
export async function quarantine(raw, transport, c, budget, reason) {
  const hash = sha256(raw);
  let m;try { m=JSON.parse(raw); } catch { m={}; }
  const safeEnvelope = typeof m.bundleId === 'string' && /^[0-9a-f-]{36}$/.test(m.bundleId) &&
    m.serverId === c.serverId && m.sourceEpoch === c.sourceEpoch && typeof m.observationGeneration === 'string' && /^[1-9][0-9]{0,18}$/.test(m.observationGeneration) && BigInt(m.observationGeneration)<=9223372036854775807n;
  const central = id => tableName(c,c.centralDataset,id);
  let sql = `BEGIN TRANSACTION; DELETE FROM ${central('acceptance_records')} WHERE FALSE;
    DELETE FROM ${central('quarantine')} WHERE FALSE;
    IF NOT EXISTS (SELECT 1 FROM ${central('quarantine')} WHERE submission_sha256=@hash) THEN
      INSERT INTO ${central('quarantine')} VALUES (@hash,@id,@reason,@manifest,CURRENT_TIMESTAMP());
    END IF;`;
  if (safeEnvelope) sql += `
    IF NOT EXISTS (SELECT 1 FROM ${central('acceptance_records')} WHERE bundle_id=@id) THEN
      INSERT INTO ${central('acceptance_records')} VALUES (@id,@server,@epoch,@generation,@hash,'rejected',@reason,CURRENT_TIMESTAMP());
      INSERT INTO ${central('org_receipts')} (bundle_id,server_id,source_epoch,observation_generation,manifest_sha256,status,reason_code,recorded_at) VALUES (@id,@server,@epoch,@generation,@hash,'rejected',@reason,CURRENT_TIMESTAMP());
    END IF;`;
  sql += ' COMMIT TRANSACTION;';
  const params = {hash,id: typeof m.bundleId === 'string' ? m.bundleId : null,reason,manifest:raw};
  const types = {hash:'STRING',id:'STRING',reason:'STRING',manifest:'STRING'};
  if (safeEnvelope) Object.assign(params,{server:c.serverId,epoch:c.sourceEpoch,generation:m.observationGeneration}),Object.assign(types,{server:'STRING',epoch:'STRING',generation:'INT64'});
  await budget.query(sql,params,types);
}
export async function intakeBundles(c,budget) {
  return budget.query(`SELECT * EXCEPT(row_number) FROM (
    SELECT m.*, ROW_NUMBER() OVER(PARTITION BY bundle_id,TO_HEX(SHA256(manifest_json)) ORDER BY submitted_at DESC) AS row_number
    FROM ${tableName(c,c.intakeDataset,'manifests')} m
    WHERE NOT EXISTS (SELECT 1 FROM ${tableName(c,c.centralDataset,'acceptance_records')} a WHERE a.bundle_id=m.bundle_id AND a.manifest_sha256=LOWER(TO_HEX(SHA256(m.manifest_json))))
      AND NOT EXISTS (SELECT 1 FROM ${tableName(c,c.centralDataset,'quarantine')} q WHERE q.submission_sha256=LOWER(TO_HEX(SHA256(m.manifest_json))))
    ) WHERE row_number=1 ORDER BY submitted_at LIMIT ${c.maximumBundlesPerRun}`);
}
