import type { ServerEntry, Snapshot, StorageObservation } from './types';
import { shiftMonth } from './format';
import { storageForRange } from './storage';
import {
  average,
  latest,
  outcomeShares,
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
export function failureShareByServer(inputs: AggregateInput[], months: string[]): ServerSeries[] {
  return inputs.map(({ server, snapshot }) => {
    const shares = outcomeShares(recordsAt(snapshot.months, months));
    const values = months.map((_, i) => {
      const parts = [shares.toolError[i], shares.runFailed[i], shares.neverRan[i]];
      if (parts.every((part) => part === null)) return shares.unclassified[i];
      return parts.reduce<number>((total, part) => total + (part ?? 0), 0);
    });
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

export function mixedMonths(total: HeadlineTotal): boolean {
  const months = new Set(total.contributions.map((contribution) => contribution.month));
  return months.size > 1;
}
