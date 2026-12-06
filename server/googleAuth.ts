import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  timingSafeEqual,
  verify as verifySignature,
  type JsonWebKey,
} from 'node:crypto';
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import type { Request, Response, Router } from 'express';
import type { PoolClient } from 'pg';
import { getPool, withTransaction, type Queryable } from './database.ts';
import {
  asyncHandler,
  cookieOptions,
  getCookie,
  hashSessionToken,
  HttpError,
  loginRateLimit,
} from './security.ts';
import {
  assertNotBlocked,
  checkSignupBurst,
  ensureDevice,
  type ClientContext,
} from './trust.ts';
import { parseSignupGrowth, saveSignupGrowth } from './acquisition.ts';
import { appBaseUrl, googleLinkedEmail, isProductionServer, sendMail } from './mailer.ts';
import { getLogger } from './logger.ts';
import { checkoutReturnPath } from '../shared/appRoute.ts';
import type { AuthUser } from '../src/types.ts';
import type { AccountPlan } from '../src/plans.ts';
import type { GoogleAuthErrorCode, GoogleAuthMode } from '../shared/googleAuth.ts';

export const OAUTH_STATE_COOKIE = 'casamia_oauth_state';
const OAUTH_STATE_TTL_MS = 10 * 60_000;
const OAUTH_FETCH_TIMEOUT_MS = 10_000;
const CLOCK_SKEW_SECONDS = 60;
const MAX_IAT_FUTURE_SECONDS = 300;
const DEFAULT_JWKS_TTL_MS = 300_000;

export interface GoogleOAuthEndpoints {
  authorizeUrl: string;
  tokenUrl: string;
  jwksUrl: string;
  issuers: readonly string[];
}

export const DEFAULT_GOOGLE_ENDPOINTS: GoogleOAuthEndpoints = {
  authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
  issuers: ['https://accounts.google.com', 'accounts.google.com'],
};

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface GoogleIdentityClaims {
  sub: string;
  email: string;
  emailVerified: true;
  name: string;
}

export interface GoogleAuthDeps {
  getCurrentUser: (req: Request) => Promise<AuthUser | null>;
  requireCurrentUser: (req: Request, allowPasswordChange?: boolean, allowUnverifiedEmail?: boolean) => Promise<AuthUser>;
  createSession: (res: Response, userId: string, queryable?: Queryable) => Promise<void>;
  recordUserIpEvent: (queryable: Queryable, userId: string, context: ClientContext, event: 'signup' | 'login' | 'invitation_signup') => Promise<void>;
  effectivePlanSql: (alias?: string) => string;
  normalizeEmail: (email: unknown) => string;
  endpoints?: GoogleOAuthEndpoints;
}

interface GoogleJwk extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
  kty?: string;
}

interface OAuthStateRow {
  state_hash: string;
  browser_nonce_hash: string;
  provider: 'google';
  mode: GoogleAuthMode;
  code_verifier: string;
  nonce: string;
  user_id: string | null;
  return_to: string | null;
  invitation_token_hash: string | null;
  signup_payload: unknown;
  dev_callback_origin: string | null;
}

interface ResolvedUserRow {
  id: string;
  name: string;
  email: string;
  is_active: boolean;
  is_guest: boolean;
  must_change_password: boolean;
  password_reset_expires_at: Date | null;
  email_verified_at: Date | null;
  onboarding_completed_at: Date | null;
  trial_used: boolean;
  plan: AccountPlan;
}

class GoogleFlowError extends Error {
  constructor(public readonly errorCode: GoogleAuthErrorCode) {
    super(errorCode);
  }
}

const jwksCache = new Map<string, { keys: GoogleJwk[]; expiresAt: number; fetchedAt: number }>();
const LOCAL_DEV_SUBDOMAIN_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.localhost$/i;

export function clearGoogleJwksCache() {
  jwksCache.clear();
}

/** Valida origem estritamente local para redirecionar o retorno do OAuth Google em desenvolvimento. */
export function parseLocalDevOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== 'localhost' && host !== '127.0.0.1' && !LOCAL_DEV_SUBDOMAIN_RE.test(host)) {
    return null;
  }
  return parsed.origin;
}

/**
 * Consulta o destino local (`portless`/worktree) gravado em `oauth_states` sem consumir o `state`,
 * retornando `null` em produção ou quando já estamos na origem correta.
 */
export async function resolveDevCallbackBounce(
  rawState: string,
  currentOrigin: string | null,
): Promise<string | null> {
  if (isProductionServer()) return null;
  if (rawState.length < 20 || rawState.length > 256) return null;
  const row = (await getPool().query<{ dev_callback_origin: string | null }>(
    'SELECT dev_callback_origin FROM oauth_states WHERE state_hash = $1 AND expires_at > now() LIMIT 1',
    [hashSessionToken(rawState)],
  )).rows[0];
  const target = parseLocalDevOrigin(row?.dev_callback_origin);
  if (!target || target === currentOrigin) return null;
  return target;
}

/**
 * Em desenvolvimento (ex.: `npm run dev:portless` em `http://casamia.localhost`), o Google Cloud Console
 * ainda exige `http://localhost:3000/api/auth/google/callback` porque recusa domínios `.localhost`.
 * Este relay loopback escuta na porta do callback configurado apenas em dev e devolve o usuário para a
 * worktree de origem sem consumir o `state` nem o cookie. Nunca roda em produção.
 */
export function startDevGoogleCallbackRelay(activePort: number): () => Promise<void> {
  if (isProductionServer()) return async () => {};
  const config = googleOAuthConfig();
  if (!config) return async () => {};

  let redirectUrl: URL;
  try {
    redirectUrl = new URL(config.redirectUri);
  } catch {
    return async () => {};
  }
  if (
    redirectUrl.protocol !== 'http:'
    || (redirectUrl.hostname !== 'localhost' && redirectUrl.hostname !== '127.0.0.1')
    || redirectUrl.pathname !== '/api/auth/google/callback'
  ) {
    return async () => {};
  }

  const relayPort = Number(redirectUrl.port || 80);
  if (!Number.isInteger(relayPort) || relayPort <= 0 || relayPort === activePort) {
    return async () => {};
  }

  const handleRelayRequest = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const reqUrl = new URL(req.url ?? '/', redirectUrl.origin);
      if (req.method !== 'GET' || reqUrl.pathname !== '/api/auth/google/callback') {
        const fallback = parseLocalDevOrigin(process.env.PORTLESS_URL);
        const hint = fallback
          ? `Relay local do OAuth Google ativo. Acesse o app em ${fallback}.`
          : 'Relay local do OAuth Google ativo apenas para /api/auth/google/callback.';
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(hint);
        return;
      }

      const rawState = reqUrl.searchParams.get('state') ?? '';
      const targetOrigin = await resolveDevCallbackBounce(rawState, redirectUrl.origin);
      if (targetOrigin) {
        res.writeHead(302, {
          Location: `${targetOrigin}/api/auth/google/callback${reqUrl.search}`,
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      const fallback = parseLocalDevOrigin(process.env.PORTLESS_URL);
      if (fallback) {
        res.writeHead(302, {
          Location: `${fallback}/login?auth_error=oauth_expired`,
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Sessão OAuth expirada.');
    } catch (err) {
      getLogger().warn({ event: 'auth.google.dev_relay_failed', err }, 'Falha no relay local de OAuth Google.');
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Erro ao redirecionar retorno OAuth local.');
    }
  };

  const servers: HttpServer[] = [];
  let logged = false;
  for (const bindHost of ['127.0.0.1', '::1'] as const) {
    const relayServer = createHttpServer((req, res) => {
      void handleRelayRequest(req, res);
    });
    relayServer.on('error', err => {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE' || code === 'EAFNOSUPPORT' || code === 'EADDRNOTAVAIL') {
        return;
      }
      getLogger().warn({ event: 'auth.google.dev_relay_error', bindHost, relayPort, err }, 'Erro no servidor do relay OAuth local.');
    });
    relayServer.on('listening', () => {
      if (logged) return;
      logged = true;
      getLogger().info(
        { event: 'auth.google.dev_relay_listening', relayPort, targetOrigin: process.env.PORTLESS_URL?.trim() || null },
        `Relay local do callback Google ativo em ${redirectUrl.origin}/api/auth/google/callback`,
      );
    });
    relayServer.listen(relayPort, bindHost);
    servers.push(relayServer);
  }

  return async () => {
    await Promise.allSettled(
      servers.map(
        relayServer =>
          new Promise<void>(resolve => {
            if (!relayServer.listening) {
              resolve();
              return;
            }
            relayServer.closeIdleConnections?.();
            relayServer.close(() => resolve());
          }),
      ),
    );
  };
}

export function googleOAuthConfig(env = process.env): GoogleOAuthConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;

  let redirectUri: string | null = null;
  const configuredRedirect = env.GOOGLE_REDIRECT_URI?.trim();
  if (configuredRedirect) {
    try {
      const parsed = new URL(configuredRedirect);
      if (['http:', 'https:'].includes(parsed.protocol)) {
        redirectUri = parsed.toString();
      }
    } catch {
      redirectUri = null;
    }
  }
  if (!redirectUri) {
    const base = appBaseUrl();
    if (!base) return null;
    redirectUri = `${base}/api/auth/google/callback`;
  }
  return { clientId, clientSecret, redirectUri };
}

export function sanitizeReturnTo(value: unknown, fallback = '/app'): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.length > 2048) return fallback;
  if (/[?#\\\u0000-\u0020\u007f]/.test(trimmed)) return fallback;
  if (trimmed === '/comecar') return '/comecar';
  return checkoutReturnPath(trimmed);
}

function pkceChallenge(verifier: string) {
  return createHash('sha256').update(verifier).digest('base64url');
}

function safeEqualStrings(left: string, right: string) {
  const leftBuf = Buffer.from(left, 'utf8');
  const rightBuf = Buffer.from(right, 'utf8');
  return leftBuf.length === rightBuf.length && timingSafeEqual(leftBuf, rightBuf);
}

function parseJsonSegment(segment: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseMaxAgeMs(cacheControl: string | null) {
  const match = cacheControl?.match(/max-age=(\d+)/i);
  if (!match) return DEFAULT_JWKS_TTL_MS;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds)) return DEFAULT_JWKS_TTL_MS;
  return Math.min(Math.max(seconds * 1000, 60_000), 3_600_000);
}

async function fetchJwksKeys(jwksUrl: string, forceRefresh: boolean): Promise<GoogleJwk[]> {
  const now = Date.now();
  const cached = jwksCache.get(jwksUrl);
  if (cached && !forceRefresh && cached.expiresAt > now) {
    return cached.keys;
  }
  if (cached && forceRefresh && now - cached.fetchedAt < 10_000) {
    return cached.keys;
  }
  const response = await fetch(jwksUrl, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Falha ao obter chaves públicas do Google (${response.status}).`);
  }
  const data = (await response.json()) as { keys?: unknown };
  const keys = Array.isArray(data.keys)
    ? data.keys.filter((entry): entry is GoogleJwk => Boolean(entry && typeof entry === 'object'))
    : [];
  if (keys.length === 0) {
    throw new Error('Conjunto de chaves públicas do Google vazio.');
  }
  jwksCache.set(jwksUrl, {
    keys,
    fetchedAt: now,
    expiresAt: now + parseMaxAgeMs(response.headers.get('cache-control')),
  });
  return keys;
}

function sanitizeGoogleName(rawName: unknown, rawGivenName: unknown, email: string) {
  const candidate = typeof rawName === 'string' && rawName.trim()
    ? rawName
    : typeof rawGivenName === 'string'
      ? rawGivenName
      : '';
  const cleaned = candidate.trim().replace(/\s+/g, ' ').slice(0, 80);
  if (cleaned.length >= 2) return cleaned;
  const prefix = email.split('@')[0]?.trim().slice(0, 80) ?? '';
  return prefix.length >= 2 ? prefix : 'Morador';
}

export async function verifyGoogleIdToken(
  idToken: string,
  options: {
    clientId: string;
    expectedNonce: string;
    endpoints?: GoogleOAuthEndpoints;
    nowMs?: number;
  },
): Promise<GoogleIdentityClaims> {
  const endpoints = options.endpoints ?? DEFAULT_GOOGLE_ENDPOINTS;
  const parts = idToken.split('.');
  if (parts.length !== 3 || parts.some(part => !part)) {
    throw new GoogleFlowError('oauth_failed');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = parseJsonSegment(headerB64);
  const payload = parseJsonSegment(payloadB64);
  if (!header || !payload) throw new GoogleFlowError('oauth_failed');

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new GoogleFlowError('oauth_failed');
  }

  let keys = await fetchJwksKeys(endpoints.jwksUrl, false);
  let jwk = keys.find(entry => entry.kid === header.kid && entry.kty === 'RSA');
  if (!jwk) {
    keys = await fetchJwksKeys(endpoints.jwksUrl, true);
    jwk = keys.find(entry => entry.kid === header.kid && entry.kty === 'RSA');
  }
  if (!jwk) throw new GoogleFlowError('oauth_failed');

  const keyObject = createPublicKey({ key: jwk, format: 'jwk' });
  const signatureValid = verifySignature(
    'RSA-SHA256',
    Buffer.from(`${headerB64}.${payloadB64}`, 'utf8'),
    keyObject,
    Buffer.from(sigB64, 'base64url'),
  );
  if (!signatureValid) throw new GoogleFlowError('oauth_failed');

  const iss = typeof payload.iss === 'string' ? payload.iss : '';
  if (!endpoints.issuers.includes(iss)) throw new GoogleFlowError('oauth_failed');

  const aud = payload.aud;
  const audValid = aud === options.clientId
    || (Array.isArray(aud) && aud.includes(options.clientId) && payload.azp === options.clientId);
  if (!audValid) throw new GoogleFlowError('oauth_failed');

  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp + CLOCK_SKEW_SECONDS <= nowSec) {
    throw new GoogleFlowError('oauth_expired');
  }
  if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) || payload.iat - MAX_IAT_FUTURE_SECONDS > nowSec) {
    throw new GoogleFlowError('oauth_failed');
  }
  if (typeof payload.nonce !== 'string' || !safeEqualStrings(payload.nonce, options.expectedNonce)) {
    throw new GoogleFlowError('oauth_failed');
  }
  if (typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 255) {
    throw new GoogleFlowError('oauth_failed');
  }
  if (payload.email_verified !== true) {
    throw new GoogleFlowError('unverified_email');
  }
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!email || !email.includes('@') || email.length > 254) {
    throw new GoogleFlowError('oauth_failed');
  }

  return {
    sub: payload.sub.trim(),
    email,
    emailVerified: true,
    name: sanitizeGoogleName(payload.name, payload.given_name, email),
  };
}

function errorRedirectPath(mode: GoogleAuthMode | undefined, returnTo: string | null | undefined, code: GoogleAuthErrorCode) {
  let target = '/login';
  if (mode === 'register') target = '/cadastro';
  else if (mode === 'invite') target = '/convite';
  else if (mode === 'link') target = sanitizeReturnTo(returnTo, '/app');
  return `${target}?auth_error=${encodeURIComponent(code)}`;
}

function mapBanToErrorCode(err: unknown): GoogleAuthErrorCode | null {
  if (!(err instanceof HttpError)) return null;
  if (err.code === 'AUTH_TEMPORARILY_BLOCKED') return 'auth_temporarily_blocked';
  if (err.code === 'ACCOUNT_BLOCKED') return 'account_blocked';
  return null;
}

function assertAccountAccessible(row: Pick<ResolvedUserRow, 'is_active' | 'must_change_password' | 'password_reset_expires_at'>) {
  if (!row.is_active) throw new GoogleFlowError('account_inactive');
  if (
    row.must_change_password
    && (!row.password_reset_expires_at || row.password_reset_expires_at.getTime() <= Date.now())
  ) {
    throw new GoogleFlowError('temp_password_expired');
  }
}

async function assertUserNotBanned(client: Queryable, userId: string) {
  try {
    await assertNotBlocked(client, { userId });
  } catch (err) {
    const banCode = mapBanToErrorCode(err);
    if (banCode) throw new GoogleFlowError(banCode);
    throw err;
  }
}

async function exchangeCodeForIdToken(
  code: string,
  codeVerifier: string,
  config: GoogleOAuthConfig,
  endpoints: GoogleOAuthEndpoints,
) {
  const body = new URLSearchParams({
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
  });

  const response = await fetch(endpoints.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
    signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new GoogleFlowError('oauth_failed');
  }
  const payload = (await response.json()) as { id_token?: unknown };
  if (typeof payload.id_token !== 'string' || !payload.id_token) {
    throw new GoogleFlowError('oauth_failed');
  }
  return payload.id_token;
}

function parseMode(value: unknown): GoogleAuthMode {
  if (value === 'register' || value === 'link' || value === 'invite') return value;
  return 'login';
}

export function registerGoogleAuthRoutes(router: Router, deps: GoogleAuthDeps) {
  const endpoints = deps.endpoints ?? DEFAULT_GOOGLE_ENDPOINTS;

  router.get('/auth/providers', (_req, res) => {
    res.json({ google: Boolean(googleOAuthConfig()) });
  });

  router.post('/auth/google/start', loginRateLimit(20), asyncHandler(async (req, res) => {
    const config = googleOAuthConfig();
    if (!config) {
      throw new HttpError(503, 'A entrada com o Google não está disponível agora.');
    }

    const mode = parseMode(req.body?.mode);
    const context = ensureDevice(req, res);
    await assertNotBlocked(getPool(), { ip: context.ip, deviceId: context.deviceId });

    let userId: string | null = null;
    if (mode === 'link') {
      const user = await deps.requireCurrentUser(req, false, false);
      const existingIdentity = await getPool().query(
        "SELECT 1 FROM user_identities WHERE user_id = $1 AND provider = 'google' LIMIT 1",
        [user.id],
      );
      if (existingIdentity.rowCount) {
        throw new HttpError(409, 'Sua conta já está conectada ao Google.');
      }
      userId = user.id;
    }

    let invitationTokenHash: string | null = null;
    let loginHint: string | null = null;
    if (mode === 'invite') {
      const token = typeof req.body?.invitationToken === 'string' ? req.body.invitationToken : '';
      if (token.length < 20 || token.length > 200) {
        throw new HttpError(400, 'Este convite expirou ou já foi usado. Peça um novo convite a quem convidou você.');
      }
      invitationTokenHash = hashSessionToken(token);
      const inv = await getPool().query<{ email: string }>(
        'SELECT email FROM enxoval_invitations WHERE token_hash = $1 AND expires_at > now() LIMIT 1',
        [invitationTokenHash],
      );
      if (!inv.rows[0]) {
        throw new HttpError(400, 'Este convite expirou ou já foi usado. Peça um novo convite a quem convidou você.');
      }
      loginHint = inv.rows[0].email;
    }

    const returnTo = mode === 'link' || mode === 'login' || mode === 'register'
      ? sanitizeReturnTo(req.body?.returnTo, '/app')
      : '/app';

    let signupPayload: Record<string, unknown> | null = null;
    if (mode === 'register' || mode === 'login' || mode === 'invite') {
      // Preserva apenas os campos sanitizados de aquisição e opt-in (nunca o corpo cru).
      const parsedGrowth = parseSignupGrowth(req.body);
      signupPayload = {
        emailMarketing: parsedGrowth.emailMarketing,
        acquisition: {
          touch: parsedGrowth.touch,
          adConsent: parsedGrowth.adConsent,
          gaClientId: parsedGrowth.gaClientId,
        },
      };
    }

    const state = randomBytes(32).toString('base64url');
    const browserNonce = randomBytes(32).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');

    let devCallbackOrigin: string | null = null;
    if (!isProductionServer()) {
      const originHeader = req.get('origin');
      const requestLocalOrigin = originHeader !== undefined
        ? parseLocalDevOrigin(originHeader)
        : (parseLocalDevOrigin(process.env.PORTLESS_URL)
          ?? parseLocalDevOrigin(`${req.protocol}://${req.get('host') ?? ''}`));
      try {
        const redirectOrigin = new URL(config.redirectUri).origin;
        if (requestLocalOrigin && requestLocalOrigin !== redirectOrigin) {
          devCallbackOrigin = requestLocalOrigin;
        }
      } catch {
        devCallbackOrigin = null;
      }
    }

    await getPool().query('DELETE FROM oauth_states WHERE expires_at <= now()');
    await getPool().query(`
      INSERT INTO oauth_states (
        state_hash, browser_nonce_hash, provider, mode, code_verifier, nonce,
        user_id, return_to, invitation_token_hash, signup_payload, dev_callback_origin, expires_at
      )
      VALUES ($1, $2, 'google', $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)
    `, [
      hashSessionToken(state),
      hashSessionToken(browserNonce),
      mode,
      codeVerifier,
      nonce,
      userId,
      returnTo,
      invitationTokenHash,
      signupPayload ? JSON.stringify(signupPayload) : null,
      devCallbackOrigin,
      new Date(Date.now() + OAUTH_STATE_TTL_MS),
    ]);

    res.cookie(OAUTH_STATE_COOKIE, browserNonce, {
      ...cookieOptions(),
      maxAge: OAUTH_STATE_TTL_MS,
    });

    const authUrl = new URL(endpoints.authorizeUrl);
    authUrl.searchParams.set('client_id', config.clientId);
    authUrl.searchParams.set('redirect_uri', config.redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('nonce', nonce);
    authUrl.searchParams.set('code_challenge', pkceChallenge(codeVerifier));
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('prompt', 'select_account');
    if (loginHint) authUrl.searchParams.set('login_hint', loginHint);

    res.json({ url: authUrl.toString() });
  }));

  router.get('/auth/google/callback', loginRateLimit(30), asyncHandler(async (req, res) => {
    const rawState = typeof req.query.state === 'string' ? req.query.state : '';
    if (!isProductionServer() && rawState) {
      const currentOrigin = parseLocalDevOrigin(`${req.protocol}://${req.get('host') ?? ''}`);
      const bounceOrigin = await resolveDevCallbackBounce(rawState, currentOrigin);
      if (bounceOrigin) {
        const qIndex = req.originalUrl.indexOf('?');
        const qs = qIndex >= 0 ? req.originalUrl.slice(qIndex) : '';
        res.redirect(302, `${bounceOrigin}/api/auth/google/callback${qs}`);
        return;
      }
    }

    const browserNonce = getCookie(req, OAUTH_STATE_COOKIE);
    res.clearCookie(OAUTH_STATE_COOKIE, cookieOptions());

    const rawCode = typeof req.query.code === 'string' ? req.query.code : '';
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';

    let oauthState: OAuthStateRow | null = null;
    if (rawState.length >= 20 && rawState.length <= 256) {
      const deleted = await getPool().query<OAuthStateRow>(
        'DELETE FROM oauth_states WHERE state_hash = $1 AND expires_at > now() RETURNING *',
        [hashSessionToken(rawState)],
      );
      oauthState = deleted.rows[0] ?? null;
    }

    if (oauthError === 'access_denied') {
      res.redirect(errorRedirectPath(oauthState?.mode, oauthState?.return_to, 'cancelled'));
      return;
    }
    if (oauthError) {
      res.redirect(errorRedirectPath(oauthState?.mode, oauthState?.return_to, 'oauth_failed'));
      return;
    }
    if (
      !oauthState
      || !browserNonce
      || !safeEqualStrings(hashSessionToken(browserNonce), oauthState.browser_nonce_hash)
    ) {
      res.redirect(errorRedirectPath(oauthState?.mode, oauthState?.return_to, 'oauth_expired'));
      return;
    }

    const config = googleOAuthConfig();
    if (!config) {
      res.redirect(errorRedirectPath(oauthState.mode, oauthState.return_to, 'oauth_unavailable'));
      return;
    }
    if (!rawCode) {
      res.redirect(errorRedirectPath(oauthState.mode, oauthState.return_to, 'oauth_failed'));
      return;
    }

    const context = ensureDevice(req, res);
    try {
      await assertNotBlocked(getPool(), { ip: context.ip, deviceId: context.deviceId });
    } catch (err) {
      const banCode = mapBanToErrorCode(err);
      if (banCode) {
        res.redirect(errorRedirectPath(oauthState.mode, oauthState.return_to, banCode));
        return;
      }
      throw err;
    }

    let identity: GoogleIdentityClaims;
    try {
      const idToken = await exchangeCodeForIdToken(rawCode, oauthState.code_verifier, config, endpoints);
      identity = await verifyGoogleIdToken(idToken, {
        clientId: config.clientId,
        expectedNonce: oauthState.nonce,
        endpoints,
      });
    } catch (err) {
      if (err instanceof GoogleFlowError) {
        res.redirect(errorRedirectPath(oauthState.mode, oauthState.return_to, err.errorCode));
        return;
      }
      getLogger().warn({ event: 'auth.google.exchange_failed', err }, 'Falha ao validar login com o Google.');
      res.redirect(errorRedirectPath(oauthState.mode, oauthState.return_to, 'oauth_failed'));
      return;
    }

    const safeReturnTo = sanitizeReturnTo(oauthState.return_to, '/app');

    if (oauthState.mode === 'link') {
      const signedIn = await deps.getCurrentUser(req);
      if (!signedIn || signedIn.id !== oauthState.user_id) {
        res.redirect(errorRedirectPath('link', safeReturnTo, 'session_mismatch'));
        return;
      }

      try {
        await withTransaction(async client => {
          await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [signedIn.id]);
          const bySub = await client.query<{ user_id: string }>(
            "SELECT user_id FROM user_identities WHERE provider = 'google' AND provider_user_id = $1 LIMIT 1",
            [identity.sub],
          );
          if (bySub.rows[0]) {
            if (bySub.rows[0].user_id !== signedIn.id) throw new GoogleFlowError('google_already_linked');
            await client.query(
              "UPDATE user_identities SET email = $2, email_verified = true, last_used_at = now() WHERE user_id = $1 AND provider = 'google'",
              [signedIn.id, identity.email],
            );
            return;
          }
          const byUser = await client.query(
            "SELECT 1 FROM user_identities WHERE user_id = $1 AND provider = 'google' LIMIT 1",
            [signedIn.id],
          );
          if (byUser.rowCount) throw new GoogleFlowError('google_slot_taken');
          await client.query(`
            INSERT INTO user_identities (id, user_id, provider, provider_user_id, email, email_verified)
            VALUES ($1, $2, 'google', $3, $4, true)
          `, [randomUUID(), signedIn.id, identity.sub, identity.email]);
        });
      } catch (err) {
        if (err instanceof GoogleFlowError) {
          res.redirect(errorRedirectPath('link', safeReturnTo, err.errorCode));
          return;
        }
        throw err;
      }

      res.redirect(`${safeReturnTo}?auth_notice=google_linked`);
      return;
    }

    if (oauthState.mode === 'invite') {
      let inviteResult: {
        enxovalId: string;
        mustChangePassword: boolean;
        notifyGoogleLinked: { to: string; name: string; googleEmail: string } | null;
      };
      try {
        inviteResult = await withTransaction(async client => {
          if (!oauthState.invitation_token_hash) throw new GoogleFlowError('invite_invalid');
          const invQuery = await client.query<{ id: string; enxoval_id: string; email: string; invited_by: string | null }>(
            `SELECT id, enxoval_id, email, invited_by FROM enxoval_invitations
             WHERE token_hash = $1 AND expires_at > now() FOR UPDATE`,
            [oauthState.invitation_token_hash],
          );
          const invitation = invQuery.rows[0];
          if (!invitation) throw new GoogleFlowError('invite_invalid');
          if (identity.email !== deps.normalizeEmail(invitation.email)) {
            throw new GoogleFlowError('invite_email_mismatch');
          }

          const bySub = await client.query<{ user_id: string }>(
            "SELECT user_id FROM user_identities WHERE provider = 'google' AND provider_user_id = $1 LIMIT 1",
            [identity.sub],
          );
          const byEmail = await client.query<ResolvedUserRow>(
            `SELECT id, name, email, is_active, is_guest, must_change_password, password_reset_expires_at,
                    email_verified_at, onboarding_completed_at, trial_used, ${deps.effectivePlanSql()} AS plan
             FROM users WHERE email = $1 FOR UPDATE`,
            [invitation.email],
          );
          const existingUser = byEmail.rows[0];

          let userId: string;
          let mustChangePassword = false;
          let notifyGoogleLinked: { to: string; name: string; googleEmail: string } | null = null;
          if (existingUser) {
            assertAccountAccessible(existingUser);
            await assertUserNotBanned(client, existingUser.id);
            if (bySub.rows[0] && bySub.rows[0].user_id !== existingUser.id) {
              throw new GoogleFlowError('google_already_linked');
            }
            const userGoogle = await client.query<{ id: string; provider_user_id: string }>(
              "SELECT id, provider_user_id FROM user_identities WHERE user_id = $1 AND provider = 'google' LIMIT 1",
              [existingUser.id],
            );
            if (userGoogle.rows[0] && userGoogle.rows[0].provider_user_id !== identity.sub) {
              throw new GoogleFlowError('google_slot_taken');
            }

            userId = existingUser.id;
            if (!existingUser.email_verified_at && !userGoogle.rows[0]) {
              // Conta ainda não havia confirmado o e-mail: invalida credencial anterior (pre-account takeover).
              await client.query(`
                UPDATE users
                SET name = $2, password_hash = NULL, must_change_password = false, password_reset_expires_at = NULL,
                    email_verified_at = now(), last_login_at = now(), updated_at = now()
                WHERE id = $1
              `, [userId, identity.name]);
              await client.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
              await client.query('DELETE FROM password_reset_tokens WHERE user_id = $1', [userId]);
              await client.query('DELETE FROM email_verification_tokens WHERE user_id = $1', [userId]);
            } else {
              mustChangePassword = existingUser.must_change_password;
              await client.query(
                'UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()), last_login_at = now() WHERE id = $1',
                [userId],
              );
              if (!userGoogle.rows[0] && existingUser.email_verified_at) {
                notifyGoogleLinked = { to: existingUser.email, name: existingUser.name, googleEmail: identity.email };
              }
            }

            if (userGoogle.rows[0]) {
              await client.query(
                'UPDATE user_identities SET email = $2, email_verified = true, last_used_at = now() WHERE id = $1',
                [userGoogle.rows[0].id, identity.email],
              );
            } else {
              await client.query(`
                INSERT INTO user_identities (id, user_id, provider, provider_user_id, email, email_verified)
                VALUES ($1, $2, 'google', $3, $4, true)
              `, [randomUUID(), userId, identity.sub, identity.email]);
            }

            await deps.recordUserIpEvent(client, userId, context, 'login');
            await deps.createSession(res, userId, client);
          } else {
            if (bySub.rows[0]) throw new GoogleFlowError('invite_email_mismatch');
            userId = randomUUID();
            await client.query(`
              INSERT INTO users (id, name, email, password_hash, is_guest, last_login_at, email_verified_at)
              VALUES ($1, $2, $3, NULL, true, now(), now())
            `, [userId, identity.name, invitation.email]);
            await client.query(`
              INSERT INTO user_identities (id, user_id, provider, provider_user_id, email, email_verified)
              VALUES ($1, $2, 'google', $3, $4, true)
            `, [randomUUID(), userId, identity.sub, identity.email]);
            await deps.recordUserIpEvent(client, userId, context, 'invitation_signup');
            await saveSignupGrowth(client, userId, oauthState.signup_payload, 'convite');
            await deps.createSession(res, userId, client);
          }

          await client.query(`
            INSERT INTO enxoval_members (enxoval_id, user_id, role, invited_by)
            VALUES ($1, $2, 'editor', $3)
            ON CONFLICT (enxoval_id, user_id) DO NOTHING
          `, [invitation.enxoval_id, userId, invitation.invited_by]);
          await client.query('DELETE FROM enxoval_invitations WHERE id = $1', [invitation.id]);

          return { enxovalId: invitation.enxoval_id, mustChangePassword, notifyGoogleLinked };
        });
      } catch (err) {
        if (err instanceof GoogleFlowError) {
          res.redirect(errorRedirectPath('invite', null, err.errorCode));
          return;
        }
        throw err;
      }

      if (inviteResult.notifyGoogleLinked) {
        void sendMail(googleLinkedEmail(inviteResult.notifyGoogleLinked)).catch(err =>
          getLogger().error({ event: 'auth.google_linked_email_failed', err }, 'Falha ao enviar o aviso de conexão com o Google.'));
      }
      if (inviteResult.mustChangePassword) {
        res.redirect('/change-password?auth=google_invite');
        return;
      }
      res.redirect(`/app/${encodeURIComponent(inviteResult.enxovalId)}?auth=google_invite`);
      return;
    }

    // Fluxo padrão: login ou register
    let outcome: {
      isNewSignup: boolean;
      mustChangePassword: boolean;
      needsOnboarding: boolean;
      notifyGoogleLinked: { to: string; name: string; googleEmail: string } | null;
    };

    try {
      outcome = await withTransaction(async client => {
        const bySub = await client.query<ResolvedUserRow & { identity_id: string }>(`
          SELECT ui.id AS identity_id, u.id, u.name, u.email, u.is_active, u.is_guest,
                 u.must_change_password, u.password_reset_expires_at, u.email_verified_at,
                 u.onboarding_completed_at, u.trial_used, ${deps.effectivePlanSql('u')} AS plan
          FROM user_identities ui
          INNER JOIN users u ON u.id = ui.user_id
          WHERE ui.provider = 'google' AND ui.provider_user_id = $1
          LIMIT 1
          FOR UPDATE OF u
        `, [identity.sub]);

        if (bySub.rows[0]) {
          const user = bySub.rows[0];
          assertAccountAccessible(user);
          await assertUserNotBanned(client, user.id);

          await client.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at <= now()', [user.id]);
          await client.query(
            'UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()), last_login_at = now() WHERE id = $1',
            [user.id],
          );
          await client.query(
            'UPDATE user_identities SET email = $2, email_verified = true, last_used_at = now() WHERE id = $1',
            [user.identity_id, identity.email],
          );
          await deps.recordUserIpEvent(client, user.id, context, 'login');
          await deps.createSession(res, user.id, client);

          const enxovalCount = (await client.query<{ total: number }>(
            'SELECT COUNT(*)::int AS total FROM enxoval_members WHERE user_id = $1',
            [user.id],
          )).rows[0]?.total ?? 0;

          return {
            isNewSignup: false,
            mustChangePassword: user.must_change_password,
            needsOnboarding: !user.is_guest && !user.must_change_password && !user.onboarding_completed_at
              && !user.trial_used && user.plan === 'free' && enxovalCount === 0,
            notifyGoogleLinked: null,
          };
        }

        const byEmail = await client.query<ResolvedUserRow>(`
          SELECT id, name, email, is_active, is_guest, must_change_password, password_reset_expires_at,
                 email_verified_at, onboarding_completed_at, trial_used, ${deps.effectivePlanSql()} AS plan
          FROM users
          WHERE email = $1
          LIMIT 1
          FOR UPDATE
        `, [identity.email]);

        if (byEmail.rows[0]) {
          const user = byEmail.rows[0];
          assertAccountAccessible(user);
          await assertUserNotBanned(client, user.id);

          const existingGoogle = await client.query(
            "SELECT 1 FROM user_identities WHERE user_id = $1 AND provider = 'google' LIMIT 1",
            [user.id],
          );
          if (existingGoogle.rowCount) {
            throw new GoogleFlowError('google_slot_taken');
          }

          let notifyGoogleLinked: { to: string; name: string; googleEmail: string } | null = null;
          if (!user.email_verified_at) {
            // Conta criada sem confirmar o e-mail: invalida a senha/sessões antigas contra pre-account takeover.
            await client.query(`
              UPDATE users
              SET name = $2, password_hash = NULL, must_change_password = false, password_reset_expires_at = NULL,
                  email_verified_at = now(), last_login_at = now(), updated_at = now()
              WHERE id = $1
            `, [user.id, identity.name]);
            await client.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
            await client.query('DELETE FROM password_reset_tokens WHERE user_id = $1', [user.id]);
            await client.query('DELETE FROM email_verification_tokens WHERE user_id = $1', [user.id]);
          } else {
            await client.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
            notifyGoogleLinked = { to: user.email, name: user.name, googleEmail: identity.email };
          }

          await client.query(`
            INSERT INTO user_identities (id, user_id, provider, provider_user_id, email, email_verified)
            VALUES ($1, $2, 'google', $3, $4, true)
          `, [randomUUID(), user.id, identity.sub, identity.email]);
          await client.query('DELETE FROM sessions WHERE user_id = $1 AND expires_at <= now()', [user.id]);
          await deps.recordUserIpEvent(client, user.id, context, 'login');
          await deps.createSession(res, user.id, client);

          const enxovalCount = (await client.query<{ total: number }>(
            'SELECT COUNT(*)::int AS total FROM enxoval_members WHERE user_id = $1',
            [user.id],
          )).rows[0]?.total ?? 0;

          return {
            isNewSignup: false,
            mustChangePassword: Boolean(user.email_verified_at) && user.must_change_password,
            needsOnboarding: !user.is_guest && !(Boolean(user.email_verified_at) && user.must_change_password)
              && !user.onboarding_completed_at && !user.trial_used && user.plan === 'free' && enxovalCount === 0,
            notifyGoogleLinked,
          };
        }

        // Cadastro novo com Google: e-mail já vem confirmado pelo Google.
        const userId = randomUUID();
        await client.query(`
          INSERT INTO users (id, name, email, password_hash, last_login_at, email_verified_at)
          VALUES ($1, $2, $3, NULL, now(), now())
        `, [userId, identity.name, identity.email]);
        await client.query(`
          INSERT INTO user_identities (id, user_id, provider, provider_user_id, email, email_verified)
          VALUES ($1, $2, 'google', $3, $4, true)
        `, [randomUUID(), userId, identity.sub, identity.email]);
        await deps.recordUserIpEvent(client, userId, context, 'signup');
        await saveSignupGrowth(client, userId, oauthState.signup_payload, 'cadastro');
        await deps.createSession(res, userId, client);

        return {
          isNewSignup: true,
          mustChangePassword: false,
          needsOnboarding: true,
          notifyGoogleLinked: null,
        };
      });
    } catch (err) {
      if (err instanceof GoogleFlowError) {
        res.redirect(errorRedirectPath(oauthState.mode, safeReturnTo, err.errorCode));
        return;
      }
      throw err;
    }

    if (outcome.isNewSignup) {
      void checkSignupBurst(context.ip).catch(err =>
        getLogger().error({ event: 'security.signup_burst_check_failed', err }, 'Falha ao verificar rajada de cadastros.'));
    }
    if (outcome.notifyGoogleLinked) {
      void sendMail(googleLinkedEmail(outcome.notifyGoogleLinked)).catch(err =>
        getLogger().error({ event: 'auth.google_linked_email_failed', err }, 'Falha ao enviar o aviso de conexão com o Google.'));
    }

    if (outcome.mustChangePassword) {
      res.redirect('/change-password?auth=google_login');
      return;
    }
    if (outcome.needsOnboarding) {
      res.redirect(`/comecar?auth=${outcome.isNewSignup ? 'google_signup' : 'google_login'}`);
      return;
    }
    res.redirect(`${safeReturnTo}?auth=${outcome.isNewSignup ? 'google_signup' : 'google_login'}`);
  }));
}
