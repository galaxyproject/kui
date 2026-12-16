import {tableName} from './lib.mjs';

function through(start, ranges) {
  let value=BigInt(start);
  for (const [low,high] of ranges.sort((a,b)=>BigInt(a[0])<BigInt(b[0])?-1:BigInt(a[0])>BigInt(b[0])?1:0)) {
    if (BigInt(low)>value) break;
    if (BigInt(high)>value) value=BigInt(high);
  }
  return value.toString();
}
// The bundle that finishes a re-export still carries the old component list;
// the collector records the new one only on its next run. A re-export that
// refreshes only the jobs columns adds nothing to the list.
function collectedComponents(context,reexported) {
  const collected=context.componentsCollected??['jobs','numeric_metrics'];
  if (!context.reexportStart||!context.reexportEnd) return collected;
  if (BigInt(through(context.reexportStart,reexported))<BigInt(context.reexportEnd)) return collected;
  return [...collected,...context.reexportComponents.filter(name=>!collected.includes(name))];
}
export function collectionProgress(manifests) {
  const rows=manifests.filter(m=>m.collection);
  if (!rows.length) return null;
  const context=rows.at(-1).collection;
  const selections=queue=>rows.filter(m=>m.collection.queue===queue).map(m=>[m.selection.lowExclusive,m.selection.highInclusive]);
  const discovery=through(context.discoveryBase,selections('discovery'));
  const backfill=through(context.backfillStart,selections('backfill'));
  // The activity range is fixed once set, so the newest context that has it
  // will do; the users target belongs to the current cycle only.
  const newest=key=>rows.map(m=>m.collection[key]).filter(Boolean).at(-1);
  const family=(start,target,queue)=>start&&target?{through:through(start,selections(queue)),target,complete:BigInt(through(start,selections(queue)))>=BigInt(target)}:null;
  const activity=family(newest('activityStart'),newest('activityEnd'),'activity');
  return {floor:context.floor,cycle:context.cycle,cutoff:context.cutoff,
    discovery:{through:discovery,target:context.target},backfill:{through:backfill,target:context.backfillEnd},
    users:family(context.usersTarget&&'0',context.usersTarget,'users'),
    activity:activity&&{...activity,floor:newest('activityFloor')??null},
    // Only re-export bundles that carried every component of the current
    // re-export count toward it; an earlier, narrower one covers the range too.
    components:collectedComponents(context,rows.filter(m=>m.collection.queue==='reexport'
      &&(context.reexportComponents??[]).every(name=>(m.requestedComponents??[]).includes(name)))
      .map(m=>[m.selection.lowExclusive,m.selection.highInclusive])),
    collected:BigInt(discovery)>=BigInt(context.target)&&BigInt(backfill)>=BigInt(context.backfillEnd)};
}
export async function readProgress(c,budget) {
  const rows=await budget.query(`SELECT manifest_json FROM ${tableName(c,c.centralDataset,'retained_manifests')}
    WHERE server_id=@server AND source_epoch=@epoch AND JSON_VALUE(manifest_json,'$.collection.queue') IS NOT NULL
    ORDER BY observation_generation`,{server:c.serverId,epoch:c.sourceEpoch},{server:'STRING',epoch:'STRING'});
  const progress=collectionProgress(rows.map(r=>JSON.parse(r.manifest_json)));
  return progress;
}

export function progressSQL(c) {
  return `
    DELETE FROM ${tableName(c,c.centralDataset,'coverage')} WHERE server_id=@server AND source_epoch=@epoch AND family='jobs';
    INSERT INTO ${tableName(c,c.centralDataset,'coverage')}
    SELECT server_id,source_epoch,'jobs',created_month,
      CASE WHEN NOT @collected THEN 'collecting' WHEN pending_jobs>0 THEN 'pending' ELSE 'complete' END,
      CURRENT_TIMESTAMP(),TO_JSON_STRING(STRUCT(PARSE_JSON(@progress) AS collection, pending_jobs, revision_id))
    FROM ${tableName(c,c.centralDataset,'monthly_compute')}
    WHERE created_month>=DATE_TRUNC(DATE(TIMESTAMP(@floor)),MONTH) AND server_id=@server AND source_epoch=@epoch;
`;
}
