import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey, type CryptoKey, type KeyObject } from 'jose';

export const CLOCK_TOLERANCE_SECONDS = 3;

export interface AuthEnv {
  ENV?: string;
  AUTH_MODE?: string;
  DEV_IDENTITY?: string;
  CF_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  ALLOWED_SERVICE_TOKENS?: string;
}

export type KeyResolver = JWTVerifyGetKey | CryptoKey | KeyObject;

export class AuthError extends Error {
  constructor(readonly reason: string) {
    super('unauthorized');
  }
}

export function parseServiceTokens(raw?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const part of raw.split(',')) {
    const item = part.trim();
    if (!item) continue;
    const eq = item.indexOf('=');
    if (eq <= 0 || eq === item.length - 1) throw new Error('ALLOWED_SERVICE_TOKENS: expected client_id=label');
    out[item.slice(0, eq).trim()] = item.slice(eq + 1).trim();
  }
  return out;
}

const jwksCache = new Map<string, JWTVerifyGetKey>();

function jwksFor(teamDomain: string): JWTVerifyGetKey {
  let jwks = jwksCache.get(teamDomain);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
    jwksCache.set(teamDomain, jwks);
  }
  return jwks;
}

export async function authenticate(
  request: Request,
  env: AuthEnv,
  keyResolver?: KeyResolver,
  log: (level: 'info' | 'warn', message: string) => void = defaultLog,
): Promise<string> {
  const mode = env.AUTH_MODE ?? 'cloudflare';
  const appEnv = env.ENV ?? 'prod';

  if (mode === 'dev') {
    if (appEnv !== 'dev') throw new Error('AUTH_MODE=dev requires ENV=dev');
    return env.DEV_IDENTITY || 'dev';
  }
  if (mode !== 'cloudflare') throw new Error(`unknown AUTH_MODE: ${mode}`);

  const teamDomain = env.CF_TEAM_DOMAIN?.replace(/\/$/, '');
  const audience = env.CF_ACCESS_AUD;
  if (!teamDomain || !audience) {
    throw new Error('CF_TEAM_DOMAIN and CF_ACCESS_AUD are required in cloudflare auth mode');
  }

  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) {
    log('warn', 'token rejected: missing header');
    throw new AuthError('missing header');
  }

  let claims: Record<string, unknown>;
  try {
    const key = keyResolver ?? jwksFor(teamDomain);
    const verified = await jwtVerify(token, key as JWTVerifyGetKey, {
      algorithms: ['RS256'],
      issuer: teamDomain,
      audience,
      requiredClaims: ['exp', 'iss', 'aud'],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
    });
    claims = verified.payload as Record<string, unknown>;
    if (typeof claims.iat === 'number' && claims.iat > Date.now() / 1000 + CLOCK_TOLERANCE_SECONDS) {
      throw new Error('immature iat');
    }
  } catch {
    log('warn', 'token rejected: invalid token');
    throw new AuthError('invalid token');
  }

  const allowed = parseServiceTokens(env.ALLOWED_SERVICE_TOKENS);
  const commonName = typeof claims.common_name === 'string' ? claims.common_name : '';
  const label = allowed[commonName];
  if (!label) {
    log('warn', 'token rejected: unknown client');
    throw new AuthError('unknown client');
  }

  log('info', `token accepted: ${label}`);
  return label;
}

export function defaultLog(level: 'info' | 'warn', message: string): void {
  if (level === 'warn') console.warn(message);
  else console.info(message);
}
