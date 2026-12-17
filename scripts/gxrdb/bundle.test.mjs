import test from 'node:test';
import assert from 'node:assert/strict';
import { config, serviceAccount } from './lib.mjs';
import { sha256, contract, definitions, validateBundle, verifyLoadJobs, exactInt, wireFields } from './bundle.mjs';
import { acceptanceSQL } from './receiver.mjs';
import { rebuildSQL } from './facts.mjs';
const c=await config();
function example(selection={entity:'jobs',mode:'id_list',ids:['9007199254740993','9223372036854775807']},names=['jobs','numeric_metrics']) {
  const cap={contractVersion:'1.0.0',galaxyRelease:'26.2',postgresqlVersion:'17.2',exporterBuild:'unit-build',timestampInterpretation:'UTC',numericMetricAllowList:contract.numericMetricAllowList.map(p=>[p.plugin,p.metricName]),textMetrics:[],components:Object.fromEntries(names.map(n=>[n,{schemaVersion:contract.components[n].schemaVersion??1,status:'supported',columns:[...contract.envelope,...contract.components[n].fields].map(f=>f.name)}]))};
  const capabilitiesJson=JSON.stringify(cap);
  const m={contractVersion:'1.0.0',bundleId:'123e4567-e89b-42d3-a456-426614174000',serverId:c.serverId,sourceEpoch:c.sourceEpoch,observationGeneration:'9007199254740993',observedAt:'2026-11-05T00:00:00.000000Z',
    selection,source:{galaxyRelease:'26.2',postgresqlVersion:'17.2',exporterBuild:'unit-build',gxadminVersion:'24',snapshotId:'1:2:',timestampInterpretation:'UTC',capabilitiesSha256:sha256(capabilitiesJson)},requestedComponents:names,
    components:names.map(name=>({name,schemaVersion:contract.components[name].schemaVersion??1,status:'complete',rows:0,parts:[{partIndex:0,file:`${name}-00000.jsonl.gz`,rows:0,compressedBytes:100,sha256:'ab'.repeat(32)}]}))};
  const t={capabilitiesJson,parts:m.components.map(x=>({component:x.name,partIndex:0,jobId:`gxrdb_${m.bundleId.replaceAll('-','')}_${x.name}_0_a0_h${'ab'.repeat(32)}`,attempt:0,sha256:'ab'.repeat(32)}))};
  return{m,t};
}
function validate({m,t}){return validateBundle(JSON.stringify(m),JSON.stringify(t),c);}
function metadata(b) {
  return b.manifest.components.map(comp=>({user_email:serviceAccount(c,c.orgServiceAccountId),jobReference:{projectId:c.projectId,location:c.location,jobId:b.transport.parts.find(p=>p.component===comp.name).jobId},status:{state:'DONE'},statistics:{load:{inputFiles:'1',outputRows:'0',badRecords:'0'}},configuration:{load:{destinationTable:{projectId:c.projectId,datasetId:c.intakeDataset,tableId:comp.name},sourceFormat:'NEWLINE_DELIMITED_JSON',schema:definitions.tables[`intake.${comp.name}`].schema}}}));
}
const jobs = values=>({job:id=>({getMetadata:async()=>[values.find(j=>j.jobReference.jobId===id)]})});
test('valid empty snapshots and exact INT64 bounds are supported',()=>{
  const b=validate(example());assert.equal(b.manifest.observationGeneration,'9007199254740993');
  assert.equal(exactInt('9223372036854775807'),9223372036854775807n);
  assert.throws(()=>exactInt('9223372036854775808'));
});
test('manifest/transport validation rejects malformed and incomplete identity sets',()=>{
  const changes=[
    e=>e.m.components.pop(),e=>e.m.components.push(structuredClone(e.m.components[0])),e=>e.m.components[0].rows=1,
    e=>e.m.components[0].parts[0].file='../jobs.jsonl.gz',e=>e.m.observationGeneration='9223372036854775808',
    e=>e.m.selection.ids=['9223372036854775808'],e=>e.m.serverId='another-site',e=>e.m.sourceEpoch='another-epoch',
    e=>e.m.source.galaxyRelease='26.0',
    e=>e.t.parts.pop(),e=>e.t.parts[0].jobId='unrelated_job',e=>e.t.capabilitiesJson+=' ',
    e=>e.m.selection={entity:'jobs',mode:'id_range',lowExclusive:'0',highInclusive:'50001'},
  ];
  for(const change of changes){const e=example();change(e);assert.throws(()=>validate(e));}
});
test('successful job metadata must prove the exact destination, owner, schema, checksum and counts',async()=>{
  const b=validate(example());await verifyLoadJobs(b,c,jobs(metadata(b)));
  const changes=[m=>m.status.errorResult={reason:'backendError'},m=>m.user_email='other@example.invalid',
    m=>m.configuration.load.destinationTable.datasetId='kui',m=>m.configuration.load.autodetect=true,
    m=>m.configuration.load.writeDisposition='WRITE_TRUNCATE',m=>m.configuration.load.maxBadRecords=1,m=>m.configuration.load.schema.fields=[...m.configuration.load.schema.fields].reverse(),
    m=>m.statistics.load.outputRows='1',m=>m.statistics.load.inputFiles='2'];
  for(const change of changes){const m=structuredClone(metadata(b));change(m[0]);await assert.rejects(verifyLoadJobs(b,c,jobs(m)));}
});
test('transient load metadata failures stay retriable, not source-data rejection',async()=>{
  const b=validate(example());const error=Object.assign(new Error('temporary'),{code:503});
  await assert.rejects(verifyLoadJobs(b,c,{job:()=>({getMetadata:async()=>{throw error;}})}),e=>e===error);
});
test('acceptance transaction has explicit typed column targets and a publication boundary',()=>{
  const sql=acceptanceSQL(validate(example()),c);
  assert.match(sql,/INSERT INTO .*retained_jobs` \(bundle_id,server_id/);
  assert.match(sql,/COMMIT TRANSACTION/);assert.doesNotMatch(sql,/fact_jobs/);
});

const range=(entity,low,high)=>({entity,mode:'id_range',lowExclusive:low,highInclusive:high});
test('user and activity selections carry only their own components and widths',()=>{
  validate(example(range('users','0','50000'),['users']));
  validate(example(range('job_activity','0','1000000'),['user_activity']));
  validate(example(range('jobs','0','50000'),['jobs','numeric_metrics','job_states','failure_evidence']));
  for (const [selection,names] of [
    [range('users','0','50001'),['users']],[range('job_activity','0','1000001'),['user_activity']],
    [{entity:'users',mode:'id_list',ids:['1']},['users']],[range('users','0','10'),['users','jobs']],
    [range('job_activity','0','10'),['jobs']],[range('jobs','0','10'),['numeric_metrics']],[range('jobs','0','10'),['jobs','users']],
    [range('jobs','0','10'),['jobs']],[range('jobs','0','10'),['jobs','job_states','failure_evidence']],
  ]) assert.throws(()=>validate(example(selection,names)),JSON.stringify([selection,names]));
});
test('acceptance checks membership per selection and records pending jobs only for jobs',()=>{
  const jobsSQL=acceptanceSQL(validate(example(range('jobs','0','10'),['jobs','numeric_metrics','job_states','failure_evidence'])),c);
  for (const child of ['numeric_metrics','job_states','failure_evidence']) assert.match(jobsSQL,new RegExp(`stage_${child} c LEFT JOIN stage_jobs`));
  const usersSQL=acceptanceSQL(validate(example(range('users','0','10'),['users'])),c);
  assert.match(usersSQL,/FROM stage_users WHERE NOT \(user_id > @low AND user_id <= @high\)/);
  const activitySQL=acceptanceSQL(validate(example(range('job_activity','0','10'),['user_activity'])),c);
  for (const sql of [usersSQL,activitySQL]) { assert.doesNotMatch(sql,/stage_jobs/); assert.match(sql,/@manifest,'\[\]'\)/); }
});
test('fact rebuild replaces child snapshots only from bundles that requested them',()=>{
  const sql=rebuildSQL(c);
  for (const name of ['job_states','failure_evidence']) {
    assert.match(sql,new RegExp(`'${name}' IN UNNEST\\(JSON_VALUE_ARRAY\\(o\\.manifest_json,'\\$\\.requestedComponents'\\)\\)`));
    assert.match(sql,new RegExp(`DELETE FROM \`[^\`]+\\.fact_${name}\` WHERE server_id=@server AND source_epoch=@epoch AND job_id BETWEEN job_low AND job_high AND job_id IN \\(SELECT job_id FROM ${name}_jobs\\)`));
  }
  assert.match(sql,/PARTITION BY user_id ORDER BY observation_generation DESC/);
  assert.match(sql,/ASSERT NOT EXISTS\(SELECT 1 FROM activity_ranges a JOIN activity_ranges b/);
});

test('fact rebuild reads retained job rows only from bundles that can hold the changed jobs',()=>{
  const statements=rebuildSQL(c,{cutoff:'2026-12-01T00:00:00Z'}).split(';');
  for (const name of ['jobs','numeric_metrics','job_states','failure_evidence','job_datasets','dataset_numeric_features']) {
    const reads=statements.filter(x=>new RegExp(`FROM \`[^\`]+\\.retained_${name}\``).test(x));
    assert.ok(reads.length>0,name);
    for (const read of reads) assert.match(read,/bundle_id IN UNNEST\((todo|job|content|family|link)_bundles\)/,name);
  }
  const sql=statements.join(';');
  assert.match(sql,/UNION ALL SELECT p\.bundle_id FROM manifest_points p JOIN todo_points USING\(id\)/);
  // Only the changed jobs are replaced; the months they touch are re-aggregated.
  assert.match(sql,/DELETE FROM `[^`]+\.fact_jobs` WHERE [^;]*created_month IN UNNEST\(affected_months\)\s+AND job_id BETWEEN job_low AND job_high AND job_id IN \(SELECT job_id FROM changed_ids\)/);
  assert.match(sql,/SELECT created_month,pending_jobs AS pending FROM `[^`]+\.monthly_compute`/);
});

test('fact rebuild replaces all affected months in one pass',()=>{
  const sql=rebuildSQL(c);
  assert.doesNotMatch(sql,/FOR slice/);
  for (const table of ['fact_jobs','monthly_compute'])
    assert.match(sql,new RegExp(`DELETE FROM \`[^\`]+\\.${table}\` WHERE server_id=@server AND source_epoch=@epoch AND created_month IN UNNEST\\(affected_months\\)`));
  assert.match(sql,/GROUP BY created_month;/);
  // Copied and imported jobs did not run here, so they must not rank tools.
  assert.match(sql,/INSERT INTO `[^`]+\.monthly_tools`[^;]*is_present AND compute_eligibility='eligible'[^;]*GROUP BY created_month,tool_id_raw;/);
  // User-defined tool names are chosen by users, so they never rank, in any month.
  assert.match(sql,/DELETE FROM `[^`]+\.monthly_tools` WHERE server_id=@server AND source_epoch=@epoch AND created_month>='1970-01-01';/);
  assert.match(sql,/INSERT INTO `[^`]+\.monthly_tools`[^;]*COALESCE\(dynamic_tool_format!='GalaxyUserTool',TRUE\)[^;]*GROUP BY/);
  assert.match(sql,/FROM UNNEST\(affected_months\) month/);
});

test('user-defined tool summary is rebuilt over every month, counting only jobs that ran here',()=>{
  const sql=rebuildSQL(c);
  // First-time users depend on earlier months, so no month filter applies.
  assert.match(sql,/DELETE FROM `[^`]+\.monthly_user_tools` WHERE server_id=@server AND source_epoch=@epoch;/);
  const insert=sql.match(/INSERT INTO `[^`]+\.monthly_user_tools`[^;]*;/)[0];
  assert.match(insert,/is_present AND compute_eligibility='eligible'/);
  assert.match(insert,/COALESCE\(dynamic_tool_format='GalaxyUserTool',FALSE\) AS udt/);
  assert.match(insert,/COUNTIF\(j\.dynamic_tool_status='observed'\)/);
  // Every save is a new dynamic tool, so tools are counted by owner and ID.
  assert.match(insert,/COUNT\(DISTINCT IF\(j\.udt,TO_JSON_STRING\(STRUCT\(j\.user_id,j\.tool_id_raw\)\),NULL\)\)/);
  assert.doesNotMatch(insert,/dynamic_tool_id/);
  assert.match(insert,/COUNTIF\(days>=2\) AS reused_tools/);
  assert.doesNotMatch(insert,/affected_months/);
});

test('dataset components need their parents and match the bundle links',()=>{
  const all=['jobs','numeric_metrics','job_datasets','dataset_features','dataset_numeric_features'];
  const sql=acceptanceSQL(validate(example(range('jobs','0','10'),all)),c);
  assert.match(sql,/stage_job_datasets c LEFT JOIN stage_jobs/);
  assert.doesNotMatch(sql,/stage_dataset_features c LEFT JOIN stage_jobs/);
  assert.match(sql,/FROM stage_dataset_features f WHERE NOT EXISTS \(SELECT 1 FROM stage_job_datasets l WHERE f\.dataset_instance_type=l\.dataset_instance_type AND f\.dataset_instance_id=l\.dataset_instance_id AND f\.requested_version IS NOT DISTINCT FROM l\.dataset_version\)/);
  for (const names of [['jobs','numeric_metrics','dataset_features'],['jobs','numeric_metrics','job_datasets','dataset_numeric_features']])
    assert.throws(()=>validate(example(range('jobs','0','10'),names)));
  const rebuild=rebuildSQL(c);
  assert.match(rebuild,/DELETE FROM `[^`]+\.fact_job_io` WHERE server_id=@server AND source_epoch=@epoch AND job_id BETWEEN job_low AND job_high AND job_id IN \(SELECT job_id FROM job_datasets_jobs\)/);
  assert.match(rebuild,/f\.requested_version IS NOT DISTINCT FROM l\.dataset_version/);
  assert.match(rebuild,/COUNTIF\(resolution_status='missing_reference'\) AS missing/);
});

test('job sizes come from the links bundle and numeric counts only from bundles that requested them',()=>{
  const sql=rebuildSQL(c);
  assert.match(sql,/sizes_seen AS \(\s+SELECT \* FROM `[^`]+\.retained_dataset_features` WHERE server_id=@server AND source_epoch=@epoch AND bundle_id IN UNNEST\(link_bundles\)/);
  assert.match(sql,/LEFT JOIN sizes_seen f ON f\.bundle_id=l\.bundle_id/);
  assert.doesNotMatch(sql,/LEFT JOIN `[^`]+\.fact_dataset_features`/);
  assert.match(sql,/CREATE TEMP TABLE dataset_numeric_features_keys AS [\s\S]*?'dataset_numeric_features' IN UNNEST\(JSON_VALUE_ARRAY\(x\.manifest_json/);
  assert.match(sql,/CREATE TEMP TABLE dataset_numeric_features_latest AS [\s\S]*?'dataset_numeric_features' IN UNNEST\(JSON_VALUE_ARRAY\(o\.manifest_json/);
  assert.match(sql,/DELETE FROM `[^`]+\.fact_dataset_numeric_features` f WHERE [^;]*dataset_numeric_features_keys/);
});

test('storage bundles carry exactly one observation and rebuild the monthly level',()=>{
  const storage=()=>{const e=example({entity:'storage',mode:'observation'},['storage']);e.m.components[0].rows=1;e.m.components[0].parts[0].rows=1;return e;};
  const sql=acceptanceSQL(validate(storage()),c);
  const monthly=storage();monthly.m.collection={queue:'storage',cycle:'2026-12',cutoff:'2026-12-01T00:00:00Z',target:'10',floor:'2026-01-01T00:00:00Z',discoveryBase:'10',backfillStart:'0',backfillEnd:'10',activityStart:'0',activityEnd:'10',activityFloor:'2016-01-01T00:00:00Z'};
  validate(monthly);
  assert.match(sql,/ASSERT \(SELECT COUNT\(\*\) FROM stage_storage\)=1/);
  assert.doesNotMatch(sql,/@low|@ids/);
  for (const change of [e=>{e.m.components[0].rows=0;e.m.components[0].parts[0].rows=0;},e=>{e.m.components[0].rows=2;e.m.components[0].parts[0].rows=2;},
    e=>e.m.selection={entity:'storage',mode:'id_range',lowExclusive:'0',highInclusive:'1'},e=>e.m.selection={entity:'jobs',mode:'observation'}])
  {const e=storage();change(e);assert.throws(()=>validate(e));}
  assert.throws(()=>validate(example({entity:'storage',mode:'observation'},['storage','jobs'])));
  const rebuild=rebuildSQL(c);
  assert.match(rebuild,/JSON_VALUE\(x\.manifest_json,'\$\.selection\.entity'\)='storage'\) THEN\s+DELETE FROM `[^`]+\.monthly_storage` WHERE server_id=@server AND source_epoch=@epoch;/);
  assert.match(rebuild,/PARTITION BY DATE_TRUNC\(DATE\(observation_time\),MONTH\) ORDER BY observation_time DESC,observation_generation DESC/);
});

test('engagement combines activity and job facts at the activity end and needs both families collected',()=>{
  assert.doesNotMatch(rebuildSQL(c),/monthly_engagement/);
  const sql=rebuildSQL(c,{cutoff:'2026-12-01T00:00:00Z'});
  assert.match(sql,/DELETE FROM `[^`]+\.monthly_engagement` WHERE server_id=@server AND source_epoch=@epoch;/);
  assert.match(sql,/fact_user_activity` WHERE [^)]*imported IS NOT TRUE/);
  assert.match(sql,/fact_jobs`\s+WHERE [^)]*imported IS NOT TRUE\s+AND job_id>IFNULL\(@activity_end,-1\)/);
  assert.match(sql,/IF\(@engagement_collected AND m\.month>=DATE_TRUNC\(DATE\(TIMESTAMP\(@activity_floor\)\),MONTH\)\s+AND m\.month<DATE_TRUNC\(DATE\(TIMESTAMP\(@cutoff\)\),MONTH\),'complete','collecting'\)/);
});

test('trailing engagement counts stay null until collected activity covers their window, and loyalty until accounts are old enough',()=>{
  const sql=rebuildSQL(c,{cutoff:'2026-12-01T00:00:00Z'});
  const covered=(months,column)=>new RegExp(`IF\\(DATE_SUB\\(m\\.month,INTERVAL ${months-1} MONTH\\)>=DATE_TRUNC\\(DATE\\(TIMESTAMP\\(@activity_floor\\)\\),MONTH\\),h\\.${column},NULL\\)`);
  for (const column of ['engaged_12m','active_1_month','active_2_3_months','active_4_6_months','active_7_12_months'])
    assert.match(sql,covered(12,column));
  assert.match(sql,covered(24,'retained_12m'));
  for (const [tenure,window] of [[6,1],[12,3],[24,3],[36,6],[60,6],[120,12]]) {
    assert.match(sql,new RegExp(`IF\\(DATE_SUB\\(m\\.month,INTERVAL ${window-1} MONTH\\)>=[^,]+,MONTH\\) AND f\\.registered<DATE_SUB\\(m\\.month,INTERVAL ${tenure-1} MONTH\\),h\\.loyal_${tenure}m,NULL\\)`));
    assert.match(sql,new RegExp(`COUNTIF\\(idle_months<${window} AND DATE\\(u\\.create_time\\)<DATE_SUB\\(r\\.month,INTERVAL ${tenure-1} MONTH\\)\\) AS loyal_${tenure}m`));
  }
});

test('job outcomes need state history and evidence collected, and new users need every account',()=>{
  assert.doesNotMatch(rebuildSQL(c),/monthly_outcomes/);
  const sql=rebuildSQL(c,{cutoff:'2026-12-01T00:00:00Z'});
  assert.match(sql,/IF EXISTS\(SELECT 1 FROM todo x WHERE JSON_VALUE\(x\.manifest_json,'\$\.selection\.entity'\)='jobs' OR JSON_VALUE\(x\.manifest_json,'\$\.selection\.entity'\)='users'\) THEN\s+DELETE FROM `[^`]+\.monthly_outcomes`/);
  assert.match(sql,/compute_eligibility='eligible' AND state_raw NOT IN \('deleted','deleting'\)/);
  assert.match(sql,/COUNTIF\(failed AND tool_error\),COUNTIF\(failed AND ran AND NOT tool_error\),\s+COUNTIF\(failed AND NOT ran\),IF\(@users_complete,COUNTIF\(new_user\),NULL\)/);
  assert.match(sql,/IF\(@outcomes_collected AND created_month<DATE_TRUNC/);
});

test('jobs bundles packaged before the dynamic tool columns still validate and load',async()=>{
  const legacy=example();
  const columns=[...contract.envelope,...wireFields('jobs',1)].map(f=>f.name);
  assert.ok(!columns.includes('dynamic_tool_id')&&columns.includes('imported'));
  const cap=JSON.parse(legacy.t.capabilitiesJson);cap.components.jobs={schemaVersion:1,status:'supported',columns};
  legacy.t.capabilitiesJson=JSON.stringify(cap);legacy.m.source.capabilitiesSha256=sha256(legacy.t.capabilitiesJson);
  legacy.m.components[0].schemaVersion=1;
  const b=validate(legacy);
  const loads=metadata(b);
  loads[0].configuration.load.schema={fields:definitions.tables['intake.jobs'].schema.fields.filter(f=>columns.includes(f.name))};
  await verifyLoadJobs(b,c,jobs(loads));
  loads[0].configuration.load.schema=definitions.tables['intake.jobs'].schema;
  await assert.rejects(verifyLoadJobs(b,c,jobs(loads)),/load_schema/);
  const unknown=example();unknown.m.components[0].schemaVersion=3;
  assert.throws(()=>validate(unknown));
});
