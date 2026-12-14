import { describe, expect, it } from 'vitest';
import { bytes, dayLabel, shiftMonth, signedPercent, monthSpanNumeric } from './format';

describe('bytes', () => {
  it('uses binary units', () => {
    expect(bytes(6180930438729778)).toBe('5.49 PiB');
    expect(bytes(1024 ** 4 * 1.5)).toBe('1.50 TiB');
    expect(bytes(512)).toBe('512 bytes');
    expect(bytes(null)).toBe('—');
  });
});

describe('dayLabel', () => {
  it('reads the UTC date', () => {
    expect(dayLabel('2026-12-11T19:34:26Z')).toBe('Dec 11, 2026');
  });
});

describe('shiftMonth', () => {
  it('steps back a year', () => {
    expect(shiftMonth('2026-06', -12)).toBe('2025-06');
  });

  it('crosses the year boundary in both directions', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2025-12', 1)).toBe('2026-01');
  });

  it('keeps January and December intact rather than sliding by one', () => {
    expect(shiftMonth('2026-01', -12)).toBe('2025-01');
    expect(shiftMonth('2026-12', -12)).toBe('2025-12');
  });

  it('handles multi-year offsets', () => {
    expect(shiftMonth('2026-03', -24)).toBe('2024-03');
  });
});

describe('signedPercent', () => {
  it('carries the direction', () => {
    expect(signedPercent(1.04)).toBe('+1.0%');
    expect(signedPercent(-15.25)).toBe('−15%');
    expect(signedPercent(9.96)).toBe('+10%');
    expect(signedPercent(2179.8)).toBe('+2,180%');
    expect(signedPercent(0)).toBe('0.0%');
  });

  it('is an em dash when there is nothing to compare', () => {
    expect(signedPercent(null)).toBe('—');
    expect(signedPercent(Number.POSITIVE_INFINITY)).toBe('—');
  });
});

describe('monthSpanNumeric', () => {
  it('writes months as month/two-digit year', () => {
    expect(monthSpanNumeric('2026-09', '2026-11')).toBe('9/26–11/26');
    expect(monthSpanNumeric('2017-12', '2026-11')).toBe('12/17–11/26');
    expect(monthSpanNumeric('2026-11', '2026-11')).toBe('11/26');
  });
});
