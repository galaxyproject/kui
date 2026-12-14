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
