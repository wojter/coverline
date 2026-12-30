import { describe, expect, it } from 'vitest';
import { buildCycles } from './cycles';
import { cycleSummary, cycleTotals, sourceEvaluation } from './stats';
import { cycle, day, makeData, reading } from './__fixtures__/builders';

const A = 'a0000000-0000-4000-8000-000000000001';
const B = 'b0000000-0000-4000-8000-000000000002';

describe('cycleTotals', () => {
  it('has no totals without completed cycles', () => {
    const data = makeData({ cycles: { [A]: cycle('2026-06-01') } });
    expect(cycleTotals(buildCycles(data))).toEqual({ count: 0, average: null, min: null, max: null });
  });

  it('averages the last N cycles when asked', () => {
    const data = makeData({
      cycles: {
        [A]: cycle('2026-06-01', { end_date: '2026-06-28' }),
        [B]: cycle('2026-06-29', { end_date: '2026-07-30' }),
      },
    });
    expect(cycleTotals(buildCycles(data), 1)).toEqual({ count: 1, average: 32, min: 32, max: 32 });
  });
});

describe('cycleSummary', () => {
  it('gives the cervix peak as a cycle day and its +3', () => {
    const data = makeData({
      cycles: { [A]: cycle('2026-06-01') },
      days: { '2026-06-14': day({ mark_cervix: 'P' }), '2026-06-13': day({ mark_mucus: 'P' }) },
    });
    const cycles = buildCycles(data);
    expect(cycleSummary(data, cycles, cycles[0], '2026-06-20')).toMatchObject({
      mucusPeakCycleDay: 13,
      cervixPeak: '2026-06-14',
      cervixPeakCycleDay: 14,
      cervixPeakPlus3: '2026-06-17',
    });
  });
});

describe('sourceEvaluation', () => {
  it('counts an excluded reading as a day with a reading', () => {
    const data = makeData({
      cycles: { [A]: cycle('2026-06-01', { end_date: '2026-06-04' }) },
      temps: {
        '2026-06-01/1': reading(3650),
        '2026-06-02/1': reading(3650, { excluded: true }),
      },
    });
    expect(sourceEvaluation(data, buildCycles(data), '1')).toMatchObject({
      daysWithReading: 2,
      excludedReadings: 1,
      missingDays: 2,
      completedCycles: 1,
    });
  });
});
