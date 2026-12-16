import test from 'node:test';
import assert from 'node:assert/strict';
import {collectionProgress} from './progress.mjs';
const context={floor:'2026-01-01T00:00:00Z',cycle:'2026-11',cutoff:'2026-11-01T00:00:00Z',target:'9007199254741000',discoveryBase:'9007199254740994',backfillStart:'9007199254740990',backfillEnd:'9007199254740994'};
const manifest=(queue,low,high)=>({collection:{...context,queue},selection:{lowExclusive:low,highInclusive:high}});
test('accepted ranges preserve gaps, overlap and exact INT64 IDs in collection progress',()=>{
 const rows=[manifest('backfill','9007199254740992','9007199254740994'),manifest('discovery','9007199254740994','9007199254741000')];
 const gap=collectionProgress(rows);assert.equal(gap.backfill.through,context.backfillStart);assert.equal(gap.collected,false);
 rows.push(manifest('backfill','9007199254740990','9007199254740992'));
 const complete=collectionProgress(rows);assert.equal(complete.backfill.through,context.backfillEnd);assert.equal(complete.collected,true);
 rows.push(manifest('backfill','9007199254740990','9007199254740994'));
 assert.deepEqual(collectionProgress(rows),complete);
});
test('users and activity progress follow their own accepted ranges',()=>{
 const family=(queue,low,high,extra)=>({collection:{...context,queue,...extra},selection:{lowExclusive:low,highInclusive:high}});
 assert.equal(collectionProgress([manifest('backfill','1','2')]).users,null);
 const rows=[family('users','0','5',{usersTarget:'8'}),family('activity','10','20',{usersTarget:'8',activityStart:'10',activityEnd:'30'})];
 const partial=collectionProgress(rows);
 assert.deepEqual([partial.users,partial.activity],[{through:'5',target:'8',complete:false},{through:'20',target:'30',complete:false,floor:null}]);
 rows.push(family('users','5','8',{usersTarget:'8'}),family('activity','20','30',{usersTarget:'8',activityStart:'10',activityEnd:'30',activityFloor:'2016-01-01T00:00:00Z'}));
 const complete=collectionProgress(rows);
 assert.equal(complete.users.complete&&complete.activity.complete,true);
 assert.equal(complete.activity.floor,'2016-01-01T00:00:00Z');
 assert.deepEqual(complete.components,['jobs','numeric_metrics']);
 rows.push({collection:{...context,queue:'discovery',cycle:'2026-12'},selection:{lowExclusive:'1',highInclusive:'2'}});
 assert.equal(collectionProgress(rows).users,null);
});
test('a finished re-export counts its components as collected',()=>{
 const reexport={reexportStart:'10',reexportEnd:'20',reexportComponents:['jobs','numeric_metrics','job_states']};
 const requestedComponents=reexport.reexportComponents;
 const rows=[{collection:{...context,...reexport,queue:'reexport'},requestedComponents,selection:{lowExclusive:'10',highInclusive:'15'}}];
 assert.deepEqual(collectionProgress(rows).components,['jobs','numeric_metrics']);
 rows.push({collection:{...context,...reexport,queue:'reexport'},requestedComponents,selection:{lowExclusive:'15',highInclusive:'20'}});
 assert.deepEqual(collectionProgress(rows).components,reexport.reexportComponents);
});
test('a jobs-column refresh keeps the collected components and does not finish a later re-export',()=>{
 const collected=['jobs','numeric_metrics','job_states'];
 const refresh={componentsCollected:collected,reexportStart:'10',reexportEnd:'20',reexportComponents:['jobs','numeric_metrics'],reexportJobsSchema:2};
 const rows=[{collection:{...context,...refresh,queue:'reexport'},requestedComponents:['jobs','numeric_metrics'],selection:{lowExclusive:'10',highInclusive:'20'}}];
 assert.deepEqual(collectionProgress(rows).components,collected);
 const growth={componentsCollected:collected,reexportStart:'10',reexportEnd:'20',reexportComponents:[...collected,'failure_evidence']};
 rows.push({collection:{...context,...growth,queue:'storage'},requestedComponents:['storage'],selection:{}});
 assert.deepEqual(collectionProgress(rows).components,collected);
});
test('manual corrections do not invent automatic collection coverage',()=>assert.equal(collectionProgress([{selection:{}}]),null));
