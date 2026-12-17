// Views in the publication dataset: the only gxrdb data the public snapshot
// refresh can read. They are authorized on the central dataset, so the
// refresh identity needs no access to job, account or retained tables.
const SUMMARIES = ['monthly_compute', 'monthly_engagement', 'monthly_outcomes', 'monthly_tools', 'monthly_user_tools', 'monthly_storage'];

export function publicationViews(c) {
  const central = (table) => `\`${c.projectId}.${c.centralDataset}.${table}\``;
  return {
    ...Object.fromEntries(SUMMARIES.map((table) => [table, `SELECT * FROM ${central(table)}`])),
    // Job months whose collection is captured and that end before the
    // recorded cutoff; the coverage details themselves stay private.
    published_job_months: `
      SELECT server_id, source_epoch, creation_month AS month
      FROM ${central('coverage')}
      WHERE family = 'jobs' AND creation_month >= '1970-01-01' AND status != 'collecting'
        AND creation_month < DATE_TRUNC(DATE(TIMESTAMP(JSON_VALUE(details_json, '$.collection.cutoff'))), MONTH)`,
  };
}
