import { applyOp } from '../../frontend/src/data/apply';
import type {
  CycleRow,
  Dataset,
  DayRow,
  Entity,
  Op,
  Settings,
  SourceId,
  SourceRow,
  TempRow,
} from '../../frontend/src/domain/types';
import { migrate, randomVersion, utcNow, type SqlAdapter } from './schema';

const BOOL_FIELDS = new Set(['mucus_atypical', 'excluded', 'excluded_from_stats', 'prev_cycle_rise']);
const JSON_FIELDS = new Set(['mucus_features', 'symptoms', 'intercourse', 'disturbances']);

interface TableSpec {
  name: string;
  keyCols: readonly string[];
}

const TABLES: Record<Exclude<Entity, 'setting'>, TableSpec> = {
  day: { name: 'days', keyCols: ['date'] },
  temp: { name: 'temps', keyCols: ['date', 'source_id'] },
  cycle: { name: 'cycles', keyCols: ['id'] },
  source: { name: 'sources', keyCols: ['id'] },
};

export interface HistoryEntry {
  id: number;
  entity: string;
  key: string;
  snapshot: unknown;
  device: string;
  changed_at: string;
}

export interface ExportPayload extends Dataset {
  history: HistoryEntry[];
}

export interface BatchResult {
  version: string;
  applied: number;
  rejected: Array<{ index: number; error: string }>;
}

export interface ImportSummary {
  sources: number;
  cycles: number;
  days: number;
  temps: number;
  history: number;
}

export type ImportResult =
  | { ok: true; summary: ImportSummary }
  | { ok: false; status: 409 | 422; detail: string };

export class Store {
  constructor(private readonly sql: SqlAdapter) {
    migrate(sql);
  }

  health(): boolean {
    const row = this.sql.exec('SELECT 1 AS ok')[0];
    return row?.ok === 1;
  }

  dataVersion(): string {
    const row = this.sql.exec("SELECT value FROM meta WHERE key = 'data_version'")[0];
    return String(row.value);
  }

  readDataset(): Dataset {
    const sources = Object.fromEntries(
      this.sql.exec('SELECT * FROM sources').map((r) => [String(r.id), toWire(r, ['id'])]),
    ) as unknown as Record<SourceId, SourceRow>;
    const cycles = Object.fromEntries(
      this.sql.exec('SELECT * FROM cycles').map((r) => [String(r.id), toWire(r, ['id'])]),
    ) as unknown as Record<string, CycleRow>;
    const days = Object.fromEntries(
      this.sql.exec('SELECT * FROM days').map((r) => [String(r.date), toWire(r, ['date'])]),
    ) as unknown as Record<string, DayRow>;
    const temps = Object.fromEntries(
      this.sql
        .exec('SELECT * FROM temps')
        .map((r) => [`${r.date}/${r.source_id}`, toWire(r, ['date', 'source_id'])]),
    ) as unknown as Record<string, TempRow>;
    const settings = Object.fromEntries(
      this.sql.exec('SELECT * FROM settings').map((r) => [String(r.key), JSON.parse(String(r.value))]),
    ) as unknown as Settings;

    return { version: this.dataVersion(), sources, cycles, days, temps, settings };
  }

  runBatch(ops: unknown[], device: string): BatchResult {
    let applied = 0;
    const rejected: Array<{ index: number; error: string }> = [];

    const version = this.sql.transactionSync(() => {
      let data = this.readDataset();
      for (let index = 0; index < ops.length; index++) {
        const raw = ops[index];
        const result = applyOp(data, raw);
        if (result.rejected !== undefined) {
          rejected.push({ index, error: result.rejected });
          continue;
        }
        const op = raw as Op;
        this.persistOp(op, data, result.data, device);
        data = result.data;
        applied++;
      }
      if (applied > 0) {
        const nextVersion = randomVersion();
        this.sql.exec("UPDATE meta SET value = ? WHERE key = 'data_version'", nextVersion);
        return nextVersion;
      }
      return data.version;
    });

    return { version, applied, rejected };
  }

  readExport(): ExportPayload {
    const history: HistoryEntry[] = this.sql.exec('SELECT * FROM history ORDER BY id').map((r) => ({
      id: Number(r.id),
      entity: String(r.entity),
      key: String(r.key),
      snapshot: JSON.parse(String(r.snapshot)),
      device: String(r.device),
      changed_at: String(r.changed_at),
    }));
    return { ...this.readDataset(), history };
  }

  importSnapshot(raw: unknown): ImportResult {
    const parsed = parseExportPayload(raw);
    if (!parsed.ok) return parsed;
    const payload = parsed.payload;
    const now = utcNow();

    try {
      const summary = this.sql.transactionSync(() => {
        for (const table of ['cycles', 'days', 'temps', 'history']) {
          const count = Number(this.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`)[0].n);
          if (count > 0) throw new ConflictSignal();
        }

        for (const id of ['1', '2'] as const) {
          const source = payload.sources[id];
          if (!source) throw new InvalidPayloadSignal(`sources.${id}: missing`);
          // A schema 1 or 2 export may still hold the removed `rectal` site (D27).
          const row: Record<string, unknown> = { ...source };
          if (row.site === 'rectal') row.site = 'other';
          this.upsertRow(TABLES.source, { id: Number(id) }, row, now);
        }

        for (const [key, value] of Object.entries(payload.settings)) {
          this.sql.exec(
            'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
            key,
            JSON.stringify(value),
          );
        }

        for (const [id, row] of Object.entries(payload.cycles)) {
          this.upsertRow(TABLES.cycle, { id }, row as unknown as Record<string, unknown>, now);
        }
        for (const [date, row] of Object.entries(payload.days)) {
          // A schema 1 export still has day notes, which no longer exist (D27).
          const day: Record<string, unknown> = { ...row };
          delete day.notes;
          this.upsertRow(TABLES.day, { date }, day, now);
        }
        for (const [key, row] of Object.entries(payload.temps)) {
          this.upsertRow(TABLES.temp, keyValues('temp', key), row as unknown as Record<string, unknown>, now);
        }
        for (const entry of payload.history) {
          this.sql.exec(
            'INSERT INTO history (id, entity, key, snapshot, device, changed_at) VALUES (?, ?, ?, ?, ?, ?)',
            entry.id,
            entry.entity,
            entry.key,
            JSON.stringify(entry.snapshot),
            entry.device,
            entry.changed_at,
          );
        }

        this.sql.exec("UPDATE meta SET value = ? WHERE key = 'data_version'", payload.version || randomVersion());

        return {
          sources: 2,
          cycles: Object.keys(payload.cycles).length,
          days: Object.keys(payload.days).length,
          temps: Object.keys(payload.temps).length,
          history: payload.history.length,
        };
      });
      return { ok: true, summary };
    } catch (err) {
      if (err instanceof ConflictSignal) return { ok: false, status: 409, detail: 'database is not empty' };
      if (err instanceof InvalidPayloadSignal) return { ok: false, status: 422, detail: err.message };
      return { ok: false, status: 422, detail: 'invalid import payload' };
    }
  }

  private persistOp(op: Op, before: Dataset, after: Dataset, device: string): void {
    const now = utcNow();
    if (op.entity === 'setting') {
      const oldVal = (before.settings as unknown as Record<string, unknown>)[op.key];
      if (oldVal !== undefined) this.snapshot('setting', op.key, oldVal, device, now);
      const nextVal = (after.settings as unknown as Record<string, unknown>)[op.key];
      this.sql.exec(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        op.key,
        JSON.stringify(nextVal),
      );
      return;
    }

    const table = TABLES[op.entity];
    const where = keyValues(op.entity, op.key);
    const oldRow = getEntityRow(before, op.entity, op.key);

    if ('delete' in op && op.delete) {
      if (oldRow !== undefined) {
        this.snapshot(op.entity, op.key, oldRow, device, now);
        const cond = Object.keys(where)
          .map((c) => `${c} = ?`)
          .join(' AND ');
        this.sql.exec(`DELETE FROM ${table.name} WHERE ${cond}`, ...Object.values(where));
      }
      return;
    }

    if (oldRow !== undefined) this.snapshot(op.entity, op.key, oldRow, device, now);
    const nextRow = getEntityRow(after, op.entity, op.key)!;
    this.upsertRow(table, where, nextRow, now);
  }

  private upsertRow(
    table: TableSpec,
    where: Record<string, unknown>,
    row: Record<string, unknown>,
    now: string,
  ): void {
    const entries: Array<[string, unknown]> = [
      ...Object.entries(where),
      ...Object.entries(row).map(([k, v]): [string, unknown] => [k, toDb(k, v)]),
      ['updated_at', now],
    ];
    const cols = entries.map(([c]) => c);
    const placeholders = cols.map(() => '?').join(', ');
    const updates = cols
      .filter((c) => !table.keyCols.includes(c))
      .map((c) => `${c} = excluded.${c}`)
      .join(', ');
    this.sql.exec(
      `INSERT INTO ${table.name} (${cols.join(', ')}) VALUES (${placeholders}) ` +
        `ON CONFLICT (${table.keyCols.join(', ')}) DO UPDATE SET ${updates}`,
      ...entries.map(([, v]) => v),
    );
  }

  private snapshot(entity: Entity, key: string, old: unknown, device: string, now: string): void {
    this.sql.exec(
      'INSERT INTO history (entity, key, snapshot, device, changed_at) VALUES (?, ?, ?, ?, ?)',
      entity,
      key,
      JSON.stringify(old),
      device,
      now,
    );
  }
}

function getEntityRow(
  data: Dataset,
  entity: Exclude<Entity, 'setting'>,
  key: string,
): Record<string, unknown> | undefined {
  const map =
    entity === 'day'
      ? data.days
      : entity === 'temp'
        ? data.temps
        : entity === 'cycle'
          ? data.cycles
          : data.sources;
  return (map as unknown as Record<string, Record<string, unknown> | undefined>)[key];
}

function keyValues(entity: Exclude<Entity, 'setting'>, key: string): Record<string, unknown> {
  if (entity === 'day') return { date: key };
  if (entity === 'cycle') return { id: key };
  if (entity === 'source') return { id: Number(key) };
  const [date, source] = key.split('/');
  return { date, source_id: Number(source) };
}

function toWire(row: Record<string, unknown>, keyCols: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === 'updated_at' || keyCols.includes(k)) continue;
    out[k] = fromDb(k, v);
  }
  return out;
}

function fromDb(name: string, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (BOOL_FIELDS.has(name)) return Boolean(value);
  if (JSON_FIELDS.has(name)) return JSON.parse(String(value));
  return value;
}

function toDb(name: string, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (BOOL_FIELDS.has(name)) return value ? 1 : 0;
  if (JSON_FIELDS.has(name)) return JSON.stringify(value);
  return value;
}

class ConflictSignal extends Error {}
class InvalidPayloadSignal extends Error {}

function parseExportPayload(
  raw: unknown,
): { ok: true; payload: ExportPayload } | { ok: false; status: 422; detail: string } {
  if (!isObj(raw)) return { ok: false, status: 422, detail: 'body must be an object' };
  if (
    typeof raw.version !== 'string' ||
    !isObj(raw.sources) ||
    !isObj(raw.cycles) ||
    !isObj(raw.days) ||
    !isObj(raw.temps) ||
    !isObj(raw.settings) ||
    !Array.isArray(raw.history)
  ) {
    return { ok: false, status: 422, detail: 'invalid export payload' };
  }
  for (const h of raw.history) {
    if (
      !isObj(h) ||
      typeof h.id !== 'number' ||
      !Number.isInteger(h.id) ||
      typeof h.entity !== 'string' ||
      typeof h.key !== 'string' ||
      typeof h.device !== 'string' ||
      typeof h.changed_at !== 'string'
    ) {
      return { ok: false, status: 422, detail: 'invalid history entry' };
    }
  }
  return { ok: true, payload: raw as unknown as ExportPayload };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
