import { describe, expect, it } from 'vitest';
import { rankTools, toolLabel } from './tools';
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
