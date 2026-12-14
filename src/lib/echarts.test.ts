import { describe, expect, it } from 'vitest';
import { axisTooltip, PRIOR_YEAR_SERIES, type TooltipParam } from './echarts';
import { integer, percent } from './format';

function param(seriesName: string, value: number | null, dataIndex = 0): TooltipParam {
  return {
    axisValue: '2026-06',
    dataIndex,
    marker: `<span data-series="${seriesName}"></span>`,
    seriesName,
    value,
  };
}

/** The formatter returns an HTML string; strip tags to assert on what a reader
 *  actually sees. */
function text(html: string): string {
  return html.replace(/<[^>]*>/g, '|').replace(/\|+/g, '|');
}

describe('axisTooltip', () => {
  it('lists every series value under the month heading', () => {
    const html = axisTooltip(integer).formatter([param('US', 483799), param('EU', 120500)]);
    expect(text(html)).toBe('|Jun 2026|US|483,799|EU|120,500|');
  });

  it('drops series that have no data for the month', () => {
    const html = axisTooltip(integer).formatter([
      param('US', 483799),
      param('EU', null),
      param('BE', 1200),
    ]);
    expect(text(html)).not.toContain('EU');
    expect(text(html)).toContain('BE');
  });

  it('says so when the whole month is empty rather than rendering blank', () => {
    const html = axisTooltip(integer).formatter([param('US', null), param('EU', null)]);
    expect(text(html)).toBe('|Jun 2026|No data|');
  });

  it('adds a total row for stacked charts', () => {
    const html = axisTooltip(integer, { showTotal: true }).formatter([
      param('US', 100),
      param('EU', 25),
    ]);
    expect(text(html)).toContain('Total|125');
  });

  it('leaves lines drawn over stacked bars out of the total', () => {
    const html = axisTooltip(integer, { showTotal: true, totalSeries: ['US', 'EU'] }).formatter([
      param('US', 100),
      param('EU', 25),
      param('12-month trend', 120),
    ]);
    expect(text(html)).toContain('Total|125');
  });

  it('adds a compared total row for a stacked group', () => {
    const html = axisTooltip(integer, {
      groupTotals: [{ name: 'Engaged users', series: ['New', 'Returning'] }],
      comparison: { offsetMonths: -12, bySeries: { 'Engaged users': [100] } },
    }).formatter([param('Registrations', 50), param('New', 20), param('Returning', 90)]);
    expect(text(html)).toContain('Engaged users|110|vs Jun 2025: 100 ▲ +10%');
  });

  it('groups rows under section titles, with the total right after its parts', () => {
    const html = axisTooltip(integer, {
      sections: [
        { title: 'Registrations', series: ['Registrations', 'Registrations trend'] },
        {
          title: 'Engaged users',
          series: ['Returning', 'New', 'Engaged trend'],
          total: { name: 'All engaged users', of: ['Returning', 'New'] },
        },
      ],
    }).formatter([
      param('Registrations', 50),
      param('Returning', 90),
      param('New', 20),
      param('Registrations trend', 45),
      param('Engaged trend', 100),
      param('Other', 1),
    ]);
    expect(text(html)).toBe(
      '|Jun 2026|Registrations|Registrations|50|Registrations trend|45|Engaged users|Returning|90|New|20|All engaged users|110|Engaged trend|100|Other|1|',
    );
  });

  it('draws the given marker shape in the series colour', () => {
    const html = axisTooltip(integer, { markers: { New: 'diamond' } }).formatter([
      { ...param('New', 20), color: '#f4761f' },
      param('Returning', 90),
    ]);
    expect(html).toContain('rotate(45deg)');
    expect(html).toContain('#f4761f');
    expect(html).toContain('data-series="Returning"');
  });

  it('omits the total when only one series has data, since it would repeat it', () => {
    const html = axisTooltip(integer, { showTotal: true }).formatter([
      param('US', 100),
      param('EU', null),
    ]);
    expect(text(html)).not.toContain('Total');
  });

  it('formats percentage charts as percentages', () => {
    const html = axisTooltip(percent).formatter([param('US', 12.34)]);
    expect(text(html)).toContain('12%');
  });

  it('survives an empty params array', () => {
    expect(axisTooltip(integer).formatter([])).toBe('');
  });
});

describe('axisTooltip year-over-year comparison', () => {
  const comparison = { offsetMonths: -12, bySeries: { US: [4724, 3990] } };

  it('names the compared month and shows its value and change', () => {
    const html = axisTooltip(integer, { comparison }).formatter([param('US', 4771)]);
    expect(text(html)).toContain('vs Jun 2025: 4,724');
    expect(text(html)).toContain('+1.0%');
  });

  it('marks a decline without implying it is bad', () => {
    const html = axisTooltip(integer, { comparison }).formatter([param('US', 4000)]);
    expect(text(html)).toContain('−15%');
    expect(html).toContain('▼');
    expect(html).not.toMatch(/color:\s*(red|green|#[0-9a-f]*(00ff00|ff0000))/i);
  });

  it('reads the comparison at the hovered month, not the first one', () => {
    const html = axisTooltip(integer, { comparison }).formatter([param('US', 4000, 1)]);
    expect(text(html)).toContain('3,990');
  });

  it('omits the line for a series with no prior-year data', () => {
    const html = axisTooltip(integer, {
      comparison: { offsetMonths: -12, bySeries: { US: [null] } },
    }).formatter([param('US', 4771)]);
    expect(text(html)).not.toContain('vs ');
  });

  it('omits the line for a series absent from the comparison entirely', () => {
    const html = axisTooltip(integer, { comparison }).formatter([param('BE', 120)]);
    expect(text(html)).not.toContain('vs ');
  });

  it('leaves the ghost series out of the rows, since the vs line already has it', () => {
    const html = axisTooltip(integer, {
      comparison,
      omitSeries: [PRIOR_YEAR_SERIES],
    }).formatter([param('US', 4771), { ...param(PRIOR_YEAR_SERIES, 4724), dataIndex: 0 }]);
    expect(text(html)).not.toContain(PRIOR_YEAR_SERIES);
    expect(text(html)).toContain('vs Jun 2025: 4,724');
  });

  it('reports no data when every remaining series is omitted', () => {
    const html = axisTooltip(integer, { omitSeries: [PRIOR_YEAR_SERIES] }).formatter([
      param(PRIOR_YEAR_SERIES, 4724),
    ]);
    expect(text(html)).toBe('|Jun 2026|No data|');
  });

  it('skips the percentage when the prior month was zero', () => {
    const html = axisTooltip(integer, {
      comparison: { offsetMonths: -12, bySeries: { US: [0] } },
    }).formatter([param('US', 500)]);
    expect(text(html)).toContain('vs Jun 2025: 0');
    expect(text(html)).not.toContain('%');
  });
});
