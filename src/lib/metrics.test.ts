import { describe, expect, it } from 'vitest';
import {
  average,
  averageRatio,
  deltaByMonth,
  deltaSeries,
  engagedShare,
  hasData,
  newestWithYearChange,
  outcomeShares,
  failureAverage,
  jobShare,
  latest,
  latestInSeries,
  movingAverageByMonth,
  percentChange,
  precedingWindow,
  ratio,
  ratioSeries,
  retentionSeries,
  series,
  sliceRange,
  trailingAverage,
} from './metrics';
import type { MonthRecord } from './types';

function month(
  key: string,
  users: Partial<MonthRecord['users']> | null,
  jobs: Partial<MonthRecord['jobs']> | null = null,
): MonthRecord {
  return {
    month: key,
    users: users
      ? {
          total_registered: null,
          new_registrations: null,
          engaged: null,
          engaged_day_plus: null,
          new_engaged_day_plus: null,
          ...users,
        }
      : null,
    jobs: jobs
      ? {
          total_jobs: null,
          month_jobs: null,
          by_new_users: null,
          by_new_users_engaged_day_plus: null,
          errored: null,
          errored_by_new_users: null,
          ...jobs,
        }
      : null,
    usage: null,
  };
}

const fixture: MonthRecord[] = [
  month('2026-01', { total_registered: 100, new_registrations: 10, engaged: 40, engaged_day_plus: 20 }, { month_jobs: 1000, errored: 100, by_new_users: 400, by_new_users_engaged_day_plus: 300 }),
  // A gap month: the collector never ran, so both tables are absent.
  month('2026-02', null, null),
  month('2026-03', { total_registered: 130, new_registrations: 20, engaged: 60, engaged_day_plus: 40 }, { month_jobs: 2000, errored: 100, by_new_users: 600, by_new_users_engaged_day_plus: 500 }),
];

describe('average', () => {
  it('ignores nulls rather than treating them as zero', () => {
    expect(average(series(fixture, 'new_registrations'))).toBe(15);
  });

  it('is null when the range holds no values', () => {
    expect(average([null, null])).toBeNull();
  });
});

describe('latest', () => {
  it('reads a cumulative metric from the newest month that has one', () => {
    expect(latest(fixture, 'total_registered')).toEqual({ month: '2026-03', value: 130 });
  });

  it('skips trailing gap months', () => {
    expect(latest([...fixture, month('2026-04', null)], 'total_registered')).toEqual({
      month: '2026-03',
      value: 130,
    });
  });
});

describe('ratio', () => {
  it('guards against a zero denominator', () => {
    expect(ratio(5, 0)).toBeNull();
    expect(ratio(null, 10)).toBeNull();
  });

  it('produces a per-month series with nulls preserved', () => {
    expect(ratioSeries(fixture, 'errored', 'month_jobs')).toEqual([10, null, 5]);
  });
});

describe('averageRatio', () => {
  it('divides the two range averages, not the mean of monthly ratios', () => {
    // avg errored = 100, avg month_jobs = 1500 → 6.67%, whereas the mean of the
    // monthly rates (10% and 5%) would be 7.5%.
    expect(averageRatio(fixture, 'errored', 'month_jobs')).toBeCloseTo(6.667, 3);
  });
});

describe('outcomeShares', () => {
  it('splits months with gxrdb outcomes and falls back to legacy errored shares', () => {
    const outcomes = { finished_jobs: 200, tool_error_jobs: 10, run_failed_jobs: 4, never_ran_jobs: 6, new_user_finished_jobs: 50, new_user_failed_jobs: 5 };
    const records: MonthRecord[] = [
      { ...month('2026-01', null, { month_jobs: 300, errored: 30, by_new_users: 40, errored_by_new_users: 8 }), outcomes },
      month('2025-12', null, { month_jobs: 100, errored: 7, by_new_users: 20, errored_by_new_users: 3 }),
    ];
    const shares = outcomeShares(records);
    expect([shares.toolError[0], shares.runFailed[0], shares.neverRan[0], shares.unclassified[0]]).toEqual([5, 2, 3, null]);
    expect(shares.newUsers).toEqual([10, 15]);
    expect(shares.toolError[1]).toBeNull();
    expect(shares.unclassified[1]).toBeCloseTo(7);
    const withoutNewUsers = outcomeShares([
      { ...records[0], outcomes: { ...outcomes, new_user_finished_jobs: null, new_user_failed_jobs: null } },
    ]);
    expect(withoutNewUsers.newUsers).toEqual([20]);
    expect(shares.failed[0]).toBe(10);
    expect(shares.failed[1]).toBeCloseTo(7);
    expect(shares.finished).toEqual([true, false]);
    expect(withoutNewUsers.newUsersFinished).toEqual([false]);
  });
});

describe('failureAverage', () => {
  it('averages only the months over finished jobs when the range has any', () => {
    expect(failureAverage([10, 8, 6], [false, true, true])).toEqual({ value: 7, basis: 'finished' });
  });

  it('falls back to the months over all jobs, skipping gaps', () => {
    expect(failureAverage([10, null, 6], [false, false, false])).toEqual({ value: 8, basis: 'all' });
    expect(failureAverage([10, null], [false, true])).toEqual({ value: 10, basis: 'all' });
  });
});

describe('newestWithYearChange', () => {
  it('compares the newest month in range with the same month a year earlier', () => {
    const all = [month('2025-03', { engaged: 100 }), month('2026-02', { engaged: 90 }), month('2026-03', { engaged: null })];
    expect(newestWithYearChange(all, all.slice(1), 'engaged')).toEqual({ month: '2026-02', value: 90, change: null, priorMonth: '2025-02' });
    expect(newestWithYearChange(all, [month('2026-03', { engaged: 120 })], 'engaged')?.change).toBe(20);
  });
});

const NO_WINDOWS = {
  engaged_12m: null,
  active_1_month: null,
  active_2_3_months: null,
  active_4_6_months: null,
  active_7_12_months: null,
  retained_12m: null,
  loyal_6m: null,
  loyal_12m: null,
  loyal_24m: null,
  loyal_36m: null,
  loyal_60m: null,
  loyal_120m: null,
};

describe('engagedShare', () => {
  it('splits engaged accounts into new and returning and keeps gaps', () => {
    const records: MonthRecord[] = [
      { ...month('2026-01', null), engagement: { ...NO_WINDOWS, engaged_new: 25, engaged_returning: 75 } },
      { ...month('2026-02', null), engagement: null },
      { ...month('2026-03', null), engagement: { ...NO_WINDOWS, engaged_new: 0, engaged_returning: 0 } },
    ];
    const [first, gap, empty] = engagedShare(records);
    expect([first.newUsers, first.returningUsers]).toEqual([25, 75]);
    expect(gap.newUsers).toBeNull();
    expect(empty.newUsers).toBeNull();
  });
});

describe('jobShare', () => {
  it('splits each month into new and returning, summing to 100%', () => {
    const [first, gap, third] = jobShare(fixture);
    expect(first.returningUsers).toBeCloseTo(60);
    expect(first.newUsers).toBeCloseTo(40);
    expect(first.returningUsers! + first.newUsers!).toBeCloseTo(100);

    expect(gap.returningUsers).toBeNull();
    expect(gap.newUsers).toBeNull();
    expect(third.returningUsers).toBeCloseTo(70);
  });

  it('does not need the multi-day breakdown to produce a split', () => {
    const withoutBreakdown = [
      month('2026-01', null, {
        month_jobs: 1000,
        by_new_users: 250,
        by_new_users_engaged_day_plus: null,
      }),
    ];
    expect(jobShare(withoutBreakdown)[0].newUsers).toBeCloseTo(25);
  });
});

describe('deltaSeries', () => {
  it('reports what each month added to a cumulative counter', () => {
    const counters = [
      month('2026-01', { total_registered: 100 }),
      month('2026-02', { total_registered: 130 }),
      month('2026-03', { total_registered: 175 }),
    ];
    expect(deltaSeries(counters, 'total_registered')).toEqual([null, 30, 45]);
  });

  it('refuses to bridge a gap, which would report two months growth as one', () => {
    const counters = [
      month('2026-01', { total_registered: 100 }),
      month('2026-02', null),
      month('2026-03', { total_registered: 200 }),
    ];
    expect(deltaSeries(counters, 'total_registered')).toEqual([null, null, null]);
  });

  it('goes negative when a server purges data rather than hiding it', () => {
    const counters = [
      month('2026-01', null, { total_jobs: 500 }),
      month('2026-02', null, { total_jobs: 400 }),
    ];
    expect(deltaSeries(counters, 'total_jobs')).toEqual([null, -100]);
  });
});

describe('deltaByMonth', () => {
  const counters = [
    month('2026-01', { total_registered: 100 }),
    month('2026-02', { total_registered: 130 }),
    month('2026-03', { total_registered: 175 }),
  ];

  it('makes a month outside the visible range readable', () => {
    // Showing Feb–Mar, the Feb delta is still 30 because January is in the map.
    const byMonth = deltaByMonth(counters, 'total_registered');
    expect(byMonth.get('2026-02')).toBe(30);
    expect(byMonth.get('2026-03')).toBe(45);
  });

  it('has no delta for the very first month of the snapshot', () => {
    expect(deltaByMonth(counters, 'total_registered').get('2026-01')).toBeNull();
  });

  it('returns undefined for a month the snapshot never covered', () => {
    expect(deltaByMonth(counters, 'total_registered').get('2025-03')).toBeUndefined();
  });
});

describe('movingAverageByMonth', () => {
  const flows = [10, 20, 30, 40, 50].map((value, index) =>
    month(`2026-0${index + 1}`, { new_registrations: value }),
  );

  it('averages the trailing window', () => {
    const byMonth = movingAverageByMonth(flows, 'new_registrations', 3);
    expect(byMonth.get('2026-03')).toBe(20); // (10+20+30)/3
    expect(byMonth.get('2026-05')).toBe(40); // (30+40+50)/3
  });

  it('has nothing until a full window has accumulated', () => {
    const byMonth = movingAverageByMonth(flows, 'new_registrations', 3);
    expect(byMonth.get('2026-01')).toBeNull();
    expect(byMonth.get('2026-02')).toBeNull();
  });

  it('refuses a window containing a gap instead of shortening the denominator', () => {
    const withGap = [
      month('2026-01', { new_registrations: 10 }),
      month('2026-02', null),
      month('2026-03', { new_registrations: 30 }),
      month('2026-04', { new_registrations: 40 }),
      month('2026-05', { new_registrations: 50 }),
    ];
    const byMonth = movingAverageByMonth(withGap, 'new_registrations', 3);
    expect(byMonth.get('2026-03')).toBeNull();
    expect(byMonth.get('2026-04')).toBeNull();
    // The first window clear of the gap resumes.
    expect(byMonth.get('2026-05')).toBe(40);
  });

  it('smooths a seasonal cycle to a near-flat line at a full-year window', () => {
    // Twelve months alternating hard between 100 and 300 average to 200 flat.
    const seasonal = Array.from({ length: 24 }, (_, index) =>
      month(
        `${2025 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`,
        { new_registrations: index % 2 === 0 ? 100 : 300 },
      ),
    );
    const byMonth = movingAverageByMonth(seasonal, 'new_registrations', 12);
    expect(byMonth.get('2025-12')).toBe(200);
    expect(byMonth.get('2026-06')).toBe(200);
  });
});

describe('percentChange', () => {
  it('measures the move against the baseline', () => {
    expect(percentChange(4771, 4724)).toBeCloseTo(0.995, 3);
    expect(percentChange(615591, 768051)).toBeCloseTo(-19.85, 2);
  });

  it('is null when there is nothing to compare against', () => {
    expect(percentChange(100, null)).toBeNull();
    expect(percentChange(null, 100)).toBeNull();
  });

  it('is null against a zero baseline rather than infinite', () => {
    expect(percentChange(100, 0)).toBeNull();
  });
});

describe('precedingWindow', () => {
  const allMonths = [
    '2026-01', '2026-02', '2026-03', '2026-04', '2026-05',
    '2026-06', '2026-07', '2026-08', '2026-09', '2026-10',
  ];

  it('returns the equally long stretch immediately before the range', () => {
    expect(precedingWindow(allMonths, '2026-04', '2026-06')).toEqual({
      from: '2026-01',
      to: '2026-03',
      length: 3,
    });
  });

  it('omits the comparison rather than truncating the baseline', () => {
    // Only four months precede a six-month range. Comparing against four would
    // be neither comparable across servers nor stable as history accumulates.
    expect(precedingWindow(allMonths, '2026-05', '2026-10')).toBeNull();
  });

  it('starts working once the history reaches twice the range', () => {
    // The same six-month range, now with six months of history behind it.
    const withMoreHistory = ['2025-11', '2025-12', ...allMonths];
    expect(precedingWindow(withMoreHistory, '2026-05', '2026-10')).toEqual({
      from: '2025-11',
      to: '2026-04',
      length: 6,
    });
  });

  it('is null when the range starts at the beginning of the snapshot', () => {
    expect(precedingWindow(allMonths, '2026-01', '2026-06')).toBeNull();
  });

  it('is null for months the snapshot does not contain', () => {
    expect(precedingWindow(allMonths, '2025-04', '2026-06')).toBeNull();
  });
});

describe('latestInSeries', () => {
  it('returns the newest present value with its month', () => {
    expect(latestInSeries(['2026-01', '2026-02', '2026-03'], [5, 9, null])).toEqual({
      month: '2026-02',
      value: 9,
    });
  });

  it('is null when nothing is present', () => {
    expect(latestInSeries(['2026-01'], [null])).toBeNull();
  });
});

describe('sliceRange', () => {
  it('is inclusive at both ends', () => {
    expect(sliceRange(fixture, '2026-02', '2026-03').map((m) => m.month)).toEqual([
      '2026-02',
      '2026-03',
    ]);
  });
});

describe('hasData', () => {
  it('detects a table that was never populated for this server', () => {
    expect(hasData(fixture, 'month_jobs')).toBe(true);
    expect(hasData(fixture, 'tool_installs')).toBe(false);
  });
});

describe('compute metrics', () => {
  const compute = { allocated_core_hours: 12.5 };

  it('reads compute values and treats snapshots without them as missing', () => {
    const records: MonthRecord[] = [
      { month: '2026-01', users: null, jobs: null, usage: null },
      { month: '2026-02', users: null, jobs: null, usage: null, compute: null },
      { month: '2026-03', users: null, jobs: null, usage: null, compute },
    ];
    expect(series(records, 'allocated_core_hours')).toEqual([null, null, 12.5]);
    expect(hasData(records.slice(0, 2), 'allocated_core_hours')).toBe(false);
  });
});

describe('trailingAverage', () => {
  it('waits for a full window and breaks at gaps', () => {
    expect(trailingAverage([1, 2, 3, null, 5, 6], 2)).toEqual([null, 1.5, 2.5, null, null, 5.5]);
  });
});

describe('retentionSeries', () => {
  const reach = (key: string, engaged12: number | null, retained: number | null): MonthRecord => ({
    ...month(key, null),
    engagement: { ...NO_WINDOWS, engaged_new: 1, engaged_returning: 1, engaged_12m: engaged12, retained_12m: retained },
  });

  it('divides retained accounts by the 12-month count a year earlier, read from the whole history', () => {
    const all = [reach('2025-03', 200, null), reach('2025-04', 0, null), reach('2026-03', 300, 50), reach('2026-04', 300, 50)];
    expect(retentionSeries(all, all.slice(2))).toEqual([25, null]);
  });

  it('is null when the year-earlier month or the retained count is missing', () => {
    const all = [reach('2026-03', 300, 50), reach('2026-04', 300, null)];
    expect(retentionSeries(all, all)).toEqual([null, null]);
  });
});
