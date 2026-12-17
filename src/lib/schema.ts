import { z } from 'zod';

const count = z.number().int().nullable();

const monthKey = z.string().regex(/^\d{4}-\d{2}$/, 'month must be YYYY-MM');

export const userMetricsSchema = z.object({
  total_registered: count,
  new_registrations: count,
  engaged: count,
  engaged_day_plus: count,
  new_engaged_day_plus: count,
});

export const jobMetricsSchema = z.object({
  total_jobs: count,
  month_jobs: count,
  by_new_users: count,
  by_new_users_engaged_day_plus: count,
  errored: count,
  errored_by_new_users: count,
});

export const usageMetricsSchema = z.object({
  total_histories: count,
  total_datasets: count,
  total_workflows: count,
  total_workflow_invocations: count,
  tool_installs: count,
});

export const computeMetricsSchema = z.object({
  allocated_core_hours: z.number().nonnegative().nullable(),
});

const accountCount = z.number().int().nonnegative().nullable();
export const engagementMetricsSchema = z.object({
  engaged_new: accountCount,
  engaged_returning: accountCount,
  engaged_12m: accountCount,
  active_1_month: accountCount,
  active_2_3_months: accountCount,
  active_4_6_months: accountCount,
  active_7_12_months: accountCount,
  retained_12m: accountCount,
  loyal_6m: accountCount,
  loyal_12m: accountCount,
  loyal_24m: accountCount,
  loyal_36m: accountCount,
  loyal_60m: accountCount,
  loyal_120m: accountCount,
});

const jobCount = z.number().int().nonnegative().nullable();
export const outcomeMetricsSchema = z.object({
  finished_jobs: jobCount,
  tool_error_jobs: jobCount,
  run_failed_jobs: jobCount,
  never_ran_jobs: jobCount,
  new_user_finished_jobs: jobCount,
  new_user_failed_jobs: jobCount,
});

export const userToolMetricsSchema = z.object({
  udt_jobs: jobCount,
  udt_finished_jobs: jobCount,
  udt_failed_jobs: jobCount,
  udt_users: accountCount,
  udt_first_time_users: accountCount,
  udt_tools: z.number().int().nonnegative().nullable(),
  udt_reused_tools: z.number().int().nonnegative().nullable(),
  udt_core_hours: z.number().nonnegative().nullable(),
});

export const monthRecordSchema = z.object({
  month: monthKey,
  users: userMetricsSchema.nullable(),
  jobs: jobMetricsSchema.nullable(),
  usage: usageMetricsSchema.nullable(),
  compute: computeMetricsSchema.nullable().optional(),
  engagement: engagementMetricsSchema.nullable().optional(),
  outcomes: outcomeMetricsSchema.nullable().optional(),
  user_tools: userToolMetricsSchema.nullable().optional(),
});

export const toolCountsSchema = z
  .object({
    months: z.array(monthKey),
    distinct_tools: z.array(z.number().int().nonnegative()).optional(),
    entries: z.array(
      z.object({
        id: z.string().min(1),
        jobs: z.array(z.number().int().nonnegative()),
        core_hours: z.array(z.number().nonnegative().nullable()),
      }),
    ),
  })
  .refine(
    (tools) =>
      tools.entries.every(
        (entry) =>
          entry.jobs.length === tools.months.length && entry.core_hours.length === tools.months.length,
      ),
    'tool values must align with tool months',
  )
  .refine(
    (tools) => tools.distinct_tools === undefined || tools.distinct_tools.length === tools.months.length,
    'distinct tool counts must align with tool months',
  );

export const storageObservationSchema = z.object({
  observed_at: z.iso.datetime(),
  known_bytes: z.number().nonnegative().nullable(),
  included_dataset_count: z.number().int().nonnegative(),
  unknown_size_count: z.number().int().nonnegative(),
});

export const snapshotSchema = z.object({
  schemaVersion: z.literal(1),
  server: z.string().min(1),
  generatedAt: z.string(),
  months: z.array(monthRecordSchema),
  tools: toolCountsSchema.optional(),
  storage: z
    .array(storageObservationSchema)
    .refine(
      (observations) => observations.every((o, i) => i === 0 || o.observed_at > observations[i - 1].observed_at),
      'storage observations must be in ascending time order',
    )
    .optional(),
});

export const snapshotIndexSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: z.string(),
  servers: z.array(
    z.object({
      server: z.string().min(1),
      firstMonth: monthKey.nullable(),
      latestMonth: monthKey.nullable(),
      monthCount: z.number().int().nonnegative(),
    }),
  ),
});

export const registrySchema = z.object({
  project: z.string().min(1),
  dataset: z.string().min(1),
  servers: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/, 'id must be kebab-case'),
        name: z.string().min(1),
        shortName: z.string().min(1),
        url: z.url(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
        tables: z
          .object({
            users: z.string().optional(),
            jobs: z.string().optional(),
            usage: z.string().optional(),
          })
          .default({}),
      }),
    )
    .min(1),
});

export const SCHEMA_VERSION = 1;
