import { describe, expect, it } from 'vitest';
import { emptyDayRow, seedDataset, type Dataset, type Op } from '../domain/types';
import { DATA_SCHEMA, migrateStored } from './db';

describe('migrateStored', () => {
  it('brings schema 1 data, outbox and failed ops to schema 2 without the network', () => {
    const v1 = seedDataset() as unknown as Record<string, unknown>;
    const { show_chart_notes: _, ...settings } = seedDataset().settings;
    const oldDay = { ...emptyDayRow(), bleeding: 'bleeding', notes: '7:10' } as Record<string, unknown>;
    delete oldDay.cervix_position;
    delete oldDay.cervix_opening;
    delete oldDay.cervix_firmness;
    delete oldDay.mark_cervix;
    const data = { ...v1, settings, days: { '2026-11-18': oldDay } } as unknown as Dataset;
    const outbox: Op[] = [
      { entity: 'day', key: '2026-11-18', set: { notes: 'x' } },
      { entity: 'day', key: '2026-11-18', set: { notes: 'x', bleeding: null } },
      { entity: 'cycle', key: 'c', set: { notes: 'kept' } },
    ];
    const failed = [{ op: { entity: 'day', key: '2026-11-18', set: { notes: 'y' } } as Op, error: 'e' }];

    const result = migrateStored({ data, outbox, failed, meta: { token: 't' } });

    expect(result.data?.days['2026-11-18']).toEqual({ ...emptyDayRow(), bleeding: 'bleeding' });
    expect(result.data?.settings.show_chart_notes).toBe(true);
    expect(result.outbox).toEqual([
      { entity: 'day', key: '2026-11-18', set: { bleeding: null } },
      { entity: 'cycle', key: 'c', set: { notes: 'kept' } },
    ]);
    expect(result.failed).toEqual([]);
    expect(result.meta).toEqual({ token: 't', schema: DATA_SCHEMA });
  });

  it('turns the removed rectal site into other in data, outbox and failed ops (schema 2 to 3)', () => {
    const data = seedDataset();
    (data.sources['1'] as { site: string }).site = 'rectal';
    const outbox: Op[] = [
      { entity: 'source', key: '1', set: { site: 'rectal', range_min: 3550 } },
      { entity: 'source', key: '2', set: { site: 'finger' } },
      { entity: 'source', key: '2', set: { name: 'x' } },
    ];
    const failed = [{ op: { entity: 'source', key: '1', set: { site: 'rectal' } } as Op, error: 'e' }];

    const result = migrateStored({ data, outbox, failed, meta: { schema: 2 } });

    expect(result.data?.sources['1'].site).toBe('other');
    expect(result.data?.sources['2'].site).toBe('oral');
    expect(result.outbox).toEqual([
      { entity: 'source', key: '1', set: { site: 'other', range_min: 3550 } },
      { entity: 'source', key: '2', set: { site: 'finger' } },
      { entity: 'source', key: '2', set: { name: 'x' } },
    ]);
    expect(result.failed[0].op).toEqual({ entity: 'source', key: '1', set: { site: 'other' } });
    expect(result.meta.schema).toBe(DATA_SCHEMA);
  });

  it('leaves current data untouched', () => {
    const stored = { data: seedDataset(), outbox: [], failed: [], meta: { schema: DATA_SCHEMA } };
    expect(migrateStored(stored)).toBe(stored);
  });
});
