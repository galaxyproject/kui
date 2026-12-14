import type { ServerEntry, Snapshot, StorageObservation } from './types';
import { shiftMonth } from './format';
import { storageForRange } from './storage';
import {
  average,
  latest,
  ratioSeries,
  valueAt,
  recordsAt,
  series,
  sliceRange,
  type MetricKey,
  type Series,
} from './metrics';

export interface AggregateInput {
  server: ServerEntry;
  snapshot: Snapshot;
}

export interface ServerSeries {
  id: string;
  name: string;
  shortName: string;
  color: string;
  values: Series;
  average: number | null;
}

/** Union of every server's months, continuous and ascending, so stacked charts
 *  line up even when servers started collecting at different times. */
export function unifiedMonths(inputs: AggregateInput[], from?: string, to?: string): string[] {
  const all = new Set<string>();
  for (const { snapshot } of inputs) {
    for (const record of snapshot.months) all.add(record.month);
  }
  const sorted = [...all].sort();
  const first = from ?? sorted[0];
  const last = to ?? sorted[sorted.length - 1];
  return sorted.filter((month) => month >= first && month <= last);
}

export function seriesByServer(
  inputs: AggregateInput[],
  months: string[],
  key: MetricKey,
): ServerSeries[] {
  return inputs.map(({ server, snapshot }) => {
    const values = series(recordsAt(snapshot.months, months), key);
    return {
      id: server.id,
      name: server.name,
      shortName: server.shortName,
      color: server.color,
      values,
      average: average(values),
    };
  });
}

export function ratioSeriesByServer(
  inputs: AggregateInput[],
  months: string[],
  numerator: MetricKey,
  denominator: MetricKey,
): ServerSeries[] {
  return inputs.map(({ server, snapshot }) => {
    const values = ratioSeries(recordsAt(snapshot.months, months), numerator, denominator);
    return {
      id: server.id,
      name: server.name,
      shortName: server.shortName,
      color: server.color,
      values,
      average: average(values),
    };
  });
}

export interface HeadlineTotal {
  key: MetricKey;
  total: number | null;
  /** Month each server contributed from — differing months get a footnote. */
  contributions: { server: string; month: string; value: number }[];
  missing: string[];
  /** The same servers' values a year before each one's month; null when any
   *  server lacks one, since a partial sum would overstate the change. */
  prior: number | null;
}

/** Sum of each server's newest available value within the range. Servers do not
 *  all report the same latest month, so the total is "as of" mixed months. */
export function headlineTotal(
  inputs: AggregateInput[],
  from: string,
  to: string,
  key: MetricKey,
): HeadlineTotal {
  const contributions: HeadlineTotal['contributions'] = [];
  const missing: string[] = [];
  const priors: (number | null)[] = [];

  for (const { server, snapshot } of inputs) {
    const newest = latest(sliceRange(snapshot.months, from, to), key);
    if (!newest) {
      missing.push(server.shortName);
      continue;
    }
    contributions.push({ server: server.shortName, month: newest.month, value: newest.value });
    const prior = snapshot.months.find((record) => record.month === shiftMonth(newest.month, -12));
    priors.push(prior ? valueAt(prior, key) : null);
  }

  return {
    key,
    total: contributions.length
      ? contributions.reduce((total, contribution) => total + contribution.value, 0)
      : null,
    contributions,
    missing,
    prior: priors.length && priors.every((value) => value !== null)
      ? priors.reduce<number>((total, value) => total + (value ?? 0), 0)
      : null,
  };
}

/** Each month's sum over the servers that reported it; null when none did. */
export function networkSeries(inputs: AggregateInput[], months: string[], key: MetricKey): Series {
  const perServer = seriesByServer(inputs, months, key);
  return months.map((_, i) => {
    const present = perServer.map((s) => s.values[i]).filter((v): v is number => v !== null);
    return present.length ? present.reduce((total, v) => total + v, 0) : null;
  });
}

/** The year-earlier network sum for each month, over exactly the servers that
 *  reported that month; null when any of them lacks last year's value. */
export function networkPriorSeries(inputs: AggregateInput[], months: string[], key: MetricKey): Series {
  const current = seriesByServer(inputs, months, key);
  const prior = seriesByServer(inputs, months.map((month) => shiftMonth(month, -12)), key);
  return months.map((_, i) => {
    const reporting = current.flatMap((s, server) => (s.values[i] !== null ? [server] : []));
    if (!reporting.length || reporting.some((server) => prior[server].values[i] === null)) return null;
    return reporting.reduce((total, server) => total + (prior[server].values[i] ?? 0), 0);
  });
}

/** The year-earlier sum for each month over the servers that report both
 *  that month and the one a year before; null when none does. */
export function networkMatchedPriorSeries(inputs: AggregateInput[], months: string[], key: MetricKey): Series {
  const current = seriesByServer(inputs, months, key);
  const prior = seriesByServer(inputs, months.map((month) => shiftMonth(month, -12)), key);
  return months.map((_, i) => {
    const both = current.flatMap((s, server) =>
      s.values[i] !== null && prior[server].values[i] !== null ? [prior[server].values[i]!] : [],
    );
    return both.length ? both.reduce((total, value) => total + value, 0) : null;
  });
}

export interface StorageTotal {
  bytes: number | null;
  contributions: { server: string; observation: StorageObservation }[];
  missing: string[];
}

/** Each server's storage level standing for a month up to `to`, summed. */
export function storageTotal(inputs: AggregateInput[], to: string): StorageTotal {
  const contributions: StorageTotal['contributions'] = [];
  const missing: string[] = [];
  for (const { server, snapshot } of inputs) {
    const observation = storageForRange(snapshot.storage ?? [], to);
    if (observation?.known_bytes != null) contributions.push({ server: server.shortName, observation });
    else missing.push(server.shortName);
  }
  return {
    bytes: contributions.length
      ? contributions.reduce((total, c) => total + (c.observation.known_bytes ?? 0), 0)
      : null,
    contributions,
    missing,
  };
}

/** Each server's failed-job share per month, by the same rule as its own
 *  page: the gxrdb breakdown summed where present, the legacy share otherwise. */
/** The network's monthly average: each server's mean over the months it
 *  reported, summed, so a server whose newest months are not in yet does not
 *  pull the figure down. Null when no server reported. */
export function networkAverage(inputs: AggregateInput[], months: string[], key: MetricKey): number | null {
  const averages = seriesByServer(inputs, months, key).flatMap((s) => (s.average === null ? [] : [s.average]));
  return averages.length ? averages.reduce((total, value) => total + value, 0) : null;
}

/** Sums of `keys` over every server month that reports all of them, so
 *  figures derived together cover the same months; null when none does. */
function pooledSums(inputs: AggregateInput[], months: string[], keys: MetricKey[]): number[] | null {
  const sums = keys.map(() => 0);
  let any = false;
  for (const { snapshot } of inputs) {
    for (const record of recordsAt(snapshot.months, months)) {
      const values = keys.map((key) => valueAt(record, key));
      if (values.some((value) => value === null)) continue;
      values.forEach((value, i) => (sums[i] += value!));
      any = true;
    }
  }
  return any ? sums : null;
}

/** `key` summed over the months, counting only server months that also report
 *  every key in `alongside` (e.g. the denominator of a share shown with it). */
export function networkTotal(
  inputs: AggregateInput[],
  months: string[],
  key: MetricKey,
  alongside: MetricKey[] = [],
): number | null {
  return pooledSums(inputs, months, [key, ...alongside])?.[0] ?? null;
}

/** `numerator` as a percentage of `denominator`, pooled over every server
 *  month that reports both and every key in `alongside`, so larger servers
 *  weigh in proportion. */
export function pooledShare(
  inputs: AggregateInput[],
  months: string[],
  numerator: MetricKey,
  denominator: MetricKey,
  alongside: MetricKey[] = [],
): number | null {
  const sums = pooledSums(inputs, months, [numerator, denominator, ...alongside]);
  return sums && sums[1] > 0 ? (sums[0] / sums[1]) * 100 : null;
}

/** Engaged users per month across the network, split into returning and new
 *  accounts for servers that report the split; other servers' engaged counts
 *  form an unsplit share. Each series is null in a month nobody contributes. */
export function networkEngagedSplit(
  inputs: AggregateInput[],
  months: string[],
): { returning: Series; new: Series; unsplit: Series } {
  const add = (total: number | null, value: number | null) => (value === null ? total : (total ?? 0) + value);
  const returning: Series = months.map(() => null);
  const fresh: Series = months.map(() => null);
  const unsplit: Series = months.map(() => null);
  for (const { snapshot } of inputs) {
    recordsAt(snapshot.months, months).forEach((record, i) => {
      const newUsers = valueAt(record, 'engaged_new');
      if (newUsers !== null) {
        fresh[i] = add(fresh[i], newUsers);
        returning[i] = add(returning[i], valueAt(record, 'engaged_returning'));
      } else {
        unsplit[i] = add(unsplit[i], valueAt(record, 'engaged'));
      }
    });
  }
  return { returning, new: fresh, unsplit };
}

/** `key` summed over the servers that report it in `month`. */
export function networkValueAt(inputs: AggregateInput[], month: string, key: MetricKey): number | null {
  return networkSeries(inputs, [month], key)[0];
}

/** Change in `key` from a year before `month`, over only the servers that
 *  report both months, so a newly reporting server does not read as growth. */
export function networkYearChange(inputs: AggregateInput[], month: string, key: MetricKey): number | null {
  const prior = shiftMonth(month, -12);
  const both = inputs.filter(
    ({ snapshot }) =>
      valueAt(recordsAt(snapshot.months, [month])[0], key) !== null &&
      valueAt(recordsAt(snapshot.months, [prior])[0], key) !== null,
  );
  if (!both.length) return null;
  const now = networkValueAt(both, month, key)!;
  const before = networkValueAt(both, prior, key)!;
  return before === 0 ? null : ((now - before) / before) * 100;
}

/** 12-month retention pooled over servers: accounts active in the 12 months
 *  to a year before `month` that were active again in the 12 months to it,
 *  over the servers that report both counts. Site accounts, not people. */
export function networkRetention(
  inputs: AggregateInput[],
  month: string,
): { share: number; retained: number; base: number } | null {
  let retained = 0;
  let base = 0;
  for (const { snapshot } of inputs) {
    const back = valueAt(recordsAt(snapshot.months, [month])[0], 'retained_12m');
    const before = valueAt(recordsAt(snapshot.months, [shiftMonth(month, -12)])[0], 'engaged_12m');
    if (back === null || before === null) continue;
    retained += back;
    base += before;
  }
  return base > 0 ? { share: (retained / base) * 100, retained, base } : null;
}

export function mixedMonths(total: HeadlineTotal): boolean {
  const months = new Set(total.contributions.map((contribution) => contribution.month));
  return months.size > 1;
}
