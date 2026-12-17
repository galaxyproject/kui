import { progressSQL } from './progress.mjs';
import { randomUUID } from 'node:crypto';
import { tableName } from './lib.mjs';
import { contract, definitions, settledSQL } from './bundle.mjs';
import { LOYALTY } from './schema.mjs';

const scope = (alias = '') => `${alias ? alias + '.' : ''}server_id=@server AND ${alias ? alias + '.' : ''}source_epoch=@epoch`;
const requested = (alias, name) => `'${name}' IN UNNEST(JSON_VALUE_ARRAY(${alias}.manifest_json,'$.requestedComponents'))`;
const entity = (alias, name) => `JSON_VALUE(${alias}.manifest_json,'$.selection.entity')='${name}'`;
function familySQL(t) {
  const columns = name => definitions.tables[`central.retained_${name}`].schema.fields.map(f => f.name);
  let sql = '';
  for (const name of ['job_states', 'failure_evidence', 'job_datasets']) {
    const fields = columns(name);
    sql += `
    CREATE TEMP TABLE ${name}_jobs AS SELECT DISTINCT j.job_id FROM job_rows j JOIN todo x ON x.bundle_id=j.bundle_id
      WHERE ${requested('x', name)};
    IF EXISTS(SELECT 1 FROM ${name}_jobs) THEN
      CREATE TEMP TABLE ${name}_latest AS SELECT j.job_id,j.bundle_id FROM job_rows j JOIN ${name}_jobs USING(job_id)
        JOIN ${t('retained_manifests')} o ON o.bundle_id=j.bundle_id
        WHERE ${scope('o')} AND ${requested('o', name)}
        QUALIFY ROW_NUMBER() OVER(PARTITION BY j.job_id ORDER BY j.observation_generation DESC)=1;
      SET family_bundles=(SELECT IFNULL(ARRAY_AGG(DISTINCT bundle_id),[]) FROM ${name}_latest);
      DELETE FROM ${t(`fact_${name}`)} WHERE ${scope()} AND job_id BETWEEN job_low AND job_high AND job_id IN (SELECT job_id FROM ${name}_jobs);
      INSERT INTO ${t(`fact_${name}`)} (${fields.join(',')},revision_id)
        SELECT ${fields.map(f => `r.${f}`).join(',')},@revision FROM ${t(`retained_${name}`)} r
        JOIN ${name}_latest l ON r.bundle_id=l.bundle_id AND r.job_id=l.job_id WHERE ${scope('r')} AND r.bundle_id IN UNNEST(family_bundles);${name === 'job_datasets' ? `
      SET link_bundles=family_bundles;` : ''}
    END IF;`;
  }
  const same = (a, b, version = 'requested_version') => `${a}.dataset_instance_type=${b}.dataset_instance_type AND ${a}.dataset_instance_id=${b}.dataset_instance_id AND ${a}.requested_version IS NOT DISTINCT FROM ${b}.${version}`;
  // Every bundle that requested either feature component has a dataset_features
  // row per linked instance; numeric counts are replaced only from bundles that
  // requested them, so a features-only refresh keeps earlier counts.
  // A dataset instance can appear in any bundle whose jobs link it, so its
  // observations are found by key across all retained feature rows; one scan
  // serves both components.
  sql += `
    CREATE TEMP TABLE dataset_keys AS SELECT DISTINCT r.dataset_instance_type,r.dataset_instance_id,r.requested_version
      FROM ${t('retained_dataset_features')} r WHERE ${scope('r')} AND r.bundle_id IN UNNEST(todo_bundles);
    IF EXISTS(SELECT 1 FROM dataset_keys) THEN
      SET (dataset_low,dataset_high)=(SELECT AS STRUCT MIN(dataset_instance_id),MAX(dataset_instance_id) FROM dataset_keys);
      CREATE TEMP TABLE dataset_observations AS SELECT r.dataset_instance_type,r.dataset_instance_id,r.requested_version,r.bundle_id,r.observation_generation
        FROM ${t('retained_dataset_features')} r JOIN dataset_keys k ON ${same('r', 'k')} WHERE ${scope('r')};
    END IF;`;
  for (const name of ['dataset_features', 'dataset_numeric_features']) {
    const fields = columns(name);
    sql += `
    IF EXISTS(SELECT 1 FROM dataset_keys) THEN
      CREATE TEMP TABLE ${name}_keys AS SELECT DISTINCT r.dataset_instance_type,r.dataset_instance_id,r.requested_version
        FROM dataset_observations r JOIN todo x ON x.bundle_id=r.bundle_id WHERE ${requested('x', name)};
      CREATE TEMP TABLE ${name}_latest AS SELECT r.dataset_instance_type,r.dataset_instance_id,r.requested_version,r.bundle_id
        FROM dataset_observations r JOIN ${name}_keys k ON ${same('r', 'k')}
        JOIN ${t('retained_manifests')} o ON o.bundle_id=r.bundle_id WHERE ${scope('o')} AND ${requested('o', name)}
        QUALIFY ROW_NUMBER() OVER(PARTITION BY r.dataset_instance_type,r.dataset_instance_id,r.requested_version ORDER BY r.observation_generation DESC)=1;
      SET family_bundles=(SELECT IFNULL(ARRAY_AGG(DISTINCT bundle_id),[]) FROM ${name}_latest);
      DELETE FROM ${t(`fact_${name}`)} f WHERE ${scope('f')} AND f.dataset_instance_id BETWEEN dataset_low AND dataset_high
        AND EXISTS(SELECT 1 FROM ${name}_keys k WHERE ${same('f', 'k')});
      INSERT INTO ${t(`fact_${name}`)} (${fields.join(',')},revision_id)
        SELECT ${fields.map(f => `r.${f}`).join(',')},@revision FROM ${t(`retained_${name}`)} r
        JOIN ${name}_latest l ON r.bundle_id=l.bundle_id AND ${same('r', 'l')} WHERE ${scope('r')} AND r.bundle_id IN UNNEST(family_bundles);
    END IF;`;
  }
  sql += `
    IF EXISTS(SELECT 1 FROM job_datasets_jobs) THEN
    DELETE FROM ${t('fact_job_io')} WHERE ${scope()} AND job_id BETWEEN job_low AND job_high AND job_id IN (SELECT job_id FROM job_datasets_jobs);
    INSERT INTO ${t('fact_job_io')}
    WITH sizes_seen AS (
      SELECT * FROM ${t('retained_dataset_features')} WHERE ${scope()} AND bundle_id IN UNNEST(link_bundles)
    ), links AS (
      SELECT l.job_id,l.direction,l.dataset_id,l.resolution_status,f.total_size FROM ${t('fact_job_datasets')} l
      LEFT JOIN sizes_seen f ON f.bundle_id=l.bundle_id AND f.dataset_instance_type=l.dataset_instance_type
        AND f.dataset_instance_id=l.dataset_instance_id AND f.requested_version IS NOT DISTINCT FROM l.dataset_version
      WHERE ${scope('l')} AND l.job_id BETWEEN job_low AND job_high AND l.job_id IN (SELECT job_id FROM job_datasets_jobs)
    ), datasets AS (
      SELECT job_id,direction,dataset_id,MAX(total_size) AS total_size FROM links WHERE resolution_status='resolved' GROUP BY job_id,direction,dataset_id
    ), sizes AS (
      SELECT job_id,direction,COUNT(*) AS datasets,COUNTIF(total_size IS NULL) AS unknown_sizes,SUM(total_size) AS known_bytes,MAX(total_size) AS max_bytes
      FROM datasets GROUP BY job_id,direction
    ), link_counts AS (
      SELECT job_id,direction,COUNT(*) AS links,COUNTIF(resolution_status='missing_reference') AS missing FROM links GROUP BY job_id,direction
    ), base AS (SELECT job_id,direction FROM job_datasets_jobs CROSS JOIN UNNEST(['input','output']) AS direction)
    SELECT @server,@epoch,b.job_id,b.direction,COALESCE(r.links,0),COALESCE(r.missing,0),
      IF(COALESCE(r.missing,0)=0,COALESCE(s.datasets,0),NULL),COALESCE(s.datasets,0),COALESCE(s.unknown_sizes,0),
      IF(COALESCE(r.missing,0)=0 AND COALESCE(s.unknown_sizes,0)=0,COALESCE(s.known_bytes,0),NULL),COALESCE(s.known_bytes,0),
      IF(COALESCE(r.missing,0)=0 AND COALESCE(s.unknown_sizes,0)=0,s.max_bytes,NULL),@revision
    FROM base b LEFT JOIN link_counts r USING(job_id,direction) LEFT JOIN sizes s USING(job_id,direction);
    END IF;`;
  return sql;
}
function otherFamiliesSQL(t) {
  const columns = name => definitions.tables[`central.retained_${name}`].schema.fields.map(f => f.name);
  let sql = '';
  const users = columns('users');
  sql += `
    IF EXISTS(SELECT 1 FROM todo x WHERE ${entity('x', 'users')}) THEN
      DELETE FROM ${t('fact_users')} WHERE ${scope()};
      INSERT INTO ${t('fact_users')} (${users.join(',')},revision_id)
        SELECT ${users.join(',')},@revision FROM ${t('retained_users')} WHERE ${scope()}
        QUALIFY ROW_NUMBER() OVER(PARTITION BY user_id ORDER BY observation_generation DESC)=1;
    END IF;
    IF EXISTS(SELECT 1 FROM todo x WHERE ${entity('x', 'job_activity')}) THEN
      CREATE TEMP TABLE activity_ranges AS SELECT o.bundle_id,o.selection_low,o.selection_high FROM ${t('retained_manifests')} o
        WHERE ${scope('o')} AND ${entity('o', 'job_activity')}
        QUALIFY ROW_NUMBER() OVER(PARTITION BY o.selection_low,o.selection_high ORDER BY o.observation_generation DESC)=1;
      ASSERT NOT EXISTS(SELECT 1 FROM activity_ranges a JOIN activity_ranges b ON a.bundle_id<b.bundle_id
        AND a.selection_low<b.selection_high AND b.selection_low<a.selection_high) AS 'activity_ranges_overlap';
      DELETE FROM ${t('fact_user_activity')} WHERE ${scope()};
      INSERT INTO ${t('fact_user_activity')} (server_id,source_epoch,user_id,activity_date,imported,job_count,revision_id)
        SELECT @server,@epoch,r.user_id,r.activity_date,r.imported,SUM(r.job_count),@revision FROM ${t('retained_user_activity')} r
        JOIN activity_ranges USING(bundle_id) WHERE ${scope('r')}
        GROUP BY r.user_id,r.activity_date,r.imported;
    END IF;
    IF EXISTS(SELECT 1 FROM todo x WHERE ${entity('x', 'storage')}) THEN
      DELETE FROM ${t('monthly_storage')} WHERE ${scope()};
      INSERT INTO ${t('monthly_storage')} (server_id,source_epoch,observed_month,observation_time,known_bytes,included_dataset_count,
          unknown_size_count,fallback_size_count,scope_exception_count,definition_version,bundle_id,revision_id)
        SELECT @server,@epoch,DATE_TRUNC(DATE(observation_time),MONTH),observation_time,known_bytes,included_dataset_count,
          unknown_size_count,fallback_size_count,scope_exception_count,definition_version,bundle_id,@revision
        FROM ${t('retained_storage')} WHERE ${scope()}
        QUALIFY ROW_NUMBER() OVER(PARTITION BY DATE_TRUNC(DATE(observation_time),MONTH) ORDER BY observation_time DESC,observation_generation DESC)=1;
    END IF;`;
  return sql;
}
// Activity facts cover jobs up to the activity range's end; job facts cover
// the jobs after it. A month is complete once users, activity and jobs are
// fully collected, from the activity floor's month to the month before the
// source cutoff.
// Trailing-window counts cannot be summed from monthly counts, so each
// account's active months are spread over the 24 months that follow: offsets
// 0-11 are the trailing year, 12-23 the year before. A tenure longer than the
// server's oldest account is null rather than zero.
function engagementSQL(t) {
  const floorMonth = 'DATE_TRUNC(DATE(TIMESTAMP(@activity_floor)),MONTH)';
  const covered = months => `DATE_SUB(m.month,INTERVAL ${months - 1} MONTH)>=${floorMonth}`;
  const yearColumns = ['engaged_12m', 'active_1_month', 'active_2_3_months', 'active_4_6_months', 'active_7_12_months'];
  return `
    DELETE FROM ${t('monthly_engagement')} WHERE ${scope()};
    INSERT INTO ${t('monthly_engagement')} (server_id,source_epoch,activity_month,engaged,engaged_new,status,revision_id,
      ${yearColumns.join(',')},retained_12m,${LOYALTY.map(({ tenure }) => `loyal_${tenure}m`).join(',')})
    WITH days AS (
      SELECT user_id,activity_date AS day FROM ${t('fact_user_activity')} WHERE ${scope()} AND activity_date IS NOT NULL AND imported IS NOT TRUE
      UNION ALL
      SELECT user_id,DATE(create_time) FROM ${t('fact_jobs')}
      WHERE ${scope()} AND created_month>='1970-01-01' AND user_id IS NOT NULL AND create_time IS NOT NULL AND imported IS NOT TRUE
        AND job_id>IFNULL(@activity_end,-1)
    ), accounts AS (SELECT DISTINCT user_id,DATE_TRUNC(day,MONTH) AS month FROM days),
    monthly AS (
      SELECT a.month,COUNT(*) AS engaged,COUNTIF(DATE_TRUNC(DATE(u.create_time),MONTH)=a.month) AS engaged_new
      FROM accounts a LEFT JOIN ${t('fact_users')} u ON ${scope('u')} AND u.user_id=a.user_id
      GROUP BY a.month
    ), recent AS (
      SELECT user_id,DATE_ADD(month,INTERVAL offset MONTH) AS month,MIN(offset) AS idle_months,
        COUNTIF(offset<12) AS active_months,LOGICAL_OR(offset>=12) AS active_year_before
      FROM accounts,UNNEST(GENERATE_ARRAY(0,23)) offset GROUP BY user_id,month
    ), habits AS (
      SELECT r.month,COUNTIF(active_months>0) AS engaged_12m,COUNTIF(active_months=1) AS active_1_month,
        COUNTIF(active_months BETWEEN 2 AND 3) AS active_2_3_months,COUNTIF(active_months BETWEEN 4 AND 6) AS active_4_6_months,
        COUNTIF(active_months>=7) AS active_7_12_months,COUNTIF(active_months>0 AND active_year_before) AS retained_12m,
        ${LOYALTY.map(({ tenure, window }) => `COUNTIF(idle_months<${window} AND DATE(u.create_time)<DATE_SUB(r.month,INTERVAL ${tenure - 1} MONTH)) AS loyal_${tenure}m`).join(',')}
      FROM recent r LEFT JOIN ${t('fact_users')} u ON ${scope('u')} AND u.user_id=r.user_id
      GROUP BY r.month
    ), first_account AS (SELECT MIN(DATE(create_time)) AS registered FROM ${t('fact_users')} WHERE ${scope()})
    SELECT @server,@epoch,m.month,m.engaged,m.engaged_new,
      IF(@engagement_collected AND m.month>=${floorMonth}
        AND m.month<DATE_TRUNC(DATE(TIMESTAMP(@cutoff)),MONTH),'complete','collecting'),
      @revision,
      ${yearColumns.map(c => `IF(${covered(12)},h.${c},NULL)`).join(',')},
      IF(${covered(24)},h.retained_12m,NULL),
      ${LOYALTY.map(({ tenure, window }) => `IF(${covered(window)} AND f.registered<DATE_SUB(m.month,INTERVAL ${tenure - 1} MONTH),h.loyal_${tenure}m,NULL)`).join(',')}
    FROM monthly m LEFT JOIN habits h USING(month) CROSS JOIN first_account f;`;
}
// A failed job "ran" if it reached the running state or its tool left failure
// evidence; the evidence says the tool itself reported the error. New users
// registered in the job's creation month, which needs every account collected.
function outcomesSQL(t) {
  return `
    IF EXISTS(SELECT 1 FROM todo x WHERE ${entity('x', 'jobs')} OR ${entity('x', 'users')}) THEN
      DELETE FROM ${t('monthly_outcomes')} WHERE ${scope()};
      INSERT INTO ${t('monthly_outcomes')} (server_id,source_epoch,created_month,finished_jobs,tool_error_jobs,run_failed_jobs,
          never_ran_jobs,new_user_finished_jobs,new_user_failed_jobs,status,revision_id)
      WITH finished AS (
        SELECT job_id,created_month,state_raw='error' AS failed,user_id FROM ${t('fact_jobs')}
        WHERE ${scope()} AND created_month>=DATE_TRUNC(DATE(TIMESTAMP(@floor)),MONTH) AND is_present AND is_terminal
          AND compute_eligibility='eligible' AND state_raw NOT IN ('deleted','deleting')
      ), evidence AS (SELECT DISTINCT job_id FROM ${t('fact_failure_evidence')} WHERE ${scope()}),
      ran AS (
        SELECT job_id FROM ${t('fact_job_states')} WHERE ${scope()} AND state_raw='running'
        UNION DISTINCT SELECT job_id FROM evidence
      ), classified AS (
        SELECT f.created_month,f.failed,e.job_id IS NOT NULL AS tool_error,r.job_id IS NOT NULL AS ran,
          COALESCE(DATE_TRUNC(DATE(u.create_time),MONTH)=f.created_month,FALSE) AS new_user
        FROM finished f LEFT JOIN evidence e USING(job_id) LEFT JOIN ran r USING(job_id)
          LEFT JOIN ${t('fact_users')} u ON ${scope('u')} AND u.user_id=f.user_id
      )
      SELECT @server,@epoch,created_month,COUNT(*),COUNTIF(failed AND tool_error),COUNTIF(failed AND ran AND NOT tool_error),
        COUNTIF(failed AND NOT ran),IF(@users_complete,COUNTIF(new_user),NULL),IF(@users_complete,COUNTIF(new_user AND failed),NULL),
        IF(@outcomes_collected AND created_month<DATE_TRUNC(DATE(TIMESTAMP(@cutoff)),MONTH),'complete','collecting'),@revision
      FROM classified GROUP BY created_month;
    END IF;`;
}
// A user's first month depends on every earlier month, so all months are
// rebuilt rather than only the affected ones; the columns read are few.
// Galaxy stores every save of a user-defined tool as a new dynamic tool, so a
// tool is counted by its owner and the ID the user gave it, not by the saved
// copy the job ran. Reused tools ran on at least two days in the month.
function userToolsSQL(t) {
  return `
    DELETE FROM ${t('monthly_user_tools')} WHERE ${scope()};
    INSERT INTO ${t('monthly_user_tools')} (server_id,source_epoch,created_month,job_count,observed_jobs,udt_jobs,udt_finished_jobs,
        udt_failed_jobs,udt_users,udt_first_time_users,udt_tools,udt_core_hours,revision_id,udt_reused_tools)
    WITH jobs AS (
      SELECT created_month,DATE(create_time) AS created_day,user_id,tool_id_raw,dynamic_tool_status,
        COALESCE(dynamic_tool_format='GalaxyUserTool',FALSE) AS udt,
        is_terminal AND state_raw NOT IN ('deleted','deleting') AS finished,state_raw='error' AS failed,allocated_core_hours
      FROM ${t('fact_jobs')} WHERE ${scope()} AND created_month>='1970-01-01' AND is_present AND compute_eligibility='eligible'
    ), first_use AS (SELECT user_id,MIN(created_month) AS first_month FROM jobs WHERE udt GROUP BY user_id),
    reuse AS (
      SELECT created_month,COUNTIF(days>=2) AS reused_tools FROM (
        SELECT created_month,COUNT(DISTINCT created_day) AS days FROM jobs WHERE udt GROUP BY created_month,user_id,tool_id_raw)
      GROUP BY created_month
    )
    SELECT @server,@epoch,j.created_month,COUNT(*),COUNTIF(j.dynamic_tool_status='observed'),COUNTIF(j.udt),
      COUNTIF(j.udt AND j.finished),COUNTIF(j.udt AND j.finished AND j.failed),COUNT(DISTINCT IF(j.udt,j.user_id,NULL)),
      COUNT(DISTINCT IF(j.udt AND f.first_month=j.created_month,j.user_id,NULL)),COUNT(DISTINCT IF(j.udt,TO_JSON_STRING(STRUCT(j.user_id,j.tool_id_raw)),NULL)),
      IF(COUNTIF(j.udt)=0,0,SUM(IF(j.udt,j.allocated_core_hours,NULL))),@revision,ANY_VALUE(COALESCE(r.reused_tools,0))
    FROM jobs j LEFT JOIN first_use f USING(user_id) LEFT JOIN reuse r USING(created_month) GROUP BY j.created_month;`;
}
export function rebuildSQL(c, progress = null) {
  const t = id => tableName(c,c.centralDataset,id);
  const jobFields = contract.components.jobs.fields.map(f => f.name);
  const factFields = definitions.tables['central.fact_jobs'].schema.fields.map(f=>f.name).join(',');
  const coreNames = {runtime:'runtime_seconds',slots:'galaxy_slots',memory:'galaxy_memory_mb'};
  const corePivot = Object.entries(coreNames).flatMap(([name,metric]) => [
    `MIN(IF(metric_name='${metric}',value,NULL)) AS ${name}`,
    `MIN(IF(metric_name='${metric}',status,NULL)) AS ${name}_status`,
  ]).join(',');
  const cpu = "metric_name IN ('cpuacct.usage','cpu.stat.usage_usec','cpu.stat.user_usec','cpu.stat.system_usec')";
  const memory = "metric_name IN ('memory.peak','memory.max_usage_in_bytes','memory.memsw.max_usage_in_bytes')";
  const oom = "metric_name IN ('memory.events.oom_kill','memory.oom_control.oom_kill')";
  const version2 = "metric_name IN ('memory.peak','memory.max','memory.events.oom','memory.events.oom_kill','cpu.stat.usage_usec','cpu.stat.user_usec','cpu.stat.system_usec')";
  const version1 = "metric_name IN ('cpuacct.usage','memory.max_usage_in_bytes','memory.memsw.max_usage_in_bytes','memory.limit_in_bytes','memory.memsw.limit_in_bytes','memory.failcnt','memory.oom_control.oom_kill','memory.oom_control.oom_kill_disable','memory.oom_control.under_oom')";
  const trust = (name,predicate) => `COUNTIF(${predicate}) AS ${name}_rows,COUNTIF(${predicate} AND metric_value_raw IS NOT NULL) AS ${name}_values`;
  const trustValue = name => `CASE WHEN COALESCE(g.${name}_rows,0)=0 THEN 'missing' WHEN g.${name}_values=0 THEN 'no_usable_value' ELSE 'unresolved' END`;
  return `
  DECLARE affected_months ARRAY<DATE> DEFAULT [];
  DECLARE rebuild_null BOOL DEFAULT FALSE;
  DECLARE todo_bundles ARRAY<STRING>;
  DECLARE job_bundles ARRAY<STRING>;
  DECLARE content_bundles ARRAY<STRING>;
  DECLARE family_bundles ARRAY<STRING>;
  DECLARE link_bundles ARRAY<STRING> DEFAULT [];
  DECLARE job_low INT64;
  DECLARE job_high INT64;
  DECLARE dataset_low INT64;
  DECLARE dataset_high INT64;
  BEGIN TRANSACTION;
  DELETE FROM ${t('applied_bundles')} WHERE FALSE;
  CREATE TEMP TABLE todo AS SELECT m.* FROM ${t('retained_manifests')} m
    WHERE server_id=@server AND source_epoch=@epoch AND NOT EXISTS(SELECT 1 FROM ${t('applied_bundles')} a WHERE a.bundle_id=m.bundle_id)
    ORDER BY observation_generation;
  IF (SELECT COUNT(*) FROM todo)>0 THEN
    SET todo_bundles=(SELECT ARRAY_AGG(bundle_id) FROM todo);
    -- Retained tables are clustered by bundle, and a filter on a bundle array
    -- variable prunes them where a subquery would not. A job's observations
    -- are only in bundles whose selection covers its ID, so those bundles are
    -- found from the manifests first.
    CREATE TEMP TABLE changed_ids AS SELECT DISTINCT j.job_id FROM ${t('retained_jobs')} j
      WHERE j.server_id=@server AND j.source_epoch=@epoch AND j.bundle_id IN UNNEST(todo_bundles);
    SET (job_low,job_high)=(SELECT AS STRUCT MIN(job_id),MAX(job_id) FROM changed_ids);
    IF job_low IS NOT NULL THEN
    CREATE TEMP TABLE job_manifests AS SELECT o.bundle_id,o.selection_low,o.selection_high,o.selection_ids FROM ${t('retained_manifests')} o
      WHERE ${scope('o')} AND ${entity('o', 'jobs')}
        AND (o.selection_high>=job_low AND o.selection_low<job_high OR ARRAY_LENGTH(o.selection_ids)>0);
    CREATE TEMP TABLE todo_ranges AS SELECT m.selection_low,m.selection_high FROM job_manifests m JOIN todo USING(bundle_id) WHERE m.selection_low IS NOT NULL;
    CREATE TEMP TABLE todo_points AS SELECT DISTINCT id FROM job_manifests m JOIN todo USING(bundle_id),UNNEST(m.selection_ids) id;
    CREATE TEMP TABLE manifest_points AS SELECT m.bundle_id,id FROM job_manifests m,UNNEST(m.selection_ids) id WHERE id BETWEEN job_low AND job_high;
    SET job_bundles=(SELECT IFNULL(ARRAY_AGG(DISTINCT bundle_id),[]) FROM (
      SELECT m.bundle_id FROM job_manifests m JOIN todo_ranges r ON m.selection_low<r.selection_high AND r.selection_low<m.selection_high
      UNION ALL SELECT m.bundle_id FROM job_manifests m JOIN todo_points p ON m.selection_low<p.id AND p.id<=m.selection_high
      UNION ALL SELECT p.bundle_id FROM manifest_points p JOIN todo_ranges r ON r.selection_low<p.id AND p.id<=r.selection_high
      UNION ALL SELECT p.bundle_id FROM manifest_points p JOIN todo_points USING(id)));
    CREATE TEMP TABLE job_rows AS SELECT j.* FROM ${t('retained_jobs')} j
      WHERE j.server_id=@server AND j.source_epoch=@epoch AND j.bundle_id IN UNNEST(job_bundles)
        AND j.job_id BETWEEN job_low AND job_high AND j.job_id IN (SELECT job_id FROM changed_ids);
    SET affected_months=(SELECT IFNULL(ARRAY_AGG(DISTINCT DATE_TRUNC(DATE(j.create_time),MONTH) IGNORE NULLS),ARRAY<DATE>[]) FROM job_rows j);
    SET rebuild_null=EXISTS(SELECT 1 FROM job_rows j WHERE j.create_time IS NULL);
    ASSERT ARRAY_LENGTH(affected_months)<=1200 AS 'affected_month_budget';
    CREATE TEMP TABLE last_content AS SELECT * FROM job_rows j
      QUALIFY ROW_NUMBER() OVER(PARTITION BY j.job_id ORDER BY j.observation_generation DESC)=1;
    SET content_bundles=(SELECT IFNULL(ARRAY_AGG(DISTINCT bundle_id),[]) FROM last_content);
    CREATE TEMP TABLE replacement AS
    WITH metrics AS (
      SELECT n.* FROM ${t('retained_numeric_metrics')} n JOIN last_content j ON n.bundle_id=j.bundle_id AND n.job_id=j.job_id
      WHERE n.server_id=@server AND n.source_epoch=@epoch AND n.bundle_id IN UNNEST(content_bundles)
    ), canonical_metrics AS (
      SELECT * FROM metrics
      QUALIFY ROW_NUMBER() OVER(PARTITION BY job_id,plugin,metric_name ORDER BY metric_id DESC)=1
    ), core_values AS (
      SELECT job_id,metric_name,SAFE_CAST(metric_value_raw AS BIGNUMERIC) AS value,
        IF(SAFE_CAST(metric_value_raw AS BIGNUMERIC) IS NULL,'missing','present') AS status
      FROM canonical_metrics WHERE plugin='core' AND metric_name IN ('runtime_seconds','galaxy_slots','galaxy_memory_mb')
    ), core AS (SELECT job_id,${corePivot} FROM core_values GROUP BY job_id),
    cgroup AS (SELECT job_id,${trust('cpu',cpu)},${trust('memory',memory)},${trust('oom',oom)},
      COUNTIF(${version1})>0 AS v1,COUNTIF(${version2})>0 AS v2 FROM canonical_metrics WHERE plugin='cgroup' GROUP BY job_id),
    inputs AS (
      SELECT o.bundle_id,j.server_id,j.source_epoch,o.observation_generation,j.part_index,${jobFields.map(f=>`j.${f}`).join(',')},
        j.bundle_id AS content_bundle_id,o.submitted_at AS observed_at,
        DATE_TRUNC(DATE(j.create_time),MONTH) AS created_month,TRUE AS is_present,
        ${settledSQL('j','o.submitted_at')} AS is_terminal,
        CASE WHEN j.copied_from_job_id IS NOT NULL THEN 'copied' WHEN j.imported IS TRUE THEN 'imported' WHEN j.imported IS FALSE THEN 'eligible' ELSE 'unknown_copy_marker' END AS compute_eligibility,
        k.runtime AS runtime_seconds,k.slots AS slots_allocated,k.memory AS memory_allocated_mb_raw,
        COALESCE(k.runtime_status,'missing') AS runtime_status,COALESCE(k.slots_status,'missing') AS slots_status,COALESCE(k.memory_status,'missing') AS memory_allocation_status,
        ${trustValue('cpu')} AS cpu_trust_status,${trustValue('memory')} AS memory_trust_status,${trustValue('oom')} AS oom_trust_status,
        CASE WHEN g.v1 AND g.v2 THEN 'mixed' WHEN g.v1 THEN 'v1' WHEN g.v2 THEN 'v2' ELSE 'unknown' END AS cgroup_version,
        COALESCE(g.cpu_rows,0)>0 AS cpu_metric_present,COALESCE(g.memory_rows,0)>0 AS memory_metric_present,COALESCE(g.oom_rows,0)>0 AS oom_metric_present
      FROM last_content j JOIN ${t('retained_manifests')} o ON o.bundle_id=j.bundle_id LEFT JOIN core k USING(job_id) LEFT JOIN cgroup g USING(job_id)
    ), statuses AS (
      SELECT *,CASE WHEN compute_eligibility!='eligible' THEN compute_eligibility
        WHEN NOT is_terminal THEN 'pending' WHEN runtime_status!='present' THEN 'runtime_'||runtime_status
        WHEN slots_status!='present' THEN 'slots_'||slots_status WHEN runtime_seconds<0 THEN 'invalid_runtime'
        WHEN slots_allocated<=0 OR slots_allocated!=TRUNC(slots_allocated) THEN 'invalid_slots'
        WHEN SAFE_MULTIPLY(runtime_seconds,slots_allocated) IS NULL THEN 'overflow' ELSE 'usable' END AS allocation_status FROM inputs
    )
    SELECT *,CASE WHEN allocation_status='usable' THEN SAFE_DIVIDE(SAFE_MULTIPLY(runtime_seconds,slots_allocated),CAST(3600 AS BIGNUMERIC)) END AS allocated_core_hours,
      @revision AS revision_id FROM statuses;
    -- Each job's facts depend only on its own newest observation, so only the
    -- changed jobs are replaced; the affected months are then re-aggregated.
    DELETE FROM ${t('fact_jobs')} WHERE server_id=@server AND source_epoch=@epoch AND created_month IN UNNEST(affected_months)
      AND job_id BETWEEN job_low AND job_high AND job_id IN (SELECT job_id FROM changed_ids);
    INSERT INTO ${t('fact_jobs')} (${factFields}) SELECT ${factFields} FROM replacement WHERE created_month IN UNNEST(affected_months);
    DELETE FROM ${t('monthly_compute')} WHERE server_id=@server AND source_epoch=@epoch AND created_month IN UNNEST(affected_months);
    INSERT INTO ${t('monthly_compute')}
      SELECT @server,@epoch,created_month,COUNT(*),COUNTIF(compute_eligibility='eligible' AND is_terminal),COUNTIF(allocation_status='usable'),COUNTIF(NOT is_terminal),
        SUM(allocated_core_hours),@revision
      FROM ${t('fact_jobs')} WHERE created_month IN UNNEST(affected_months) AND server_id=@server AND source_epoch=@epoch AND is_present
      GROUP BY created_month;
    -- User-defined tools are left out: users name them and tool names are
    -- published. Every month is rebuilt, not only the affected ones, so a
    -- change to what is left out reaches months no new bundle touches.
    DELETE FROM ${t('monthly_tools')} WHERE ${scope()} AND created_month>='1970-01-01';
    INSERT INTO ${t('monthly_tools')}
      SELECT @server,@epoch,created_month,tool_id_raw,COUNT(*),COUNTIF(allocation_status='usable'),SUM(allocated_core_hours),@revision
      FROM ${t('fact_jobs')} WHERE ${scope()} AND created_month>='1970-01-01'
        AND is_present AND compute_eligibility='eligible' AND COALESCE(dynamic_tool_format!='GalaxyUserTool',TRUE)
      GROUP BY created_month,tool_id_raw;
    ${userToolsSQL(t)}
    INSERT INTO ${t('publications')}
      SELECT @revision,@server,month,'allocated_core_hours',IF(COALESCE(p.pending,0)>0,'pending','settled'),CURRENT_TIMESTAMP(),
        TO_JSON_STRING(STRUCT('allocated-core-hours-v1' AS definition,ARRAY(SELECT bundle_id FROM todo ORDER BY observation_generation) AS bundles))
      FROM UNNEST(affected_months) month
      LEFT JOIN (SELECT created_month,pending_jobs AS pending FROM ${t('monthly_compute')}
        WHERE server_id=@server AND source_epoch=@epoch AND created_month IN UNNEST(affected_months)) p ON p.created_month=month;
    IF rebuild_null THEN
      DELETE FROM ${t('fact_jobs')} WHERE server_id=@server AND source_epoch=@epoch AND created_month IS NULL
        AND job_id BETWEEN job_low AND job_high AND job_id IN (SELECT job_id FROM changed_ids);
      INSERT INTO ${t('fact_jobs')} (${factFields}) SELECT ${factFields} FROM replacement WHERE created_month IS NULL;
    END IF;
    ${familySQL(t)}
    END IF;
    ${otherFamiliesSQL(t)}
    ${progress ? engagementSQL(t) : ''}
    ${progress ? outcomesSQL(t) : ''}
    INSERT INTO ${t('applied_bundles')} SELECT bundle_id,server_id,source_epoch,@revision,CURRENT_TIMESTAMP() FROM todo;
  END IF;
  ${progress ? progressSQL(c) : ''}
  COMMIT TRANSACTION;
  SELECT COUNT(*) AS applied FROM ${t('applied_bundles')} WHERE revision_id=@revision;`;
}
// One transaction over every unapplied bundle; a year of org jobs takes minutes.
const rebuildTimeoutMs=20*60*1000;
export async function rebuildFacts(c,budget,options={}) {
  const revision=options.revision??randomUUID();
  const params={server:c.serverId,epoch:c.sourceEpoch,revision};
  const types={server:'STRING',epoch:'STRING',revision:'STRING'};
  if (options.progress) {
    Object.assign(params,{progress:JSON.stringify(options.progress),floor:options.progress.floor,collected:options.progress.collected});
    Object.assign(types,{progress:'STRING',floor:'STRING',collected:'BOOL'});
    const {users,activity}=options.progress;
    Object.assign(params,{activity_end:activity?.target??null,activity_floor:activity?.floor??null,cutoff:options.progress.cutoff,
      engagement_collected:Boolean(options.progress.collected&&users?.complete&&activity?.complete&&activity.floor)});
    Object.assign(types,{activity_end:'INT64',activity_floor:'STRING',cutoff:'STRING',engagement_collected:'BOOL'});
    const components=options.progress.components??[];
    Object.assign(params,{users_complete:Boolean(users?.complete),
      outcomes_collected:Boolean(options.progress.collected&&components.includes('job_states')&&components.includes('failure_evidence'))});
    Object.assign(types,{users_complete:'BOOL',outcomes_collected:'BOOL'});
  }
  const rows=await budget.query(rebuildSQL(c,options.progress),params,types,{timeoutMs:rebuildTimeoutMs});
  return {revision,applied:rows[0]?.applied};
}
