import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import fixtures from '../../fixtures/ops.cases.json';
import { handleApi, SECURITY_HEADERS, type ApiEnv } from './api';
import { authenticate, parseServiceTokens } from './auth';
import { migrate, type SqlAdapter } from './schema';
import { Store } from './store';

const UUID = '0b7c2f4e-6a1d-4c3e-9f2a-1d2e3f4a5b6c';
const TEAM_DOMAIN = 'https://team.cloudflareaccess.com';
const AUD = 'test-aud';
const HEADER = 'Cf-Access-Jwt-Assertion';
const DEV_ENV: ApiEnv = { ENV: 'dev', AUTH_MODE: 'dev', DEV_IDENTITY: 'dev' };
const CF_ENV: ApiEnv = {
  ENV: 'prod',
  AUTH_MODE: 'cloudflare',
  CF_TEAM_DOMAIN: TEAM_DOMAIN,
  CF_ACCESS_AUD: AUD,
  ALLOWED_SERVICE_TOKENS: 'client-ios.access=ios, other.access=android',
};

function makeNodeSql(): { db: DatabaseSync; adapter: SqlAdapter } {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  let depth = 0;
  const adapter: SqlAdapter = {
    exec(query, ...bindings) {
      const stmt = db.prepare(query);
      const args = bindings as SQLInputValue[];
      if (/^\s*SELECT\b/i.test(query)) {
        return stmt.all(...args) as Record<string, unknown>[];
      }
      stmt.run(...args);
      return [];
    },
    transactionSync(fn) {
      const top = depth === 0;
      depth++;
      if (top) db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        if (top) db.exec('COMMIT');
        return result;
      } catch (err) {
        if (top) db.exec('ROLLBACK');
        throw err;
      } finally {
        depth--;
      }
    },
  };
  return { db, adapter };
}

function makeClient(env: ApiEnv = DEV_ENV, keyResolver?: CryptoKey) {
  const { db, adapter } = makeNodeSql();
  const store = new Store(adapter);
  const logs: string[] = [];
  const log = (_level: 'info' | 'warn', msg: string) => logs.push(msg);

  const req = (path: string, init: RequestInit = {}) =>
    handleApi(new Request(`https://coverline.test${path}`, init), env, store, { keyResolver, log });

  const postSync = async (ops: unknown[]) => {
    const res = await req('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ops }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as { version: string; rejected: Array<{ index: number; error: string }> };
  };

  return { db, adapter, store, logs, req, postSync };
}

describe('schema', () => {
  it('seeds sources, settings, and version idempotently', () => {
    const { adapter } = makeNodeSql();
    migrate(adapter);
    migrate(adapter);

    const store = new Store(adapter);
    const data = store.readDataset();
    expect(data.version).toMatch(/^[0-9a-f]{12}$/);
    expect({
      sources: data.sources,
      cycles: data.cycles,
      days: data.days,
      temps: data.temps,
      settings: data.settings,
    }).toEqual(fixtures.seed);
  });

  it('migrates a schema 2 database to 3: rectal becomes other and readings survive (D27)', () => {
    const { adapter } = makeNodeSql();
    migrate(adapter, 2);
    const now = '2026-11-18T12:00:00Z';
    adapter.exec("UPDATE sources SET site = 'rectal', name = 'Rect', range_min = 3500 WHERE id = 1");
    adapter.exec("UPDATE sources SET site = 'finger' WHERE id = 2");
    adapter.exec(
      "INSERT INTO temps (date, source_id, value, excluded, mark, updated_at) VALUES ('2026-11-18', 1, 3650, 0, '2', ?)",
      now,
    );
    adapter.exec(
      "INSERT INTO temps (date, source_id, value, excluded, mark, updated_at) VALUES ('2026-11-18', 2, 3400, 1, NULL, ?)",
      now,
    );

    migrate(adapter);
    migrate(adapter);

    expect(adapter.exec("SELECT value FROM meta WHERE key = 'schema_version'")[0].value).toBe('3');
    const data = new Store(adapter).readDataset();
    expect(data.sources['1']).toMatchObject({ name: 'Rect', site: 'other', range_min: 3500 });
    expect(data.sources['2'].site).toBe('finger');
    expect(data.temps['2026-11-18/1']).toMatchObject({ value: 3650, mark: '2' });
    expect(data.temps['2026-11-18/2']).toMatchObject({ value: 3400, excluded: true });
    expect(() => adapter.exec("UPDATE sources SET site = 'rectal' WHERE id = 1")).toThrow();
    expect(() => adapter.exec("INSERT INTO temps (date, source_id, value, updated_at) VALUES ('2026-11-19', 3, 3600, ?)", now)).toThrow();
  });

  it('imports an export that still has the rectal site as other (D27)', async () => {
    const dst = makeClient({ ...DEV_ENV, IMPORT_SECRET: 'top-secret' });
    const snapshot = {
      version: 'abc123abc123',
      sources: { ...fixtures.seed.sources, '1': { ...fixtures.seed.sources['1'], site: 'rectal' } },
      cycles: {},
      days: {},
      temps: {},
      settings: { default_intention: null, cycle_number_start: 1, stats_n: 12 },
      history: [],
    };
    const res = await dst.req('/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Secret': 'top-secret' },
      body: JSON.stringify(snapshot),
    });
    expect(res.status).toBe(200);
    expect(dst.store.readDataset().sources['1'].site).toBe('other');
  });

  it('migrates a schema 1 database to the current one and keeps every other value (D27)', () => {
    const { adapter } = makeNodeSql();
    migrate(adapter, 1);
    const now = '2026-11-18T12:00:00Z';
    adapter.exec(
      `INSERT INTO days (date, bleeding, mucus_features, mucus_atypical, chart_note, mark_mucus, notes, updated_at)
       VALUES ('2026-11-18', 'spotting', '["clear"]', 1, 'ból gardła', 'P', '7:10', ?)`,
      now,
    );
    adapter.exec("INSERT INTO cycles (id, start_date, notes, updated_at) VALUES (?, '2026-11-01', 'card', ?)", UUID, now);
    adapter.exec("INSERT INTO history (entity, key, snapshot, device, changed_at) VALUES ('day', '2026-11-18', '{\"notes\":\"old\"}', 'ios', ?)", now);
    adapter.exec("UPDATE settings SET value = '6' WHERE key = 'stats_n'");

    migrate(adapter);
    migrate(adapter);

    expect(adapter.exec("SELECT value FROM meta WHERE key = 'schema_version'")[0].value).toBe('3');
    const data = new Store(adapter).readDataset();
    expect(data.days['2026-11-18']).toEqual({
      bleeding: 'spotting',
      mucus_sensation: null,
      mucus_features: ['clear'],
      mucus_atypical: true,
      mucus_quality_override: null,
      cervix_position: null,
      cervix_opening: null,
      cervix_firmness: null,
      symptoms: null,
      intercourse: null,
      disturbances: null,
      chart_note: 'ból gardła',
      mark_mucus: 'P',
      mark_cervix: null,
    });
    expect(data.cycles[UUID].notes).toBe('card');
    expect(data.settings).toEqual({ ...fixtures.seed.settings, stats_n: 6 });
    expect(adapter.exec('SELECT snapshot FROM history')[0].snapshot).toBe('{"notes":"old"}');
    expect(() =>
      adapter.exec("INSERT INTO days (date, chart_note, updated_at) VALUES ('2026-11-19', ?, ?)", 'x'.repeat(40), now),
    ).not.toThrow();
  });

  it('imports a schema 1 export and drops day notes (D27)', async () => {
    const dst = makeClient({ ...DEV_ENV, IMPORT_SECRET: 'top-secret' });
    const snapshot = {
      version: 'abc123abc123',
      sources: fixtures.seed.sources,
      cycles: {},
      days: { '2026-11-18': { bleeding: 'bleeding', chart_note: null, mark_mucus: null, notes: '7:10' } },
      temps: {},
      settings: { default_intention: null, cycle_number_start: 1, stats_n: 12 },
      history: [],
    };
    const res = await dst.req('/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Secret': 'top-secret' },
      body: JSON.stringify(snapshot),
    });
    expect(res.status).toBe(200);
    const data = dst.store.readDataset();
    expect(data.days['2026-11-18'].bleeding).toBe('bleeding');
    expect(data.days['2026-11-18']).not.toHaveProperty('notes');
    expect(data.settings.show_chart_notes).toBe(true);
  });

  it('rejects unknown schema version', () => {
    const { adapter } = makeNodeSql();
    migrate(adapter);
    adapter.exec("UPDATE meta SET value = '99' WHERE key = 'schema_version'");
    expect(() => migrate(adapter)).toThrow('unknown schema version 99');
  });

  it('enforces STRICT and CHECK constraints in SQLite', () => {
    const { adapter } = makeNodeSql();
    migrate(adapter);
    const now = '2026-11-18T12:00:00Z';

    expect(() =>
      adapter.exec("INSERT INTO days (date, updated_at) VALUES ('2026-13-01', ?)", now),
    ).toThrow();
    expect(() =>
      adapter.exec(
        "INSERT INTO temps (date, source_id, value, excluded, mark, updated_at) VALUES ('2026-11-18', 1, 3650, 1, '1', ?)",
        now,
      ),
    ).toThrow();
    expect(() =>
      adapter.exec(
        "INSERT INTO temps (date, source_id, value, excluded, mark, updated_at) VALUES ('2026-11-18', 9, 3650, 0, NULL, ?)",
        now,
      ),
    ).toThrow();
    expect(() =>
      adapter.exec(
        "INSERT INTO days (date, chart_note, updated_at) VALUES ('2026-11-18', ?, ?)",
        'x'.repeat(41),
        now,
      ),
    ).toThrow();
  });
});

describe('sync parity with fixtures/ops.cases.json', () => {
  it.each(fixtures.cases.map((c) => [c.name, c] as const))('%s', async (_name, testCase) => {
    const { req, postSync } = makeClient();
    const start = { ...fixtures.seed, ...(testCase.before ?? {}) };

    const seedOps: unknown[] = [
      ...Object.entries(start.sources).map(([key, set]) => ({ entity: 'source', key, set })),
      ...Object.entries(start.settings).map(([key, value]) => ({
        entity: 'setting',
        key,
        set: { value },
      })),
      ...Object.entries(start.cycles).map(([key, set]) => ({ entity: 'cycle', key, set })),
      ...Object.entries(start.days).map(([key, set]) => ({ entity: 'day', key, set })),
      ...Object.entries(start.temps).map(([key, set]) => ({ entity: 'temp', key, set })),
    ];
    expect((await postSync(seedOps)).rejected).toEqual([]);

    const body = await postSync(testCase.ops);
    expect(body.rejected.map((r) => r.index).sort((a, b) => a - b)).toEqual(testCase.rejected);

    const data = (await (await req('/api/data')).json()) as Record<string, unknown>;
    delete data.version;
    expect(data).toEqual({ ...start, ...(testCase.after ?? {}) });
  });

  it('keeps version on fully rejected batch and changes it on applied batch', async () => {
    const { req, postSync } = makeClient();
    const initial = ((await (await req('/api/data')).json()) as { version: string }).version;

    const bad = await postSync([{ entity: 'day', key: '2026-13-01', set: { chart_note: 'x' } }]);
    expect(bad.version).toBe(initial);
    expect(bad.rejected.map((r) => r.index)).toEqual([0]);

    const good = await postSync([{ entity: 'day', key: '2026-11-18', set: { chart_note: 'x' } }]);
    expect(good.version).not.toBe(initial);
    expect(good.rejected).toEqual([]);
  });

  it('records history snapshots in wire format for updates, deletes, and settings', async () => {
    const { req, postSync } = makeClient();
    await postSync([{ entity: 'day', key: '2026-11-18', set: { mucus_features: ['clear'] } }]);
    await postSync([{ entity: 'day', key: '2026-11-18', set: { chart_note: 'a' } }]);
    await postSync([{ entity: 'day', key: '2026-11-18', delete: true }]);
    await postSync([{ entity: 'day', key: '2026-11-18', delete: true }]);
    await postSync([{ entity: 'setting', key: 'stats_n', set: { value: 6 } }]);

    const exported = (await (await req('/api/export.json')).json()) as {
      history: Array<{ entity: string; key: string; device: string; snapshot: Record<string, unknown> | number }>;
    };
    expect(exported.history.map((h) => [h.entity, h.key, h.device])).toEqual([
      ['day', '2026-11-18', 'dev'],
      ['day', '2026-11-18', 'dev'],
      ['setting', 'stats_n', 'dev'],
    ]);
    expect((exported.history[0].snapshot as Record<string, unknown>).mucus_features).toEqual(['clear']);
    expect(exported.history[2].snapshot).toBe(12);
  });

  it('handles ETag / 304 and invalid sync bodies', async () => {
    const { req, postSync } = makeClient();
    const first = await req('/api/data');
    const etag = first.headers.get('etag')!;
    const data = (await first.json()) as { version: string };
    expect(etag).toBe(`"${data.version}"`);

    const unchanged = await req('/api/data', { headers: { 'If-None-Match': etag } });
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe('');

    await postSync([{ entity: 'day', key: '2026-11-18', set: { chart_note: 'a' } }]);
    const changed = await req('/api/data', { headers: { 'If-None-Match': etag } });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);

    const badBody = await req('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ops: 'nope' }),
    });
    expect(badBody.status).toBe(422);

    const extraProp = await req('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ops: [], extra: 1 }),
    });
    expect(extraProp.status).toBe(422);
  });
});

describe('auth', () => {
  let privKey: CryptoKey;
  let pubKey: CryptoKey;
  let otherPrivKey: CryptoKey;

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privKey = pair.privateKey;
    pubKey = pair.publicKey;
    otherPrivKey = (await generateKeyPair('RS256')).privateKey;
  });

  async function makeToken(
    overrides: Record<string, unknown> = {},
    key: CryptoKey = privKey,
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = {
      iss: TEAM_DOMAIN,
      aud: [AUD],
      common_name: 'client-ios.access',
      iat: now,
      exp: now + 300,
      ...overrides,
    };
    return new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).sign(key);
  }

  it('accepts a valid token and logs label', async () => {
    const { req, logs } = makeClient(CF_ENV, pubKey);
    const res = await req('/api/me', { headers: { [HEADER]: await makeToken() } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ device: 'ios' });
    expect(logs.some((l) => l.includes('token accepted: ios'))).toBe(true);
  });

  it('protects every data route, so a request without a token reads or writes nothing', async () => {
    const { req, store } = makeClient(CF_ENV, pubKey);
    const before = store.dataVersion();
    const sync = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ops: [{ entity: 'day', key: '2026-11-18', set: { chart_note: 'x' } }] }) };
    for (const [path, init] of [['/api/data', {}], ['/api/export.json', {}], ['/api/sync', sync]] as const) {
      expect((await req(path, init)).status, path).toBe(401);
    }
    expect(store.dataVersion()).toBe(before);
  });

  it('rejects bad tokens with 401 and never logs the token', async () => {
    const { req, logs } = makeClient(CF_ENV, pubKey);
    const now = Math.floor(Date.now() / 1000);
    const cases: Array<string | null> = [
      null,
      await makeToken({ aud: ['other-aud'] }),
      await makeToken({ iss: 'https://evil' }),
      await makeToken({ common_name: 'unknown' }),
      await makeToken({}, otherPrivKey),
      await makeToken({ exp: now - 300 }),
      'not-a-jwt',
    ];
    for (const token of cases) {
      const headers: Record<string, string> = token ? { [HEADER]: token } : {};
      const res = await req('/api/me', { headers });
      expect(res.status).toBe(401);
      if (token && token.length > 10) {
        expect(logs.join('\n')).not.toContain(token);
      }
    }
  });

  it('tolerates 2s clock skew on iat and rejects 10s', async () => {
    const { req } = makeClient(CF_ENV, pubKey);
    const now = Math.floor(Date.now() / 1000);
    const ok = await req('/api/me', { headers: { [HEADER]: await makeToken({ iat: now + 2 }) } });
    expect(ok.status).toBe(200);
    const tooFuture = await req('/api/me', {
      headers: { [HEADER]: await makeToken({ iat: now + 10 }) },
    });
    expect(tooFuture.status).toBe(401);
  });

  it('refuses AUTH_MODE=dev in prod and validates service token parsing', async () => {
    await expect(
      authenticate(new Request('https://coverline.test/api/me'), { ENV: 'prod', AUTH_MODE: 'dev' }),
    ).rejects.toThrow('requires ENV=dev');
    expect(parseServiceTokens('')).toEqual({});
    expect(parseServiceTokens(' a=ios , ')).toEqual({ a: 'ios' });
    expect(() => parseServiceTokens('broken')).toThrow();
  });
});

describe('http, health, export, and import', () => {
  it('checks SQLite in /api/health and sets security headers on every response', async () => {
    const { req, store } = makeClient({ ...CF_ENV, APP_VERSION: 'v0.1.0' });
    const health = await req('/api/health');
    expect(health.status).toBe(200);
    expect(await health.text()).toBe('ok');
    expect(health.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(health.headers.get('cache-control')).toBe('no-store');
    expect(health.headers.get('x-app-version')).toBe('v0.1.0');

    const unauth = await req('/api/me');
    const missing = await req('/api/nope');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toMatch(/^application\/json/);

    for (const r of [health, unauth, missing]) {
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
        expect(r.headers.get(k)).toBe(v);
      }
      expect(r.headers.get('cache-control')).toBe('no-store');
    }

    const brokenHealth = await handleApi(
      new Request('https://coverline.test/api/health'),
      CF_ENV,
      {
        health: () => false,
        dataVersion: () => store.dataVersion(),
        readDataset: () => store.readDataset(),
        runBatch: (ops, device) => store.runBatch(ops, device),
        readExport: () => store.readExport(),
        importSnapshot: (raw) => store.importSnapshot(raw),
      },
    );
    expect(brokenHealth.status).toBe(503);
  });

  it('exports dataset + history as attachment and round-trips through gated /api/import', async () => {
    const src = makeClient(DEV_ENV);
    await src.postSync([
      { entity: 'source', key: '1', set: { name: 'Oral' } },
      { entity: 'cycle', key: UUID, set: { start_date: '2026-11-01', intention: 'avoid' } },
      { entity: 'day', key: '2026-11-01', set: { bleeding: 'bleeding', chart_note: 'first' } },
      { entity: 'temp', key: '2026-11-01/1', set: { value: 3655 } },
    ]);
    await src.postSync([{ entity: 'day', key: '2026-11-01', set: { chart_note: 'second' } }]);

    const exportRes = await src.req('/api/export.json');
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-disposition')).toMatch(
      /^attachment; filename="coverline-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    const snapshot = await exportRes.json();

    // Without IMPORT_SECRET -> 404
    const disabled = makeClient(DEV_ENV);
    expect(
      (
        await disabled.req('/api/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(snapshot),
        })
      ).status,
    ).toBe(404);

    // With IMPORT_SECRET -> wrong secret is 401, right secret imports cleanly, second import is 409
    const dst = makeClient({ ...DEV_ENV, IMPORT_SECRET: 'top-secret' });
    expect(
      (
        await dst.req('/api/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Import-Secret': 'wrong' },
          body: JSON.stringify(snapshot),
        })
      ).status,
    ).toBe(401);

    const imported = await dst.req('/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Secret': 'top-secret' },
      body: JSON.stringify(snapshot),
    });
    expect(imported.status).toBe(200);
    expect(await imported.json()).toEqual({ sources: 2, cycles: 1, days: 1, temps: 1, history: 2 });

    const roundtripped = await (await dst.req('/api/export.json')).json();
    expect(roundtripped).toEqual(snapshot);

    const conflict = await dst.req('/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Secret': 'top-secret' },
      body: JSON.stringify(snapshot),
    });
    expect(conflict.status).toBe(409);

    const invalid = makeClient({ ...DEV_ENV, IMPORT_SECRET: 'top-secret' });
    const badImport = await invalid.req('/api/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Secret': 'top-secret' },
      body: JSON.stringify({ version: 'x' }),
    });
    expect(badImport.status).toBe(422);
  });
});
