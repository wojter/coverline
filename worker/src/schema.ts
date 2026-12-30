import { seedDataset } from '../../frontend/src/domain/types';

export interface SqlAdapter {
  exec(query: string, ...bindings: unknown[]): Record<string, unknown>[];
  transactionSync<T>(fn: () => T): T;
}

const SCHEMA_V1: readonly string[] = [
  `CREATE TABLE sources (
    id         INTEGER PRIMARY KEY CHECK (id IN (1, 2)),
    name       TEXT    NOT NULL,
    site       TEXT    NOT NULL
      CHECK (site IN ('oral', 'vaginal', 'rectal', 'finger', 'wrist', 'other')),
    color      TEXT    NOT NULL
      CHECK (color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
    marker     TEXT    NOT NULL CHECK (marker IN ('circle', 'square', 'triangle', 'diamond')),
    range_min  INTEGER NOT NULL,
    range_max  INTEGER NOT NULL CHECK (range_max > range_min),
    updated_at TEXT    NOT NULL
  ) STRICT`,
  `CREATE TABLE cycles (
    id                  TEXT    PRIMARY KEY,
    start_date          TEXT    NOT NULL UNIQUE CHECK (date(start_date) IS start_date),
    end_date            TEXT    CHECK (date(end_date) IS end_date),
    excluded_from_stats INTEGER NOT NULL DEFAULT 0 CHECK (excluded_from_stats IN (0, 1)),
    intention           TEXT    CHECK (intention IN ('avoid', 'conceive')),
    first_mucus_day     TEXT    CHECK (date(first_mucus_day) IS first_mucus_day),
    first_hf_mucus_day  TEXT    CHECK (date(first_hf_mucus_day) IS first_hf_mucus_day),
    coverline_1         INTEGER,
    coverline_2         INTEGER,
    fertile_start       TEXT    CHECK (date(fertile_start) IS fertile_start),
    fertile_end         TEXT    CHECK (date(fertile_end) IS fertile_end),
    prev_cycle_rise     INTEGER CHECK (prev_cycle_rise IN (0, 1)),
    notes               TEXT,
    updated_at          TEXT    NOT NULL,
    CHECK (end_date >= start_date),
    CHECK (fertile_end >= fertile_start)
  ) STRICT`,
  `CREATE TABLE days (
    date                   TEXT PRIMARY KEY CHECK (date(date) IS date),
    bleeding               TEXT CHECK (bleeding IN ('bleeding', 'staining', 'spotting')),
    mucus_sensation        TEXT CHECK (mucus_sensation IN ('dry', 'moist', 'wet')),
    mucus_features         TEXT CHECK (json_valid(mucus_features)),
    mucus_atypical         INTEGER CHECK (mucus_atypical IN (0, 1)),
    mucus_quality_override TEXT
      CHECK (mucus_quality_override IN ('none', 'less_fertile', 'highly_fertile')),
    symptoms               TEXT CHECK (json_valid(symptoms)),
    intercourse            TEXT CHECK (json_valid(intercourse)),
    disturbances           TEXT CHECK (json_valid(disturbances)),
    chart_note             TEXT CHECK (length(chart_note) <= 30),
    mark_mucus             TEXT CHECK (mark_mucus IN ('P', '1', '2', '3')),
    notes                  TEXT,
    updated_at             TEXT NOT NULL
  ) STRICT`,
  `CREATE TABLE temps (
    date       TEXT    NOT NULL CHECK (date(date) IS date),
    source_id  INTEGER NOT NULL REFERENCES sources(id),
    value      INTEGER NOT NULL,
    excluded   INTEGER NOT NULL DEFAULT 0 CHECK (excluded IN (0, 1)),
    mark       TEXT    CHECK (mark IN ('1', '2', '3', '4')),
    updated_at TEXT    NOT NULL,
    PRIMARY KEY (date, source_id),
    CHECK (excluded = 0 OR mark IS NULL)
  ) STRICT`,
  `CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL CHECK (json_valid(value))
  ) STRICT`,
  `CREATE TABLE history (
    id         INTEGER PRIMARY KEY,
    entity     TEXT NOT NULL,
    key        TEXT NOT NULL,
    snapshot   TEXT NOT NULL CHECK (json_valid(snapshot)),
    device     TEXT NOT NULL,
    changed_at TEXT NOT NULL
  ) STRICT`,
  `CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT`,
];

const V1_SETTINGS = ['default_intention', 'cycle_number_start', 'stats_n'] as const;

const DAYS_V1_KEPT = [
  'date',
  'bleeding',
  'mucus_sensation',
  'mucus_features',
  'mucus_atypical',
  'mucus_quality_override',
  'symptoms',
  'intercourse',
  'disturbances',
  'chart_note',
  'mark_mucus',
].join(', ');

const DAYS_V2 = `CREATE TABLE days (
    date                   TEXT PRIMARY KEY CHECK (date(date) IS date),
    bleeding               TEXT CHECK (bleeding IN ('bleeding', 'staining', 'spotting')),
    mucus_sensation        TEXT CHECK (mucus_sensation IN ('dry', 'moist', 'wet')),
    mucus_features         TEXT CHECK (json_valid(mucus_features)),
    mucus_atypical         INTEGER CHECK (mucus_atypical IN (0, 1)),
    mucus_quality_override TEXT
      CHECK (mucus_quality_override IN ('none', 'less_fertile', 'highly_fertile')),
    cervix_position        TEXT CHECK (cervix_position IN ('low', 'medium', 'high')),
    cervix_opening         TEXT CHECK (cervix_opening IN ('closed', 'open')),
    cervix_firmness        TEXT CHECK (cervix_firmness IN ('firm', 'medium', 'soft')),
    symptoms               TEXT CHECK (json_valid(symptoms)),
    intercourse            TEXT CHECK (json_valid(intercourse)),
    disturbances           TEXT CHECK (json_valid(disturbances)),
    chart_note             TEXT CHECK (length(chart_note) <= 40),
    mark_mucus             TEXT CHECK (mark_mucus IN ('P', '1', '2', '3')),
    mark_cervix            TEXT CHECK (mark_cervix IN ('P', '1', '2', '3')),
    updated_at             TEXT NOT NULL
  ) STRICT`;

export function randomVersion(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function utcNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const SOURCES_V3 = `CREATE TABLE sources (
    id         INTEGER PRIMARY KEY CHECK (id IN (1, 2)),
    name       TEXT    NOT NULL,
    site       TEXT    NOT NULL
      CHECK (site IN ('oral', 'vaginal', 'finger', 'wrist', 'other')),
    color      TEXT    NOT NULL
      CHECK (color GLOB '#[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]'),
    marker     TEXT    NOT NULL CHECK (marker IN ('circle', 'square', 'triangle', 'diamond')),
    range_min  INTEGER NOT NULL,
    range_max  INTEGER NOT NULL CHECK (range_max > range_min),
    updated_at TEXT    NOT NULL
  ) STRICT`;

// Numbered steps (D27): STEPS[n] brings schema n + 1 up to n + 2. Each runs in its own transaction.
const STEPS: ReadonlyArray<(sql: SqlAdapter) => void> = [
  (sql) => {
    sql.exec(DAYS_V2.replace('CREATE TABLE days', 'CREATE TABLE days_v2'));
    sql.exec(`INSERT INTO days_v2 (${DAYS_V1_KEPT}, updated_at) SELECT ${DAYS_V1_KEPT}, updated_at FROM days`);
    sql.exec('DROP TABLE days');
    sql.exec('ALTER TABLE days_v2 RENAME TO days');
    sql.exec("INSERT OR IGNORE INTO settings (key, value) VALUES ('show_chart_notes', 'true')");
  },
  (sql) => {
    // temps references sources, so both are parked, rebuilt and restored; no PRAGMA is needed.
    sql.exec('CREATE TABLE sources_keep AS SELECT * FROM sources');
    sql.exec('CREATE TABLE temps_keep AS SELECT * FROM temps');
    sql.exec('DELETE FROM temps');
    sql.exec('DROP TABLE sources');
    sql.exec(SOURCES_V3);
    sql.exec(
      `INSERT INTO sources (id, name, site, color, marker, range_min, range_max, updated_at)
       SELECT id, name, CASE site WHEN 'rectal' THEN 'other' ELSE site END, color, marker, range_min, range_max, updated_at
       FROM sources_keep`,
    );
    sql.exec('INSERT INTO temps SELECT * FROM temps_keep');
    sql.exec('DROP TABLE sources_keep');
    sql.exec('DROP TABLE temps_keep');
  },
];

export const SCHEMA_VERSION = STEPS.length + 1;

export function migrate(sql: SqlAdapter, target = SCHEMA_VERSION): void {
  const hasMeta = sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'");
  if (hasMeta.length === 0) createV1(sql);
  const row = sql.exec("SELECT value FROM meta WHERE key = 'schema_version'")[0];
  let version = row ? Number(row.value) : 0;
  if (!Number.isInteger(version) || version < 1 || version > SCHEMA_VERSION) {
    throw new Error(`unknown schema version ${version}`);
  }
  while (version < target) {
    const next = version + 1;
    sql.transactionSync(() => {
      STEPS[version - 1](sql);
      sql.exec("UPDATE meta SET value = ? WHERE key = 'schema_version'", String(next));
    });
    version = next;
  }
}

function createV1(sql: SqlAdapter): void {
  const seed = seedDataset();
  const now = utcNow();
  sql.transactionSync(() => {
    for (const statement of SCHEMA_V1) sql.exec(statement);
    for (const id of ['1', '2'] as const) {
      const s = seed.sources[id];
      sql.exec(
        `INSERT INTO sources (id, name, site, color, marker, range_min, range_max, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        Number(id),
        s.name,
        s.site,
        s.color,
        s.marker,
        s.range_min,
        s.range_max,
        now,
      );
    }
    for (const key of V1_SETTINGS) {
      sql.exec('INSERT INTO settings (key, value) VALUES (?, ?)', key, JSON.stringify(seed.settings[key]));
    }
    sql.exec("INSERT INTO meta (key, value) VALUES ('data_version', ?)", randomVersion());
    sql.exec("INSERT INTO meta (key, value) VALUES ('schema_version', '1')");
  });
}
