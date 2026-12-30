import { authenticate, AuthError, type AuthEnv, type KeyResolver } from './auth';
import type { BatchResult, ExportPayload, ImportResult } from './store';
import type { Dataset } from '../../frontend/src/domain/types';

export const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

export interface ApiEnv extends AuthEnv {
  IMPORT_SECRET?: string;
  APP_VERSION?: string;
}

export interface StoreClient {
  health(): Promise<boolean> | boolean;
  dataVersion(): Promise<string> | string;
  readDataset(): Promise<Dataset> | Dataset;
  runBatch(ops: unknown[], device: string): Promise<BatchResult> | BatchResult;
  readExport(): Promise<ExportPayload> | ExportPayload;
  importSnapshot(raw: unknown): Promise<ImportResult> | ImportResult;
}

export interface HandleOptions {
  keyResolver?: KeyResolver;
  log?: (level: 'info' | 'warn', message: string) => void;
}

export async function handleApi(
  request: Request,
  env: ApiEnv,
  store: StoreClient,
  opts: HandleOptions = {},
): Promise<Response> {
  const started = performance.now();
  const url = new URL(request.url);
  const log = opts.log ?? defaultLog;
  let response: Response;

  try {
    response = await dispatch(request, url.pathname, env, store, opts, log);
  } catch (err) {
    if (err instanceof AuthError) {
      response = jsonResponse({ detail: 'unauthorized' }, 401);
    } else {
      log('warn', `unhandled error on ${request.method} ${url.pathname}`);
      response = jsonResponse({ detail: 'internal error' }, 500);
    }
  }

  for (const [k, v] of Object.entries(SECURITY_HEADERS)) response.headers.set(k, v);
  response.headers.set('Cache-Control', 'no-store');
  const elapsed = (performance.now() - started).toFixed(1);
  log('info', `${request.method} ${url.pathname} ${response.status} ${elapsed}ms`);
  return response;
}

async function dispatch(
  request: Request,
  pathname: string,
  env: ApiEnv,
  store: StoreClient,
  opts: HandleOptions,
  log: (level: 'info' | 'warn', message: string) => void,
): Promise<Response> {
  if (pathname === '/api/health' && request.method === 'GET') {
    const ok = await store.health();
    const headers: Record<string, string> = { 'Content-Type': 'text/plain; charset=utf-8' };
    if (env.APP_VERSION) headers['X-App-Version'] = env.APP_VERSION;
    return new Response(ok ? 'ok' : 'unhealthy', {
      status: ok ? 200 : 503,
      headers,
    });
  }

  if (pathname === '/api/import' && request.method === 'POST') {
    if (!env.IMPORT_SECRET) return jsonResponse({ detail: 'Not Found' }, 404);
    const provided = request.headers.get('x-import-secret') ?? '';
    if (!(await timingSafeEqual(provided, env.IMPORT_SECRET))) {
      log('warn', 'import rejected: invalid secret');
      return jsonResponse({ detail: 'unauthorized' }, 401);
    }
    const body = await readJson(request);
    if (body === undefined) return jsonResponse({ detail: 'invalid json' }, 422);
    const result = await store.importSnapshot(body);
    if (!result.ok) return jsonResponse({ detail: result.detail }, result.status);
    const s = result.summary;
    log('info', `import completed cycles=${s.cycles} days=${s.days} temps=${s.temps} history=${s.history}`);
    return jsonResponse(s, 200);
  }

  if (pathname === '/api/me' && request.method === 'GET') {
    const device = await authenticate(request, env, opts.keyResolver, log);
    return jsonResponse({ device }, 200);
  }

  if (pathname === '/api/data' && request.method === 'GET') {
    await authenticate(request, env, opts.keyResolver, log);
    const etag = `"${await store.dataVersion()}"`;
    if (request.headers.get('if-none-match') === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag } });
    }
    return jsonResponse(await store.readDataset(), 200, { ETag: etag });
  }

  if (pathname === '/api/sync' && request.method === 'POST') {
    const device = await authenticate(request, env, opts.keyResolver, log);
    const body = await readJson(request);
    if (!isSyncBody(body)) return jsonResponse({ detail: 'invalid sync body' }, 422);
    const result = await store.runBatch(body.ops, device);
    log('info', `sync applied=${result.applied} rejected=${result.rejected.length} version=${result.version}`);
    return jsonResponse({ version: result.version, rejected: result.rejected }, 200);
  }

  if (pathname === '/api/export.json' && request.method === 'GET') {
    await authenticate(request, env, opts.keyResolver, log);
    const data = await store.readExport();
    const date = new Date().toISOString().slice(0, 10);
    return jsonResponse(data, 200, {
      'Content-Disposition': `attachment; filename="coverline-${date}.json"`,
    });
  }

  return jsonResponse({ detail: 'Not Found' }, 404);
}

function isSyncBody(body: unknown): body is { ops: unknown[] } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
  const keys = Object.keys(body);
  return keys.length === 1 && keys[0] === 'ops' && Array.isArray((body as { ops: unknown }).ops);
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

function jsonResponse(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...extra },
  });
}

function defaultLog(level: 'info' | 'warn', message: string): void {
  if (level === 'warn') console.warn(message);
  else console.info(message);
}
