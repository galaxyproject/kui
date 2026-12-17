import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { readJson, validateConfig, QueryBudget } from './lib.mjs';
import { definitions } from './schema.mjs';
import { processBundles, sameSchema } from './process.mjs';
import { publicationViews } from './publication.mjs';
import { datasetAccess } from './provision.mjs';

const c = await readJson('gxrdb/dev.json');
const skipMetadata = async () => {};
function fakeBQ(count, billed = '0') {
  const calls = [];
  return { calls, createQueryJob: async options => {
    calls.push(options);
    return [{ getQueryResults: async () => [[{ count: { value: count } }]],
      getMetadata: async () => [{ statistics: { query: { totalBytesBilled: billed } } }] }];
  } };
}
test('pilot config refuses unrelated datasets, colliding identities and unsafe identifiers', () => {
  assert.doesNotThrow(() => validateConfig(c));
  for (const patch of [
    { intakeDataset: 'kui' }, { centralDataset: c.intakeDataset }, { projectId: 'project` WHERE TRUE' },
    { centralServiceAccountId: c.orgServiceAccountId }, { maximumBytesBilled: '0' },
    { maximumBytesBilled: '1000000000001' }, { rebuildReserveBytes: c.maximumBytesBilled }, { rebuildReserveBytes: undefined }, { serverId: 'another-server' },
    { githubRepositoryId: "123' || true" },
    { publicationDataset: c.centralDataset }, { publicationDataset: 'kui' }, { publish: 'yes' },
    { publicationReaderServiceAccountId: c.centralServiceAccountId },
  ]) assert.throws(() => validateConfig({ ...c, ...patch }));
});
test('the publication reader sees only views of summaries, authorized on the central dataset', () => {
  const views = publicationViews(c);
  assert.deepEqual(Object.keys(views).sort(), ['monthly_compute', 'monthly_engagement', 'monthly_outcomes', 'monthly_storage', 'monthly_tools', 'monthly_user_tools', 'published_job_months']);
  for (const query of Object.values(views)) assert.doesNotMatch(query, /fact_|retained_|intake|receipts/);
  assert.match(views.published_job_months, /^\s*SELECT server_id, source_epoch, creation_month AS month\s+FROM/);
  const reader = `${c.publicationReaderServiceAccountId}@${c.projectId}.iam.gserviceaccount.com`;
  assert.deepEqual(datasetAccess(c, 'me@example.org', 'publication'), [
    { role: 'OWNER', userByEmail: 'me@example.org' }, { role: 'READER', userByEmail: reader }]);
  const central = datasetAccess(c, 'me@example.org', 'central', ['monthly_compute']);
  assert.ok(central.every((entry) => entry.userByEmail !== reader));
  assert.deepEqual(central.at(-1), { view: { projectId: c.projectId, datasetId: c.publicationDataset, tableId: 'monthly_compute' } });
});
test('generated Node and Python warehouse schemas agree on field order and exact types', async () => {
  const contract = await readJson('schemas/gxrdb/export-v1.json');
  const warehouse = definitions(contract);
  assert.deepEqual(JSON.parse(execFileSync('python3',['-c',"import sys,json; sys.path.insert(0,'collector'); import gxrdb; print(json.dumps(gxrdb.table_schemas()))"])), Object.fromEntries(Object.keys(warehouse.tables).filter(k=>k.startsWith('intake.')).map(k=>[k.slice(7),warehouse.tables[k].schema.fields])));
  const fields = warehouse.tables['intake.numeric_metrics'].schema.fields;
  assert.equal(fields.find(f => f.name === 'metric_value_raw').type, 'STRING');
  assert.equal(fields.find(f => f.name === 'job_id').type, 'INTEGER');
  assert.equal(sameSchema(fields, [...fields].reverse()), false);
});
test('byte budget declines across jobs, caps each job and refuses further work at exhaustion', async () => {
  const bq = fakeBQ('0', '10'); const budget = new QueryBudget(bq, { ...c, maximumBytesBilled: '20' });
  await budget.query('SELECT 1'); await budget.query('SELECT 1');
  assert.deepEqual(bq.calls.map(x => x.maximumBytesBilled), ['20', '10']);
  await assert.rejects(budget.query('SELECT 1'), /budget_exhausted/);
  assert.equal(bq.calls.length, 2);
});
test('empty Slice A run performs no bundle acceptance and records its run', async () => {
  const calls=[];
  const bq={createQueryJob:async options=>{
    calls.push(options);
    return [{getQueryResults:async()=>[[]],getMetadata:async()=>[{statistics:{query:{totalBytesBilled:'0'}}}]}];
  }};
  const result=await processBundles(bq,c,{checkTables:skipMetadata});
  assert.equal(result.accepted,0);
  assert.equal(result.rejected,0);
  assert.equal(calls.length,4);
  assert.match(calls[3].query,/INSERT INTO .*processing_runs/);
  assert.equal(calls[3].params.status,'processed');
});
test('bundles beyond the rebuild reserve stay in intake for a later run', async () => {
  const calls=[];
  const bq={createQueryJob:async options=>{
    calls.push(options);
    const rows=calls.length===1?[{bundle_id:'a'},{bundle_id:'b'}]:[];
    return [{getQueryResults:async results=>{assert.equal(results.timeoutMs,undefined); return [rows];},getMetadata:async()=>[{statistics:{query:{totalBytesBilled:calls.length===1?'10':'0'}}}]}];
  }};
  const result=await processBundles(bq,{...c,maximumBytesBilled:'20',rebuildReserveBytes:'15'},{checkTables:skipMetadata});
  assert.equal(result.accepted,0);
  assert.equal(result.deferred,2);
  assert.equal(calls.length,4);
  assert.match(calls[2].query,/BEGIN TRANSACTION/);
  assert.equal(calls[2].jobTimeoutMs,20*60*1000);
  assert.equal(calls[0].jobTimeoutMs,120000);
  assert.equal(calls[3].params.count,'0');
});
test('metadata failure stops before any query or write', async () => {
  const bq=fakeBQ('0');
  await assert.rejects(processBundles(bq,c,{checkTables:async()=>{throw new Error('schema_mismatch');}}),/schema_mismatch/);
  assert.equal(bq.calls.length,0);
});
test('failed queries deduct billed bytes and unknown completion exhausts the budget', async () => {
  for (const state of ['DONE','RUNNING']) {
    const original=new Error('failed_query');
    const bq={createQueryJob:async()=>[{getQueryResults:async()=>{throw original;},getMetadata:async()=>[{status:{state},statistics:{query:{totalBytesBilled:'7'}}}]}]};
    const budget=new QueryBudget(bq,{...c,maximumBytesBilled:'20'});
    await assert.rejects(budget.query('SELECT 1'),e=>e===original);
    assert.equal(budget.billed,7n);
    assert.equal(budget.remaining,state==='DONE'?13n:0n);
  }
});
