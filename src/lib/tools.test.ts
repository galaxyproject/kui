import { describe, expect, it } from 'vitest';
import { rankTools, toolLabel, searchListed, climbers, computeHeavy, previousToolPeriod, rankMovement, distinctToolsSeries } from './tools';
import type { ToolCounts } from './types';

const FASTQC = 'toolshed.g2.bx.psu.edu/repos/devteam/fastqc/fastqc';
const BOWTIE = 'toolshed.g2.bx.psu.edu/repos/devteam/bowtie2/bowtie2';

const site: ToolCounts = {
  months: ['2026-01', '2026-02', '2026-03'],
  entries: [
    { id: FASTQC, jobs: [10, 20, 30], core_hours: [1, 2, 3] },
    { id: BOWTIE, jobs: [5, 5, 5], core_hours: [50, null, 50] },
    { id: 'cat1', jobs: [0, 0, 7], core_hours: [0, 0, null] },
  ],
};

describe('toolLabel', () => {
  it('splits Toolshed IDs and keeps built-in IDs whole', () => {
    expect(toolLabel(FASTQC)).toEqual({ name: 'fastqc', repository: 'devteam/fastqc' });
    expect(toolLabel('cat1')).toEqual({ name: 'cat1', repository: null });
  });
});

describe('rankTools', () => {
  it('ranks over the selected months only', () => {
    expect(rankTools([site], '2026-01', '2026-02', 'jobs').map((t) => [t.name, t.jobs])).toEqual([
      ['fastqc', 30],
      ['bowtie2', 10],
    ]);
  });

  it('ranks by core-hours, skipping months without metrics and keeping null totals last', () => {
    const ranked = rankTools([site], '2026-01', '2026-03', 'coreHours');
    expect(ranked.map((t) => [t.name, t.coreHours])).toEqual([
      ['bowtie2', 100],
      ['fastqc', 6],
      ['cat1', null],
    ]);
  });

  it('combines servers by tool before truncating', () => {
    const other: ToolCounts = { months: ['2026-03'], entries: [{ id: BOWTIE, jobs: [40], core_hours: [4] }] };
    const ranked = rankTools([site, other], '2026-03', '2026-03', 'jobs', 1);
    expect(ranked.map((t) => [t.name, t.jobs])).toEqual([['bowtie2', 45]]);
  });
});

describe('searchListed', () => {
  const tool = (id: string) => ({ id, ...toolLabel(id), jobs: 1, coreHours: null });
  const listed = [
    tool('toolshed.g2.bx.psu.edu/repos/devteam/fastqc/fastqc'),
    tool('Cut1'),
    tool('toolshed.g2.bx.psu.edu/repos/iuc/multiqc/multiqc'),
  ];

  it('matches name, repository or ID case-insensitively and keeps each rank', () => {
    expect(searchListed(listed, 'QC').map(({ tool, rank }) => [tool.name, rank])).toEqual([['fastqc', 1], ['multiqc', 3]]);
    expect(searchListed(listed, 'iuc multi').map(({ rank }) => rank)).toEqual([3]);
  });

  it('lists everything for an empty query and nothing for a miss', () => {
    expect(searchListed(listed, '  ')).toHaveLength(3);
    expect(searchListed(listed, 'bowtie')).toEqual([]);
  });
});

describe('rank movement and highlights', () => {
  const tool = (id: string, jobs: number, coreHours: number | null = null) => ({ id, ...toolLabel(id), jobs, coreHours });
  const listed = [tool('a', 100, 10), tool('b', 80, 480), tool('c', 50, 5), tool('d', 40, 200)];
  const previous = [tool('b', 90), tool('a', 70), tool('x', 60), tool('d', 10)];

  it('moves each listed tool against its previous rank, new when it did not run', () => {
    const movement = rankMovement(listed, previous);
    expect(movement.get('a')).toEqual({ kind: 'up', places: 1, was: 2 });
    expect(movement.get('b')).toEqual({ kind: 'down', places: 1, was: 1 });
    expect(movement.get('c')).toEqual({ kind: 'new' });
    expect(climbers(listed, movement).map(({ tool, places }) => [tool.id, places])).toEqual([['a', 1]]);
    // a climbed from #2, outside a previous top 1, so it does not count.
    expect(climbers(listed, movement, 5, 1)).toEqual([]);
  });

  it('ranks compute-heavy tools by core-hours per job', () => {
    expect(computeHeavy(listed, 2).map(({ tool, perJob }) => [tool.id, perJob])).toEqual([['b', 6], ['d', 5]]);
  });

  it('finds the previous period only when tool data covers all of it', () => {
    const source = { months: ['2026-01', '2026-02', '2026-03', '2026-04'], entries: [] };
    expect(previousToolPeriod([source], '2026-03', '2026-04')).toEqual({ from: '2026-01', to: '2026-02' });
    expect(previousToolPeriod([source], '2026-02', '2026-04')).toBeNull();
  });
});

describe('distinctToolsSeries', () => {
  const counted: ToolCounts = { months: ['2026-01', '2026-02'], distinct_tools: [40, 45], entries: [] };

  it('lines the counts up with the range, null where not collected', () => {
    expect(distinctToolsSeries([counted], '2025-12', '2026-02')).toEqual({
      months: ['2025-12', '2026-01', '2026-02'],
      values: [null, 40, 45],
    });
  });

  it('does not add counts from several servers, whose tools overlap', () => {
    expect(distinctToolsSeries([counted, counted], '2026-01', '2026-02').values).toEqual([null, null]);
  });

  it('ignores sources fetched before the counts existed', () => {
    const uncounted: ToolCounts = { months: ['2026-01'], entries: [] };
    expect(distinctToolsSeries([counted, uncounted], '2026-01', '2026-01').values).toEqual([40]);
  });
});
