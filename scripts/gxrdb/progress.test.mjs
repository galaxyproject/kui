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
test('manual corrections do not invent automatic collection coverage',()=>assert.equal(collectionProgress([{selection:{}}]),null));
