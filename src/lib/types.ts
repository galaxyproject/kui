export interface UserMetrics {
  total_registered: number | null;
  new_registrations: number | null;
  engaged: number | null;
  engaged_day_plus: number | null;
  new_engaged_day_plus: number | null;
}

export interface JobMetrics {
  total_jobs: number | null;
  month_jobs: number | null;
  by_new_users: number | null;
  by_new_users_engaged_day_plus: number | null;
  errored: number | null;
  errored_by_new_users: number | null;
}

export interface UsageMetrics {
  total_histories: number | null;
  total_datasets: number | null;
  total_workflows: number | null;
  total_workflow_invocations: number | null;
  tool_installs: number | null;
}

/** Accounts that created a job in the month (imported jobs aside), split by
 *  whether the account registered that month. The trailing fields count
 *  distinct accounts over the months ending with this one, and are null while
 *  their period reaches back before the server's collected activity. */
export interface EngagementMetrics {
  engaged_new: number | null;
  engaged_returning: number | null;
  engaged_12m: number | null;
  /** The trailing 12 months' accounts by how many of those months they were
   *  active; the four add up to `engaged_12m`. */
  active_1_month: number | null;
  active_2_3_months: number | null;
  active_4_6_months: number | null;
  active_7_12_months: number | null;
  /** Accounts active in the trailing 12 months that were also active in the
   *  12 months before them. */
  retained_12m: number | null;
  /** Accounts registered at least 6, 12, 24, 36, 60 or 120 months before the
   *  month's end that ran a job in the trailing 1, 3, 3, 6, 6 or 12 months;
   *  also null while the age exceeds the server's oldest account. */
  loyal_6m: number | null;
  loyal_12m: number | null;
  loyal_24m: number | null;
  loyal_36m: number | null;
  loyal_60m: number | null;
  loyal_120m: number | null;
}

/** Finished jobs of the month (neither copied nor imported, not deleted by
 *  the user) and how the failed ones failed. New-user figures need every
 *  account collected and are null until then. */
export interface OutcomeMetrics {
  finished_jobs: number | null;
  tool_error_jobs: number | null;
  run_failed_jobs: number | null;
  never_ran_jobs: number | null;
  new_user_finished_jobs: number | null;
  new_user_failed_jobs: number | null;
}

/** Allocated compute from gxrdb job facts, by UTC job-creation month: runtime
 *  times allocated cores of finished jobs that were neither copied nor imported
 *  and report both values. */
export interface ComputeMetrics {
  allocated_core_hours: number | null;
}

/** Jobs that ran user-defined tools (Galaxy's `GalaxyUserTool` format), by
 *  job-creation month, over jobs that were neither copied nor imported. Only
 *  months whose every job reported its dynamic tool are present. First-time
 *  users ran their first such job that month, counted from the first collected
 *  month; null while an earlier month is incomplete. */
export interface UserToolMetrics {
  udt_jobs: number | null;
  /** Settled jobs not deleted by the user; the base for the failure share. */
  udt_finished_jobs: number | null;
  udt_failed_jobs: number | null;
  udt_users: number | null;
  udt_first_time_users: number | null;
  /** Distinct user-defined tools run, by owner and tool ID. */
  udt_tools: number | null;
  /** Of those, the tools run on at least two days in the month. */
  udt_reused_tools: number | null;
  udt_core_hours: number | null;
}

/** One month of raw collected values. Derived metrics are computed at render
 *  time because they depend on the selected date range. */
export interface MonthRecord {
  month: string; // YYYY-MM
  users: UserMetrics | null;
  jobs: JobMetrics | null;
  usage: UsageMetrics | null;
  /** Absent from snapshots built without gxrdb data. */
  compute?: ComputeMetrics | null;
  /** Absent from snapshots built without gxrdb data. */
  engagement?: EngagementMetrics | null;
  /** Absent from snapshots built without gxrdb data. */
  outcomes?: OutcomeMetrics | null;
  /** Absent from snapshots built without gxrdb data. */
  user_tools?: UserToolMetrics | null;
}

/** Monthly jobs and allocated core-hours per tool, versions combined, for the
 *  tools that reach any month's top ranks; values align with `months`. */
export interface ToolEntry {
  id: string;
  jobs: number[];
  core_hours: (number | null)[];
}

export interface ToolCounts {
  months: string[];
  /** Distinct Toolshed tools run each month, versions combined; absent from
   *  snapshots fetched before it was added. */
  distinct_tools?: number[];
  entries: ToolEntry[];
}

/** The server's stored dataset bytes at one observation; the newest
 *  observation of each calendar month is kept. */
export interface StorageObservation {
  observed_at: string; // ISO timestamp, UTC
  /** Bytes of datasets with a recorded size; null when none has one. */
  known_bytes: number | null;
  included_dataset_count: number;
  unknown_size_count: number;
}

export interface Snapshot {
  schemaVersion: number;
  server: string;
  generatedAt: string;
  months: MonthRecord[];
  /** Absent from snapshots built without gxrdb data. */
  tools?: ToolCounts;
  /** Absent from snapshots built without gxrdb data; ascending by time. */
  storage?: StorageObservation[];
}

export interface ServerEntry {
  id: string;
  name: string;
  shortName: string;
  url: string;
  color: string;
  tables: { users?: string; jobs?: string; usage?: string };
}

export interface Registry {
  project: string;
  dataset: string;
  servers: ServerEntry[];
}

/** One plotted series: values align positionally with the chart's month axis,
 *  `null` where a month has no data. */
export interface BarSeries {
  name: string;
  values: (number | null)[];
  color?: string;
  /** Series sharing a group name stack into one bar beside the others; the
   *  tooltip adds a total row under the group name. */
  group?: string;
  /** Legend and tooltip marker, for charts that set shapes per group. */
  shape?: import('./echarts').MarkerShape;
}

export interface SnapshotIndexEntry {
  server: string;
  firstMonth: string | null;
  latestMonth: string | null;
  monthCount: number;
}

export interface SnapshotIndex {
  schemaVersion: number;
  generatedAt: string;
  servers: SnapshotIndexEntry[];
}
