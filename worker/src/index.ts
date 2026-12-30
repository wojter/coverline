import { DurableObject } from 'cloudflare:workers';
import { handleApi, SECURITY_HEADERS, type ApiEnv } from './api';
import type { SqlAdapter } from './schema';
import { Store, type BatchResult, type ExportPayload, type ImportResult } from './store';
import type { Dataset } from '../../frontend/src/domain/types';

export interface Env extends ApiEnv {
  USER_DB: DurableObjectNamespace<UserStore>;
  ASSETS?: Fetcher;
}

export class UserStore extends DurableObject<Env> {
  private store?: Store;

  private getStore(): Store {
    if (!this.store) {
      const storage = this.ctx.storage;
      const adapter: SqlAdapter = {
        exec: (query, ...bindings) =>
          storage.sql.exec(query, ...bindings).toArray() as Record<string, unknown>[],
        transactionSync: (fn) => storage.transactionSync(fn),
      };
      this.store = new Store(adapter);
    }
    return this.store;
  }

  private runSafe<T>(fn: (store: Store) => T): T {
    try {
      return fn(this.getStore());
    } catch (err) {
      this.store = undefined;
      this.ctx.abort('fatal store error');
      throw err;
    }
  }

  health(): boolean {
    return this.runSafe((s) => s.health());
  }

  dataVersion(): string {
    return this.runSafe((s) => s.dataVersion());
  }

  readDataset(): Dataset {
    return this.runSafe((s) => s.readDataset());
  }

  runBatch(ops: unknown[], device: string): BatchResult {
    return this.runSafe((s) => s.runBatch(ops, device));
  }

  readExport(): ExportPayload {
    return this.runSafe((s) => s.readExport());
  }

  importSnapshot(raw: unknown): ImportResult {
    return this.runSafe((s) => s.importSnapshot(raw));
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const ns = env.ENV === 'dev' ? env.USER_DB : env.USER_DB.jurisdiction('eu');
      const stub = ns.getByName('default');
      return handleApi(request, env, stub);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not Found', { status: 404, headers: SECURITY_HEADERS });
  },
};
