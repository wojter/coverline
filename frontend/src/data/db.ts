import { get, set, setMany } from 'idb-keyval';
import { emptyDayRow, type Dataset, type DayRow, type Op } from '../domain/types';
import type { Lang } from '../i18n';

export type Theme = 'system' | 'light' | 'dark';

export interface Meta {
  token?: string;
  etag?: string;
  language?: Lang;
  theme?: Theme;
  persisted?: boolean;
  schema?: number;
}

export interface FailedOp {
  op: Op;
  error: string;
}

export interface Stored {
  data: Dataset | undefined;
  outbox: Op[];
  failed: FailedOp[];
  meta: Meta;
}

export async function loadStored(): Promise<Stored> {
  const [data, outbox, failed, meta] = await Promise.all([
    get<Dataset>('data'),
    get<Op[]>('outbox'),
    get<FailedOp[]>('failed'),
    get<Meta>('meta'),
  ]);
  const stored = { data, outbox: outbox ?? [], failed: failed ?? [], meta: meta ?? {} };
  const current = migrateStored(stored);
  if (current !== stored) {
    await setMany([
      ['data', current.data],
      ['outbox', current.outbox],
      ['failed', current.failed],
      ['meta', current.meta],
    ]);
  }
  return current;
}

export const DATA_SCHEMA = 3;

// Brings keys stored by an older app version up to DATA_SCHEMA, offline (architecture 6, D27).
export function migrateStored(stored: Stored): Stored {
  const from = stored.meta.schema ?? 1;
  if (from >= DATA_SCHEMA) return stored;
  const current = from < 2 ? toSchema2(stored) : stored;
  return { ...toSchema3(current), meta: { ...stored.meta, schema: DATA_SCHEMA } };
}

function toSchema2(stored: Stored): Stored {
  return {
    ...stored,
    data: stored.data && {
      ...stored.data,
      days: Object.fromEntries(Object.entries(stored.data.days).map(([date, row]) => [date, dayV2(row)])),
      settings: { ...stored.data.settings, show_chart_notes: stored.data.settings.show_chart_notes ?? true },
    },
    outbox: withoutDayNotes(stored.outbox),
    failed: stored.failed.flatMap((entry) => withoutDayNotes([entry.op]).map((op) => ({ ...entry, op }))),
  };
}

// The `rectal` site was removed; it becomes `other` (D27).
function toSchema3(stored: Stored): Stored {
  const sources = stored.data && Object.fromEntries(Object.entries(stored.data.sources).map(([id, row]) => [id, siteV3(row)]));
  return {
    ...stored,
    data: stored.data && { ...stored.data, sources: sources as unknown as Dataset['sources'] },
    outbox: stored.outbox.map(opV3),
    failed: stored.failed.map((entry) => ({ ...entry, op: opV3(entry.op) })),
  };
}

function siteV3<T extends { site: string }>(row: T): T {
  return row.site === 'rectal' ? { ...row, site: 'other' } : row;
}

function opV3(op: Op): Op {
  if (op.entity !== 'source' || !('set' in op) || op.set.site !== 'rectal') return op;
  return { ...op, set: { ...op.set, site: 'other' } } as Op;
}

function dayV2(row: DayRow): DayRow {
  const day: Record<string, unknown> = { ...emptyDayRow(), ...row };
  delete day.notes;
  return day as unknown as DayRow;
}

function withoutDayNotes(ops: Op[]): Op[] {
  return ops.flatMap((op) => {
    if (op.entity !== 'day' || !('set' in op) || !('notes' in op.set)) return [op];
    const set = { ...op.set };
    delete set.notes;
    return Object.keys(set).length > 0 ? [{ ...op, set }] : [];
  });
}

export function saveQueues(data: Dataset, outbox: Op[]): Promise<void> {
  return setMany([
    ['data', data],
    ['outbox', outbox],
  ]);
}

export function saveFailed(failed: FailedOp[]): Promise<void> {
  return set('failed', failed);
}

export function saveMeta(meta: Meta): Promise<void> {
  return set('meta', meta);
}
