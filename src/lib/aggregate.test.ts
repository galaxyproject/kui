import { describe, expect, it } from 'vitest';
import { failureShareByServer, headlineTotal, networkPriorSeries, networkSeries, mixedMonths, seriesByServer, storageTotal, unifiedMonths } from './aggregate';
import type { AggregateInput } from './aggregate';
import type { MonthRecord, ServerEntry } from './types';

function server(id: string, color: string): ServerEntry {
  return {
    id,
    name: id,
    shortName: id.toUpperCase(),
    url: `https://${id}`,
    color,
    tables: {},
  };
}

function record(month: string, totalRegistered: number | null): MonthRecord {
  return {
    month,
    users: {
      total_registered: totalRegistered,
      new_registrations: null,
      engaged: null,
      engaged_day_plus: null,
      new_engaged_day_plus: null,
    },
    jobs: null,
    usage: null,
  };
}

// Servers start collecting at different times and stop at different times —
// 'be' here stands in for the real partial-table server.
const inputs: AggregateInput[] = [
  {
    server: server('org', '#f4761f'),
    snapshot: {
      schemaVersion: 1,
      server: 'org',
      generatedAt: '',
      months: [record('2026-01', 100), record('2026-02', 110), record('2026-03', 120)],
    },
  },
  {
    server: server('be', '#8b5cf6'),
    snapshot: {
      schemaVersion: 1,
      server: 'be',
      generatedAt: '',
      months: [record('2026-02', 5)],
    },
  },
];

describe('unifiedMonths', () => {
  it('unions every server month and stays ascending', () => {
    expect(unifiedMonths(inputs)).toEqual(['2026-01', '2026-02', '2026-03']);
  });

  it('honours an explicit range', () => {
    expect(unifiedMonths(inputs, '2026-02', '2026-03')).toEqual(['2026-02', '2026-03']);
  });
});

describe('seriesByServer', () => {
  it('pads a late-starting server with nulls so bars stay aligned', () => {
    const months = unifiedMonths(inputs);
    const [org, be] = seriesByServer(inputs, months, 'total_registered');
    expect(org.values).toEqual([100, 110, 120]);
    expect(be.values).toEqual([null, 5, null]);
    expect(be.average).toBe(5);
  });
});

describe('headlineTotal', () => {
  it('sums each server newest in-range value even when months differ', () => {
    const total = headlineTotal(inputs, '2026-01', '2026-03', 'total_registered');
    expect(total.total).toBe(125);
    expect(mixedMonths(total)).toBe(true);
    expect(total.contributions).toEqual([
      { server: 'ORG', month: '2026-03', value: 120 },
      { server: 'BE', month: '2026-02', value: 5 },
    ]);
  });

  it('reports servers with nothing in range instead of counting them as zero', () => {
    const total = headlineTotal(inputs, '2026-03', '2026-03', 'total_registered');
    expect(total.total).toBe(120);
    expect(total.missing).toEqual(['BE']);
  });
});

describe('headlineTotal prior year', () => {
  it('sums each server a year before its own newest month, or gives up when one lacks it', () => {
    const yearly: AggregateInput[] = [
      { ...inputs[0], snapshot: { ...inputs[0].snapshot, months: [record('2025-03', 80), record('2026-03', 120)] } },
      { ...inputs[1], snapshot: { ...inputs[1].snapshot, months: [record('2025-02', 4), record('2026-02', 5)] } },
    ];
    expect(headlineTotal(yearly, '2026-01', '2026-03', 'total_registered').prior).toBe(84);
    expect(headlineTotal(inputs, '2026-01', '2026-03', 'total_registered').prior).toBeNull();
  });
});

describe('storageTotal', () => {
  it('adds each server level and names servers without one', () => {
    const observation = (bytes: number) => ({ observed_at: '2026-04-02T00:00:00Z', known_bytes: bytes, included_dataset_count: 1, unknown_size_count: 0 });
    const withStorage: AggregateInput[] = [
      { ...inputs[0], snapshot: { ...inputs[0].snapshot, storage: [observation(10)] } },
      inputs[1],
    ];
    const total = storageTotal(withStorage, '2026-03');
    expect([total.bytes, total.missing]).toEqual([10, ['BE']]);
  });
});

describe('failureShareByServer', () => {
  it('uses the legacy errored share where a server has no breakdown', () => {
    const legacy: AggregateInput[] = [{
      ...inputs[0],
      snapshot: { ...inputs[0].snapshot, months: [{ ...record('2026-01', 1), jobs: { total_jobs: null, month_jobs: 200, by_new_users: null, by_new_users_engaged_day_plus: null, errored: 10, errored_by_new_users: null } }] },
    }];
    expect(failureShareByServer(legacy, ['2026-01'])[0].values).toEqual([5]);
  });
});

describe('networkSeries', () => {
  it('sums the servers that reported each month', () => {
    expect(networkSeries(inputs, ['2026-01', '2026-02', '2026-04'], 'total_registered')).toEqual([100, 115, null]);
  });
});

describe('networkPriorSeries', () => {
  it('compares only the servers reporting the month, and gives up when one lacks last year', () => {
    const yearly: AggregateInput[] = [
      { ...inputs[0], snapshot: { ...inputs[0].snapshot, months: [record('2025-02', 90), record('2026-02', 110)] } },
      { ...inputs[1], snapshot: { ...inputs[1].snapshot, months: [record('2025-02', 4), record('2025-03', 3)] } },
    ];
    expect(networkPriorSeries(yearly, ['2026-02'], 'total_registered')).toEqual([90]);
    expect(networkPriorSeries(inputs, ['2026-02'], 'total_registered')).toEqual([null]);
  });
});
