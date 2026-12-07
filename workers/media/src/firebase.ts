import { createLocalJWKSet, decodeJwt, errors, jwtVerify, type JSONWebKeySet, type JWTPayload } from 'jose';
import type { ReplayClaims } from '@replay/shared';
import { HttpError, type Env } from './env.ts';

/** Public keys that Firebase signs ID tokens with. */
export const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

export type IdTokenClaims = JWTPayload & ReplayClaims;

let cachedKeys: { keys: JSONWebKeySet; expiresAtMs: number } | null = null;

async function signingKeys(forceRefresh: boolean): Promise<JSONWebKeySet> {
  if (!forceRefresh && cachedKeys && cachedKeys.expiresAtMs > Date.now()) return cachedKeys.keys;

  const response = await fetch(FIREBASE_JWKS_URL);
  if (!response.ok) throw new Error(`could not load Firebase signing keys (HTTP ${response.status})`);
  const maxAge = /max-age=(\d+)/.exec(response.headers.get('cache-control') ?? '');
  const lifetimeSec = maxAge ? Number(maxAge[1]) : 3600;
  cachedKeys = {
    keys: (await response.json()) as JSONWebKeySet,
    expiresAtMs: Date.now() + lifetimeSec * 1000,
  };
  return cachedKeys.keys;
}

/** For tests. */
export function clearSigningKeyCache(): void {
  cachedKeys = null;
}

async function verifySignature(idToken: string, projectId: string): Promise<JWTPayload> {
  const options = {
    algorithms: ['RS256'],
    issuer: `https://securetoken.google.com/${projectId}`,
    audience: projectId,
    clockTolerance: 5,
  };
  try {
    return (await jwtVerify(idToken, createLocalJWKSet(await signingKeys(false)), options)).payload;
  } catch (error) {
    // Google rotates its keys. A token signed by a key we have not seen yet earns one fresh look.
    if (!(error instanceof errors.JWKSNoMatchingKey)) throw error;
    return (await jwtVerify(idToken, createLocalJWKSet(await signingKeys(true)), options)).payload;
  }
}

/** The Auth emulator issues unsigned tokens. Only reachable with the local-development switch on. */
function readEmulatorToken(idToken: string, projectId: string): JWTPayload {
  const payload = decodeJwt(idToken);
  if (payload.aud !== projectId) {
    throw new errors.JWTClaimValidationFailed('unexpected "aud" claim value', payload, 'aud', 'check_failed');
  }
  if (typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now()) {
    throw new errors.JWTExpired('"exp" claim timestamp check failed', payload);
  }
  return payload;
}

/** Checks a Firebase ID token and returns its claims. Throws a 401 `HttpError` if it is not acceptable. */
export async function verifyIdToken(idToken: string, env: Env): Promise<IdTokenClaims> {
  if (!env.FIREBASE_PROJECT_ID) throw new Error('FIREBASE_PROJECT_ID is not set');

  let payload: JWTPayload;
  try {
    payload =
      env.INSECURE_ACCEPT_EMULATOR_TOKENS === 'true'
        ? readEmulatorToken(idToken, env.FIREBASE_PROJECT_ID)
        : await verifySignature(idToken, env.FIREBASE_PROJECT_ID);
  } catch (error) {
    if (error instanceof errors.JOSEError) {
      const expired = error instanceof errors.JWTExpired;
      throw new HttpError(401, expired ? 'id_token_expired' : 'invalid_id_token', 'Sign in again.');
    }
    throw error;
  }

  if (typeof payload.sub !== 'string' || payload.sub === '') {
    throw new HttpError(401, 'invalid_id_token', 'Sign in again.');
  }
  return payload as IdTokenClaims;
}
