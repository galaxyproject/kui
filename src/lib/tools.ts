import { shiftMonth } from './format';
import type { ToolCounts } from './types';

export type ToolOrder = 'jobs' | 'coreHours';

export interface RankedTool {
  id: string;
  name: string;
  /** Toolshed owner/repository, or null for tools shipped with Galaxy. */
  repository: string | null;
  jobs: number;
  /** Null when none of the tool's jobs in range reported runtime and slots. */
  coreHours: number | null;
}

const TOOLSHED = /\/repos\/([^/]+)\/([^/]+)\/([^/]+)$/;

export function toolLabel(id: string): { name: string; repository: string | null } {
  const match = TOOLSHED.exec(id);
  return match ? { name: match[3], repository: `${match[1]}/${match[2]}` } : { name: id, repository: null };
}

/** Ranks tools over the selected months, combining sources (servers) by tool
 *  identity before truncating. */
export function rankTools(
  sources: ToolCounts[],
  from: string,
  to: string,
  order: ToolOrder,
  limit = 100,
): RankedTool[] {
  const totals = new Map<string, { jobs: number; coreHours: number | null }>();
  for (const source of sources) {
    const indexes = source.months
      .map((month, index) => (month >= from && month <= to ? index : -1))
      .filter((index) => index >= 0);
    if (indexes.length === 0) continue;
    for (const entry of source.entries) {
      const total = totals.get(entry.id) ?? { jobs: 0, coreHours: null };
      for (const index of indexes) {
        const jobs = entry.jobs[index];
        const hours = entry.core_hours[index];
        total.jobs += jobs;
        // Months the tool did not run say nothing about its core-hours.
        if (jobs > 0 && hours !== null) total.coreHours = (total.coreHours ?? 0) + hours;
      }
      totals.set(entry.id, total);
    }
  }
  const key = (tool: { jobs: number; coreHours: number | null }) =>
    order === 'jobs' ? tool.jobs : (tool.coreHours ?? -1);
  return [...totals.entries()]
    .filter(([, total]) => total.jobs > 0)
    .sort(([idA, a], [idB, b]) => key(b) - key(a) || idA.localeCompare(idB))
    .slice(0, limit)
    .map(([id, total]) => ({ id, ...toolLabel(id), ...total }));
}

/** The listed tools matching every word of `query` in their name, repository
 *  or full ID, each with its rank in the full list. */
export function searchListed(ranked: RankedTool[], query: string): { tool: RankedTool; rank: number }[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return ranked
    .map((tool, index) => ({ tool, rank: index + 1 }))
    .filter(({ tool }) => {
      const text = `${tool.name} ${tool.repository ?? ''} ${tool.id}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
}

/** The equally long months just before `from`–`to`, when every one of them
 *  has tool data in some source; null otherwise, since a part-covered period
 *  would make tools look new or fallen. */
export function previousToolPeriod(sources: ToolCounts[], from: string, to: string): { from: string; to: string } | null {
  const covered = new Set(sources.flatMap((source) => source.months));
  const months: string[] = [];
  for (let month = from; month <= to; month = shiftMonth(month, 1)) months.push(month);
  const prior = months.map((month) => shiftMonth(month, -months.length));
  return prior.every((month) => covered.has(month)) ? { from: prior[0], to: prior[prior.length - 1] } : null;
}

export type Movement = { kind: 'up' | 'down' | 'same'; places: number; was: number } | { kind: 'new' };

/** Each listed tool's move against its rank over the previous period, where
 *  'new' means it ran no jobs then. */
export function rankMovement(listed: RankedTool[], previous: RankedTool[]): Map<string, Movement> {
  const was = new Map(previous.map((tool, index) => [tool.id, index + 1]));
  return new Map(
    listed.map((tool, index): [string, Movement] => {
      const before = was.get(tool.id);
      if (before === undefined) return [tool.id, { kind: 'new' }];
      const places = before - (index + 1);
      return [tool.id, { kind: places > 0 ? 'up' : places < 0 ? 'down' : 'same', places: Math.abs(places), was: before }];
    }),
  );
}

/** The listed tools that gained the most places, ties by the higher rank.
 *  Only tools already in the previous top `within` count, so a one-off surge
 *  from the long tail does not crowd out movement within the list. */
export function climbers(listed: RankedTool[], movement: Map<string, Movement>, count = 5, within = 100) {
  return listed
    .map((tool, index) => ({ tool, rank: index + 1, movement: movement.get(tool.id) }))
    .flatMap(({ tool, rank, movement }) =>
      movement?.kind === 'up' && movement.was <= within ? [{ tool, rank, places: movement.places, was: movement.was }] : [],
    )
    .sort((a, b) => b.places - a.places || a.rank - b.rank)
    .slice(0, count);
}

/** The listed tools with the most allocated core-hours per job. */
export function computeHeavy(listed: RankedTool[], count = 5) {
  return listed
    .flatMap((tool) => (tool.coreHours !== null && tool.jobs > 0 ? [{ tool, perJob: tool.coreHours / tool.jobs }] : []))
    .sort((a, b) => b.perJob - a.perJob)
    .slice(0, count);
}

/** Distinct tools run in each month of `from`–`to`, null where uncollected.
 *  Null throughout unless exactly one source has the counts: tools run on
 *  several servers overlap, so their counts cannot be added. */
export function distinctToolsSeries(sources: ToolCounts[], from: string, to: string): {
  months: string[];
  values: (number | null)[];
} {
  const counted = sources.filter((source) => source.distinct_tools);
  const months: string[] = [];
  for (let month = from; month <= to; month = shiftMonth(month, 1)) months.push(month);
  const only = counted.length === 1 ? counted[0] : null;
  return {
    months,
    values: months.map((month) => {
      const index = only ? only.months.indexOf(month) : -1;
      return index === -1 ? null : only!.distinct_tools![index];
    }),
  };
}
