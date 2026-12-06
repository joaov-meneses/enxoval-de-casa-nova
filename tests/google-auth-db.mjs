// Teste de integração com PostgreSQL real para autenticação com o Google (OAuth 2.0 + OIDC + PKCE).
// Sobe um provedor OIDC/JWKS falso local (127.0.0.1) para validar JWT RS256, PKCE S256, state/nonce,
// auto-link, proteção contra pre-account takeover, bloqueios (Fase 9), vínculo no perfil e convites.
// Usa um schema descartável e MAIL_DRIVER=memory. Rodar: npm run test:google-auth-db
import assert from "node:assert/strict";
import {
  createHash,
  createSign,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import http from "node:http";
import express from "express";
import pg from "pg";
import { strongPassword } from "./strongPassword.mjs";

process.env.MAIL_DRIVER = "memory";
process.env.APP_URL = "https://app.example.invalid";
process.env.COOKIE_SECURE = "false";
process.env.EMAIL_VERIFICATION_REQUIRED = "false";
process.env.ADMIN_LOGIN = "gestor-google-teste";
process.env.ADMIN_PASSWORD = randomBytes(24).toString("base64url");

const { getPool } = await import("../server/database.ts");
const { migrateDatabase } = await import("../server/migrations.ts");
const { registerApiRoutes } = await import("../server/routes.ts");
const { mailOutbox } = await import("../server/mailer.ts");
const {
  clearGoogleJwksCache,
  OAUTH_STATE_COOKIE,
  parseLocalDevOrigin,
  resolveDevCallbackBounce,
  startDevGoogleCallbackRelay,
} = await import("../server/googleAuth.ts");

// database.ts carrega .env via dotenv; zera as variáveis do Google antes do primeiro cenário.
delete process.env.GOOGLE_CLIENT_ID;
delete process.env.GOOGLE_CLIENT_SECRET;
delete process.env.GOOGLE_REDIRECT_URI;
clearGoogleJwksCache();

if (!process.env.DATABASE_URL)
  throw new Error("Configure DATABASE_URL para o teste PostgreSQL.");
const originalUrl = new URL(process.env.DATABASE_URL);
const sslMode = originalUrl.searchParams.get("sslmode");
const ssl =
  process.env.DATABASE_SSL === "true" ||
  (process.env.DATABASE_SSL !== "false" &&
    ["require", "verify-full"].includes(sslMode));
const control = new pg.Pool({
  connectionString: originalUrl.toString(),
  ssl: ssl ? { rejectUnauthorized: false } : undefined,
});
const schema = `casamia_google_auth_test_${randomUUID().replaceAll("-", "")}`;
let server;
let oidcServer;
let stopRelay;
let created = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitForMail(count, timeout = 4000) {
  const start = Date.now();
  while (mailOutbox.length < count && Date.now() - start < timeout) {
    await sleep(25);
  }
  return mailOutbox.length;
}

function sha256Base64Url(value) {
  return createHash("sha256").update(value).digest("base64url");
}

// Chaves RSA locais para assinar os ID tokens no mock OIDC/JWKS.
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const { privateKey: untrustedPrivateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const publicJwk = {
  ...publicKey.export({ format: "jwk" }),
  kid: "google-test-k1",
  alg: "RS256",
  use: "sig",
};

function signJwt(payload, options = {}) {
  const header = {
    alg: options.alg ?? "RS256",
    typ: "JWT",
    kid: options.kid ?? publicJwk.kid,
  };
  const headerB64 = Buffer.from(JSON.stringify(header)).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signingInput = `${headerB64}.${payloadB64}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const sig = signer.sign(options.signingKey ?? privateKey).toString("base64url");
  return `${signingInput}.${options.corruptSignature ? `${sig}x` : sig}`;
}

const pendingCodes = new Map();
let mockIssuerUrl = "";
let nextTokenConfig = null;

try {
  // Mock OIDC/JWKS server (apenas loopback)
  oidcServer = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", mockIssuerUrl || "http://127.0.0.1");
    if (req.method === "GET" && reqUrl.pathname === "/jwks") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=300",
      });
      res.end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/token") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      const code = params.get("code") ?? "";
      const codeVerifier = params.get("code_verifier") ?? "";
      const grantType = params.get("grant_type") ?? "";
      const clientId = params.get("client_id") ?? "";
      const clientSecret = params.get("client_secret") ?? "";

      const entry = pendingCodes.get(code);
      pendingCodes.delete(code);

      if (entry?.tokenHttpError) {
        res.writeHead(entry.tokenHttpError, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }

      assert.equal(grantType, "authorization_code");
      assert.equal(clientId, process.env.GOOGLE_CLIENT_ID);
      assert.equal(clientSecret, process.env.GOOGLE_CLIENT_SECRET);
      assert.ok(entry, `codigo OAuth inesperado: ${code}`);
      assert.equal(
        sha256Base64Url(codeVerifier),
        entry.codeChallenge,
        "code_verifier recebido em /token deve bater com code_challenge enviado em authorizeUrl",
      );

      const nowSec = Math.floor(Date.now() / 1000);
      const claims = {
        iss: entry.iss ?? "https://accounts.google.com",
        aud: entry.aud ?? process.env.GOOGLE_CLIENT_ID,
        ...(entry.azp ? { azp: entry.azp } : {}),
        sub: entry.sub,
        email: entry.email,
        email_verified: entry.emailVerified ?? true,
        name: entry.name ?? "Usuário Google",
        nonce: entry.nonce ?? entry.expectedNonce,
        iat: entry.iat ?? nowSec,
        exp: entry.exp ?? nowSec + 300,
      };
      const idToken = signJwt(claims, {
        kid: entry.kid,
        alg: entry.alg,
        signingKey: entry.signingKey,
        corruptSignature: entry.corruptSignature,
      });

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ id_token: idToken, token_type: "Bearer" }));
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise((resolve) => oidcServer.listen(0, "127.0.0.1", resolve));
  const oidcPort = oidcServer.address().port;
  mockIssuerUrl = `http://127.0.0.1:${oidcPort}`;
  const googleEndpoints = {
    authorizeUrl: `${mockIssuerUrl}/authorize`,
    tokenUrl: `${mockIssuerUrl}/token`,
    jwksUrl: `${mockIssuerUrl}/jwks`,
    issuers: ["https://accounts.google.com", "accounts.google.com"],
  };

  await control.query(`CREATE SCHEMA "${schema}"`);
  created = true;
  originalUrl.searchParams.set("options", `-c search_path=${schema}`);
  process.env.DATABASE_URL = originalUrl.toString();
  await migrateDatabase();

  const app = express();
  app.set("trust proxy", true);
  app.use(express.json({ limit: "1mb" }));
  registerApiRoutes(app, { googleEndpoints });
  server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const query = async (sql, params = []) =>
    (await getPool().query(sql, params)).rows;

  function applySetCookies(jar, response) {
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attrs] = header.split(";").map((part) => part.trim());
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const cleared =
        !value ||
        attrs.some(
          (attr) =>
            /^max-age=0$/i.test(attr) ||
            /^expires=Thu, 01 Jan 1970/i.test(attr),
        );
      if (cleared) jar.delete(name);
      else jar.set(name, value);
    }
  }

  function agent(ip) {
    const jar = new Map();
    return {
      jar,
      ip,
      async call(path, method = "GET", body) {
        const response = await fetch(`${base}/api${path}`, {
          method,
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": this.ip,
            Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        applySetCookies(jar, response);
        const text = await response.text();
        let data;
        try {
          data = text ? JSON.parse(text) : undefined;
        } catch {
          data = text;
        }
        return { status: response.status, data };
      },
      async getRedirect(pathWithQuery) {
        const response = await fetch(`${base}/api${pathWithQuery}`, {
          method: "GET",
          redirect: "manual",
          headers: {
            "X-Forwarded-For": this.ip,
            Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
          },
        });
        applySetCookies(jar, response);
        let data;
        if (response.status < 300 || response.status >= 400) {
          const text = await response.text();
          try {
            data = text ? JSON.parse(text) : undefined;
          } catch {
            data = text;
          }
        }
        return {
          status: response.status,
          location: response.headers.get("location") ?? "",
          data,
        };
      },
    };
  }

  async function runGoogleFlow(actor, startPayload, tokenOverrides = {}, callbackOverrides = {}) {
    const start = await actor.call("/auth/google/start", "POST", startPayload);
    if (start.status !== 200) return { start, callback: null };
    assert.ok(actor.jar.get(OAUTH_STATE_COOKIE), "deve gravar cookie HttpOnly de estado OAuth");
    const authUrl = new URL(start.data.url);
    assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(authUrl.searchParams.get("scope"), "openid email profile");
    assert.equal(authUrl.searchParams.get("response_type"), "code");
    const state = authUrl.searchParams.get("state");
    const expectedNonce = authUrl.searchParams.get("nonce");
    const codeChallenge = authUrl.searchParams.get("code_challenge");

    if (callbackOverrides.tamperCookie) {
      actor.jar.set(OAUTH_STATE_COOKIE, "cookie-diferente-csrf-test-12345");
    }
    if (callbackOverrides.dropCookie) {
      actor.jar.delete(OAUTH_STATE_COOKIE);
    }

    const code = `code_${randomUUID()}`;
    pendingCodes.set(code, {
      codeChallenge,
      expectedNonce,
      ...nextTokenConfig,
      ...tokenOverrides,
    });
    nextTokenConfig = null;

    const queryParams = new URLSearchParams();
    if (callbackOverrides.error) {
      queryParams.set("error", callbackOverrides.error);
      if (state) queryParams.set("state", callbackOverrides.state ?? state);
    } else {
      if (callbackOverrides.code !== null) queryParams.set("code", callbackOverrides.code ?? code);
      queryParams.set("state", callbackOverrides.state ?? state);
    }

    const callback = await actor.getRedirect(`/auth/google/callback?${queryParams.toString()}`);
    assert.equal(actor.jar.has(OAUTH_STATE_COOKIE), false, "cookie de estado OAuth deve ser limpo no callback");
    return { start, authUrl, state, expectedNonce, code, callback };
  }

  // ---------------------------------------------------------------------------
  // 1. /auth/providers desabilitado vs habilitado
  // ---------------------------------------------------------------------------
  {
    const guest = agent("198.51.100.1");
    const disabledProviders = await guest.call("/auth/providers");
    assert.equal(disabledProviders.status, 200);
    assert.deepEqual(disabledProviders.data, { google: false });

    const blockedStart = await guest.call("/auth/google/start", "POST", { mode: "login" });
    assert.equal(blockedStart.status, 503);
    assert.match(blockedStart.data.error, /Google não está disponível/i);

    process.env.GOOGLE_CLIENT_ID = "casamia-test-client.apps.googleusercontent.com";
    process.env.GOOGLE_CLIENT_SECRET = "casamia-test-secret";
    process.env.GOOGLE_REDIRECT_URI = `${base}/api/auth/google/callback`;

    const enabledProviders = await guest.call("/auth/providers");
    assert.equal(enabledProviders.status, 200);
    assert.deepEqual(enabledProviders.data, { google: true });
    console.log("PASS 1: /api/auth/providers reflete configuração e 503 quando desligado.");
  }

  // ---------------------------------------------------------------------------
  // 2. Cadastro novo com Google (e-mail verificado, sem senha, marketing + growth)
  // ---------------------------------------------------------------------------
  const novaSub = "google-sub-nova-001";
  const novaEmail = "nova.google@example.invalid";
  const novaActor = agent("198.51.100.2");
  let novaUserId = "";
  {
    const { authUrl, callback } = await runGoogleFlow(
      novaActor,
      {
        mode: "register",
        emailMarketing: true,
        acquisition: {
          touch: {
            source: "instagram",
            medium: "social",
            campaign: "enxoval-2026",
          },
        },
      },
      {
        sub: novaSub,
        email: novaEmail,
        name: "Marina Google",
      },
    );
    assert.equal(authUrl.searchParams.get("client_id"), process.env.GOOGLE_CLIENT_ID);
    assert.equal(authUrl.searchParams.get("redirect_uri"), process.env.GOOGLE_REDIRECT_URI);
    assert.equal(callback.status, 302);
    assert.equal(callback.location, "/comecar?auth=google_signup");

    const boot = await novaActor.call("/bootstrap");
    assert.equal(boot.status, 200);
    assert.equal(boot.data.user.email, novaEmail);
    assert.equal(boot.data.user.name, "Marina Google");
    assert.equal(boot.data.user.emailVerified, true);
    novaUserId = boot.data.user.id;

    const [dbUser] = await query(
      "SELECT password_hash, email_verified_at, acq_source, acq_medium, acq_campaign, marketing_consent_at, marketing_consent_source FROM users WHERE id = $1",
      [novaUserId],
    );
    assert.equal(dbUser.password_hash, null);
    assert.ok(dbUser.email_verified_at);
    assert.equal(dbUser.acq_source, "instagram");
    assert.equal(dbUser.acq_medium, "social");
    assert.equal(dbUser.acq_campaign, "enxoval-2026");
    assert.ok(dbUser.marketing_consent_at);
    assert.equal(dbUser.marketing_consent_source, "cadastro");

    const [identityRow] = await query(
      "SELECT provider, provider_user_id, email, email_verified FROM user_identities WHERE user_id = $1",
      [novaUserId],
    );
    assert.deepEqual(identityRow, {
      provider: "google",
      provider_user_id: novaSub,
      email: novaEmail,
      email_verified: true,
    });

    const prof = await novaActor.call("/profile");
    assert.equal(prof.status, 200);
    assert.equal(prof.data.hasPassword, false);
    assert.deepEqual(prof.data.google, {
      available: true,
      connected: true,
      email: novaEmail,
    });
    console.log("PASS 2: cadastro com Google cria usuário verificado sem senha e persiste identidade + marketing + UTM.");
  }

  // ---------------------------------------------------------------------------
  // 3. Login recorrente pelo sub (mesmo se o e-mail do Google mudar) + sanitizeReturnTo
  // ---------------------------------------------------------------------------
  {
    const returningActor = agent("198.51.100.3");
    const updatedGoogleEmail = "marina.novo.dominio@example.invalid";
    const { callback } = await runGoogleFlow(
      returningActor,
      { mode: "login", returnTo: "//evil.example/roubo" },
      { sub: novaSub, email: updatedGoogleEmail, name: "Marina Google" },
    );
    assert.equal(callback.status, 302);
    // Ainda precisa de onboarding -> vai para /comecar?auth=google_login
    assert.equal(callback.location, "/comecar?auth=google_login");

    const boot = await returningActor.call("/bootstrap");
    assert.equal(boot.status, 200);
    assert.equal(boot.data.user.id, novaUserId, "mesmo user_id pelo sub mesmo com e-mail alterado");

    const [identityRow] = await query(
      "SELECT email FROM user_identities WHERE user_id = $1 AND provider = 'google'",
      [novaUserId],
    );
    assert.equal(identityRow.email, updatedGoogleEmail);
    const totalUsers = await query("SELECT count(*)::int AS n FROM users WHERE id = $1", [novaUserId]);
    assert.equal(totalUsers[0].n, 1);

    // Após concluir onboarding, returnTo válido é respeitado e returnTo externo cai em /app
    await query("UPDATE users SET onboarding_completed_at = now() WHERE id = $1", [novaUserId]);
    const actorValidReturn = agent("198.51.100.4");
    const okReturn = await runGoogleFlow(
      actorValidReturn,
      { mode: "login", returnTo: "/app/loja" },
      { sub: novaSub, email: updatedGoogleEmail },
    );
    assert.equal(okReturn.callback.location, "/app/loja?auth=google_login");

    const evilReturn = await runGoogleFlow(
      actorValidReturn,
      { mode: "login", returnTo: "https://evil.example/phish" },
      { sub: novaSub, email: updatedGoogleEmail },
    );
    assert.equal(evilReturn.callback.location, "/app?auth=google_login");
    console.log("PASS 3: login recorrente por sub mantém conta e sanitizeReturnTo bloqueia open redirect.");
  }

  // ---------------------------------------------------------------------------
  // 4. Login por senha em conta Google-only retorna 401 sem erro 500
  // ---------------------------------------------------------------------------
  {
    const pwAttempt = await agent("198.51.100.5").call("/auth/login", "POST", {
      email: novaEmail,
      password: strongPassword(),
    });
    assert.equal(pwAttempt.status, 401);

    const changeWithoutPw = await novaActor.call("/auth/change-password", "POST", {
      currentPassword: strongPassword(),
      newPassword: strongPassword(),
    });
    assert.equal(changeWithoutPw.status, 400);
    console.log("PASS 4: conta apenas-Google recusa login por senha com 401 e change-password com 400.");
  }

  // ---------------------------------------------------------------------------
  // 5. Auto-link seguro em conta verificada por senha + envio do aviso googleLinkedEmail
  // ---------------------------------------------------------------------------
  const verifiedEmail = "verificada.senha@example.invalid";
  const verifiedPassword = strongPassword();
  const verifiedSub = "google-sub-verificada-002";
  {
    const userAgent = agent("198.51.100.6");
    const reg = await userAgent.call("/auth/register", "POST", {
      name: "Clara Verificada",
      email: verifiedEmail,
      password: verifiedPassword,
    });
    assert.equal(reg.status, 201);
    const userId = reg.data.user.id;
    await query("UPDATE users SET email_verified_at = now(), onboarding_completed_at = now() WHERE id = $1", [userId]);

    const outboxBefore = mailOutbox.length;
    const googleAgent = agent("198.51.100.7");
    const { callback } = await runGoogleFlow(
      googleAgent,
      { mode: "login" },
      { sub: verifiedSub, email: verifiedEmail, name: "Clara G." },
    );
    assert.equal(callback.status, 302);
    assert.equal(callback.location, "/app?auth=google_login");

    assert.equal(await waitForMail(outboxBefore + 1), outboxBefore + 1);
    const alertMail = mailOutbox[outboxBefore];
    assert.equal(alertMail.to, verifiedEmail);
    assert.match(alertMail.subject, /Google conectada/i);

    const boot = await googleAgent.call("/bootstrap");
    assert.equal(boot.data.user.id, userId);

    // Senha antiga continua entrando normalmente
    const pwLogin = await agent("198.51.100.8").call("/auth/login", "POST", {
      email: verifiedEmail,
      password: verifiedPassword,
    });
    assert.equal(pwLogin.status, 200);
    assert.equal(pwLogin.data.user.id, userId);

    const prof = await googleAgent.call("/profile");
    assert.equal(prof.data.hasPassword, true);
    assert.equal(prof.data.google.connected, true);
    console.log("PASS 5: auto-link em conta já verificada mantém senha e envia e-mail de alerta.");
  }

  // ---------------------------------------------------------------------------
  // 6. Proteção contra pre-account takeover (conta não verificada pré-criada)
  // ---------------------------------------------------------------------------
  {
    const victimEmail = "vitima.nao.verificada@example.invalid";
    const attackerPassword = strongPassword();
    const attacker = agent("198.51.100.9");
    const preCreated = await attacker.call("/auth/register", "POST", {
      name: "Nome Atacante",
      email: victimEmail,
      password: attackerPassword,
    });
    assert.equal(preCreated.status, 201);
    const victimUserId = preCreated.data.user.id;
    // Simula tokens antigos de reset/verificação e garante email_verified_at NULL
    await query("UPDATE users SET email_verified_at = NULL WHERE id = $1", [victimUserId]);
    await query(
      "INSERT INTO email_verification_tokens (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')",
      [randomUUID(), victimUserId, randomBytes(32).toString("hex")],
    );
    await query(
      "INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')",
      [randomUUID(), victimUserId, randomBytes(32).toString("hex")],
    );
    assert.equal((await attacker.call("/bootstrap")).status, 200);

    const outboxBefore = mailOutbox.length;
    const victim = agent("198.51.100.10");
    const { callback } = await runGoogleFlow(
      victim,
      { mode: "login" },
      { sub: "google-sub-vitima-003", email: victimEmail, name: "Dona Legítima" },
    );
    assert.equal(callback.status, 302);
    assert.equal(callback.location, "/comecar?auth=google_login");

    // Sessão do atacante caiu, senha do atacante deixou de valer, tokens sumiram e nome foi substituído
    assert.equal((await attacker.call("/bootstrap")).status, 401);
    assert.equal(
      (await agent("198.51.100.11").call("/auth/login", "POST", { email: victimEmail, password: attackerPassword })).status,
      401,
    );
    const [row] = await query(
      "SELECT name, password_hash, email_verified_at FROM users WHERE id = $1",
      [victimUserId],
    );
    assert.equal(row.name, "Dona Legítima");
    assert.equal(row.password_hash, null);
    assert.ok(row.email_verified_at);
    assert.equal((await query("SELECT count(*)::int AS n FROM email_verification_tokens WHERE user_id = $1", [victimUserId]))[0].n, 0);
    assert.equal((await query("SELECT count(*)::int AS n FROM password_reset_tokens WHERE user_id = $1", [victimUserId]))[0].n, 0);

    await sleep(150);
    assert.equal(mailOutbox.length, outboxBefore, "não envia googleLinkedEmail para conta pre-criada sem verificação");
    console.log("PASS 6: pre-account takeover neutralizado (limpa senha, revoga sessões e tokens antigos).");
  }

  // ---------------------------------------------------------------------------
  // 7. Rejeições OIDC e CSRF (email_verified=false, nonce, aud, iss, exp, assinatura, cookie, replay, cancelamento)
  // ---------------------------------------------------------------------------
  {
    const secActor = agent("198.51.100.12");

    // 7a. email_verified: false
    const unverified = await runGoogleFlow(
      secActor,
      { mode: "login" },
      { sub: "google-sub-unverified", email: "nao.verificado@example.invalid", emailVerified: false },
    );
    assert.equal(unverified.callback.location, "/login?auth_error=unverified_email");
    assert.equal((await secActor.call("/bootstrap")).status, 401);

    // 7b. nonce inválido
    const badNonce = await runGoogleFlow(
      secActor,
      { mode: "login" },
      { sub: "google-sub-sec", email: "sec@example.invalid", nonce: "nonce-errado" },
    );
    assert.equal(badNonce.callback.location, "/login?auth_error=oauth_failed");

    // 7c. aud inválido
    const badAud = await runGoogleFlow(
      secActor,
      { mode: "login" },
      { sub: "google-sub-sec", email: "sec@example.invalid", aud: "outro-client-id" },
    );
    assert.equal(badAud.callback.location, "/login?auth_error=oauth_failed");

    // 7d. iss inválido
    const badIss = await runGoogleFlow(
      secActor,
      { mode: "login" },
      { sub: "google-sub-sec", email: "sec@example.invalid", iss: "https://evil-idp.example" },
    );
    assert.equal(badIss.callback.location, "/login?auth_error=oauth_failed");

    // 7e. exp expirado além da margem de 60s
    const expiredToken = await runGoogleFlow(
      secActor,
      { mode: "login" },
      { sub: "google-sub-sec", email: "sec@example.invalid", exp: Math.floor(Date.now() / 1000) - 120 },
    );
    assert.equal(expiredToken.callback.location, "/login?auth_error=oauth_expired");

    // 7f. assinatura adulterada e chave privada não confiável
    const badSig = await runGoogleFlow(
      secActor,
      { mode: "login" },
      { sub: "google-sub-sec", email: "sec@example.invalid", corruptSignature: true },
    );
    assert.equal(badSig.callback.location, "/login?auth_error=oauth_failed");

    const wrongKey = await runGoogleFlow(
      secActor,
      { mode: "login" },
      { sub: "google-sub-sec", email: "sec@example.invalid", signingKey: untrustedPrivateKey },
    );
    assert.equal(wrongKey.callback.location, "/login?auth_error=oauth_failed");

    // 7g. cookie ausente ou diferente (CSRF)
    const missingCookie = await runGoogleFlow(
      secActor,
      { mode: "login" },
      { sub: "google-sub-sec", email: "sec@example.invalid" },
      { dropCookie: true },
    );
    assert.equal(missingCookie.callback.location, "/login?auth_error=oauth_expired");

    const tamperedCookie = await runGoogleFlow(
      secActor,
      { mode: "login" },
      { sub: "google-sub-sec", email: "sec@example.invalid" },
      { tamperCookie: true },
    );
    assert.equal(tamperedCookie.callback.location, "/login?auth_error=oauth_expired");

    // 7h. replay do mesmo state
    const validFlow = await runGoogleFlow(
      secActor,
      { mode: "login" },
      { sub: "google-sub-sec-ok", email: "sec.ok@example.invalid" },
    );
    assert.equal(validFlow.callback.status, 302);
    assert.ok(!validFlow.callback.location.includes("auth_error"));
    const replay = await secActor.getRedirect(
      `/auth/google/callback?code=qualquer&state=${encodeURIComponent(validFlow.state)}`,
    );
    assert.equal(replay.location, "/login?auth_error=oauth_expired");

    // 7i. cancelamento no Google em modo cadastro
    const cancelled = await runGoogleFlow(
      agent("198.51.100.13"),
      { mode: "register" },
      {},
      { error: "access_denied" },
    );
    assert.equal(cancelled.callback.location, "/cadastro?auth_error=cancelled");
    console.log("PASS 7: rejeições OIDC (email_verified, nonce, aud, iss, exp, sig), CSRF e replay bloqueados.");
  }

  // ---------------------------------------------------------------------------
  // 8. Bloqueios da Fase 9 (conta inativa, user ban, IP block_auth, IP block_all)
  // ---------------------------------------------------------------------------
  {
    const admin = agent("192.0.2.10");
    assert.equal(
      (await admin.call("/admin/login", "POST", {
        login: process.env.ADMIN_LOGIN,
        password: process.env.ADMIN_PASSWORD,
      })).status,
      200,
    );

    const banTargetEmail = "bloqueada.google@example.invalid";
    const banTargetSub = "google-sub-ban-004";
    const banActor = agent("198.51.100.14");
    await runGoogleFlow(banActor, { mode: "register" }, { sub: banTargetSub, email: banTargetEmail });
    const banUserId = (await banActor.call("/bootstrap")).data.user.id;

    // 8a. Conta desativada
    await query("UPDATE users SET is_active = false WHERE id = $1", [banUserId]);
    const inactiveFlow = await runGoogleFlow(
      agent("198.51.100.15"),
      { mode: "login" },
      { sub: banTargetSub, email: banTargetEmail },
    );
    assert.equal(inactiveFlow.callback.location, "/login?auth_error=account_inactive");
    await query("UPDATE users SET is_active = true WHERE id = $1", [banUserId]);

    // 8b. Ban de usuário (admin)
    const userBan = await admin.call("/admin/bans", "POST", {
      targetType: "user",
      targetValue: banUserId,
      reasonCode: "fraud",
      durationHours: null,
    });
    assert.equal(userBan.status, 201);
    const bannedUserFlow = await runGoogleFlow(
      agent("198.51.100.16"),
      { mode: "login" },
      { sub: banTargetSub, email: banTargetEmail },
    );
    assert.equal(bannedUserFlow.callback.location, "/login?auth_error=account_blocked");
    await admin.call(`/admin/bans/${userBan.data.id}/revoke`, "POST");

    // 8c. Ban de IP temporário (block_auth) no callback
    await query(
      `INSERT INTO bans (id, target_type, target_value, scope, reason_code, created_by, expires_at)
       VALUES ($1, 'ip', '198.51.100.17', 'block_auth', 'login_failures', 'sistema', now() + interval '1 hour')`,
      [randomUUID()],
    );
    const tempIpAgent = agent("198.51.100.17");
    const tempIpBlockedStart = await tempIpAgent.call("/auth/google/start", "POST", { mode: "login" });
    assert.equal(tempIpBlockedStart.status, 429);
    // Ainda valida que o callback também devolve auth_temporarily_blocked caso um IP seja bloqueado após /start:
    const ipDuringFlow = agent("198.51.100.18");
    const startBeforeBan = await ipDuringFlow.call("/auth/google/start", "POST", { mode: "login" });
    assert.equal(startBeforeBan.status, 200);
    const stateBeforeBan = new URL(startBeforeBan.data.url).searchParams.get("state");
    await query(
      `INSERT INTO bans (id, target_type, target_value, scope, reason_code, created_by, expires_at)
       VALUES ($1, 'ip', '198.51.100.18', 'block_auth', 'login_failures', 'sistema', now() + interval '1 hour')`,
      [randomUUID()],
    );
    const cbTempBlocked = await ipDuringFlow.getRedirect(
      `/auth/google/callback?code=unused&state=${encodeURIComponent(stateBeforeBan)}`,
    );
    assert.equal(cbTempBlocked.location, "/login?auth_error=auth_temporarily_blocked");

    // 8d. Ban total de IP (block_all) barra na entrada da API (enforceBans -> 403 ACCOUNT_BLOCKED)
    const ipAllActor = agent("198.51.100.19");
    const startBeforeAllBan = await ipAllActor.call("/auth/google/start", "POST", { mode: "login" });
    assert.equal(startBeforeAllBan.status, 200);
    const stateBeforeAllBan = new URL(startBeforeAllBan.data.url).searchParams.get("state");
    const allIpBan = await admin.call("/admin/bans", "POST", {
      targetType: "ip",
      targetValue: "198.51.100.19",
      reasonCode: "abuse",
      durationHours: 24,
    });
    assert.equal(allIpBan.status, 201);
    const cbAllBlocked = await ipAllActor.getRedirect(
      `/auth/google/callback?code=unused&state=${encodeURIComponent(stateBeforeAllBan)}`,
    );
    assert.equal(cbAllBlocked.status, 403);
    assert.equal(cbAllBlocked.data?.code, "ACCOUNT_BLOCKED");
    console.log("PASS 8: conta inativa e bloqueios de usuário/IP (block_auth e block_all) respeitados.");
  }

  // ---------------------------------------------------------------------------
  // 9. Perfil: impedir desconectar sem senha (409), criar senha, desconectar e reconectar outro Google
  // ---------------------------------------------------------------------------
  {
    const linkActor = agent("198.51.100.20");
    // Entra com novaActor recriando sessão ou usa a sessão de marina (novaEmail / novaSub)
    await runGoogleFlow(linkActor, { mode: "login" }, { sub: novaSub, email: "marina.novo.dominio@example.invalid" });

    // Sem senha: 409 PASSWORD_REQUIRED_TO_UNLINK
    const blockedUnlink = await linkActor.call("/profile/identities/google", "DELETE");
    assert.equal(blockedUnlink.status, 409);
    assert.equal(blockedUnlink.data.code, "PASSWORD_REQUIRED_TO_UNLINK");

    // Cria senha usando forgot-password + reset-password
    const mailCountBefore = mailOutbox.length;
    const forgot = await linkActor.call("/auth/forgot-password", "POST", { email: novaEmail });
    assert.equal(forgot.status, 200);
    assert.equal(await waitForMail(mailCountBefore + 1), mailCountBefore + 1);
    const resetMail = mailOutbox[mailCountBefore];
    const tokenMatch = /#token=([A-Za-z0-9_-]{43})/.exec(resetMail.text);
    assert.ok(tokenMatch, "link de criação de senha enviado para novaEmail");

    const createdPassword = strongPassword();
    const resetDone = await agent("198.51.100.21").call("/auth/reset-password", "POST", {
      token: tokenMatch[1],
      password: createdPassword,
      confirmation: createdPassword,
    });
    assert.equal(resetDone.status, 200);
    // reset-password revogou a sessão anterior; reentra com a nova senha
    assert.equal((await linkActor.call("/auth/login", "POST", { email: novaEmail, password: createdPassword })).status, 200);
    assert.equal((await linkActor.call("/profile")).data.hasPassword, true);

    // Agora pode desconectar o Google
    const unlinked = await linkActor.call("/profile/identities/google", "DELETE");
    assert.equal(unlinked.status, 200);
    assert.equal(unlinked.data.hasPassword, true);
    assert.deepEqual(unlinked.data.google, {
      available: true,
      connected: false,
      email: null,
    });

    // Segunda tentativa de desconectar dá 404
    const alreadyUnlinked = await linkActor.call("/profile/identities/google", "DELETE");
    assert.equal(alreadyUnlinked.status, 404);

    // Conectar outra conta Google (e-mail diferente do cadastro!) via mode: 'link'
    const newGoogleSub = "google-sub-trocado-005";
    const newGoogleEmail = "marina.pessoal.gmail@example.invalid";
    const linkedFlow = await runGoogleFlow(
      linkActor,
      { mode: "link", returnTo: "/app/loja" },
      { sub: newGoogleSub, email: newGoogleEmail },
    );
    assert.equal(linkedFlow.callback.location, "/app/loja?auth_notice=google_linked");
    const profAfterLink = await linkActor.call("/profile");
    assert.deepEqual(profAfterLink.data.google, {
      available: true,
      connected: true,
      email: newGoogleEmail,
    });

    // Tentar iniciar vínculo quando já existe Google conectado -> 409 no /start
    const alreadyConnectedStart = await linkActor.call("/auth/google/start", "POST", {
      mode: "link",
      returnTo: "/app/loja",
    });
    assert.equal(alreadyConnectedStart.status, 409);

    // Entrar em login com outro sub Google para o mesmo e-mail já vinculado -> google_slot_taken no callback
    const slotTaken = await runGoogleFlow(
      agent("198.51.100.32"),
      { mode: "login" },
      { sub: "google-sub-terceiro-006", email: verifiedEmail },
    );
    assert.equal(slotTaken.callback.location, "/login?auth_error=google_slot_taken");

    // Outra conta tentando conectar o sub já pertencente à Marina -> google_already_linked
    const otherUser = agent("198.51.100.22");
    const lucasPassword = strongPassword();
    await otherUser.call("/auth/register", "POST", {
      name: "Lucas",
      email: "lucas.conflito@example.invalid",
      password: lucasPassword,
    });
    const conflictLink = await runGoogleFlow(
      otherUser,
      { mode: "link", returnTo: "/app" },
      { sub: newGoogleSub, email: newGoogleEmail },
    );
    assert.equal(conflictLink.callback.location, "/app?auth_error=google_already_linked");

    // Troca de sessão entre /start e /callback em mode: 'link' -> session_mismatch
    const switchActor = agent("198.51.100.23");
    await switchActor.call("/auth/login", "POST", {
      email: "lucas.conflito@example.invalid",
      password: lucasPassword,
    });
    const startSwitch = await switchActor.call("/auth/google/start", "POST", { mode: "link", returnTo: "/app" });
    assert.equal(startSwitch.status, 200);
    const switchUrl = new URL(startSwitch.data.url);
    const switchCode = `code_${randomUUID()}`;
    pendingCodes.set(switchCode, {
      codeChallenge: switchUrl.searchParams.get("code_challenge"),
      expectedNonce: switchUrl.searchParams.get("nonce"),
      sub: "google-sub-switch-007",
      email: "switch@example.invalid",
    });
    // Troca a sessão do mesmo navegador antes do callback
    await switchActor.call("/auth/login", "POST", {
      email: verifiedEmail,
      password: verifiedPassword,
    });
    const cbSwitch = await switchActor.getRedirect(
      `/auth/google/callback?code=${encodeURIComponent(switchCode)}&state=${encodeURIComponent(switchUrl.searchParams.get("state"))}`,
    );
    assert.equal(cbSwitch.location, "/app?auth_error=session_mismatch");
    console.log("PASS 9: vínculo/desvínculo no perfil (409 sem senha, criação de senha, troca de e-mail, conflitos e session_mismatch).");
  }

  // ---------------------------------------------------------------------------
  // 10. Convites com Google (invite_email_mismatch preserva convite, novo convidado is_guest=true,
  //     conta existente verificada recebe alerta, conta apenas-Google existente aceita convite)
  // ---------------------------------------------------------------------------
  {
    const owner = agent("198.51.100.24");
    const ownerEmail = "anfitria.convite@example.invalid";
    await runGoogleFlow(owner, { mode: "register" }, { sub: "google-sub-owner-008", email: ownerEmail, name: "Anfitriã" });
    const ownerBoot = await owner.call("/bootstrap");
    const ownerId = ownerBoot.data.user.id;
    await query("UPDATE users SET plan = 'monthly', onboarding_completed_at = now() WHERE id = $1", [ownerId]);
    const createdEnxoval = await owner.call("/enxovais", "POST", { name: "Casa Nova da Anfitriã" });
    assert.equal(createdEnxoval.status, 201, JSON.stringify(createdEnxoval.data));
    const enxovalId = createdEnxoval.data.enxoval.id;

    // 10a. Novo convidado
    const guestEmail = "parceiro.convidado@example.invalid";
    const inv1 = await owner.call(`/enxovais/${enxovalId}/invitations`, "POST", { email: guestEmail });
    assert.equal(inv1.status, 201);
    const mailInv1 = mailOutbox.find((m) => m.to === guestEmail);
    const inv1Token = /\/convite#token=([A-Za-z0-9_-]{43})/.exec(mailInv1.text)[1];

    // E-mail diferente no Google -> erro e convite preservado
    const intruder = agent("198.51.100.25");
    const wrongEmailInvite = await runGoogleFlow(
      intruder,
      { mode: "invite", invitationToken: inv1Token },
      { sub: "google-sub-intruder-009", email: "intruso@example.invalid", name: "Intruso" },
    );
    assert.equal(wrongEmailInvite.callback.location, "/convite?auth_error=invite_email_mismatch");
    assert.deepEqual(
      (await agent("198.51.100.26").call("/invitations/check", "POST", { token: inv1Token })).data.valid,
      true,
      "convite continua válido após tentativa com outro e-mail Google",
    );

    // Convidado certo aceita pelo Google -> cria usuário convidado (is_guest = true, sem senha)
    const guest = agent("198.51.100.27");
    const guestAccepted = await runGoogleFlow(
      guest,
      { mode: "invite", invitationToken: inv1Token },
      { sub: "google-sub-guest-010", email: guestEmail, name: "Parceiro Google" },
    );
    assert.equal(guestAccepted.callback.location, `/app/${encodeURIComponent(enxovalId)}?auth=google_invite`);
    const guestBoot = await guest.call("/bootstrap");
    assert.equal(guestBoot.data.user.isGuest, true);
    assert.equal(guestBoot.data.activeEnxoval.id, enxovalId);
    assert.deepEqual(
      (await agent("198.51.100.26").call("/invitations/check", "POST", { token: inv1Token })).data,
      { valid: false },
    );

    // 10b. Usuário existente com senha verificada aceita outro convite pelo Google -> auto-link + e-mail de alerta
    const existingVerifiedEmail = "amiga.verificada@example.invalid";
    const amigaAgent = agent("198.51.100.28");
    const amigaReg = await amigaAgent.call("/auth/register", "POST", {
      name: "Amiga Verificada",
      email: existingVerifiedEmail,
      password: strongPassword(),
    });
    assert.equal(amigaReg.status, 201);
    await query("UPDATE users SET email_verified_at = now() WHERE id = $1", [amigaReg.data.user.id]);

    const inv2 = await owner.call(`/enxovais/${enxovalId}/invitations`, "POST", { email: existingVerifiedEmail });
    assert.equal(inv2.status, 201);
    const mailInv2 = mailOutbox.find((m) => m.to === existingVerifiedEmail);
    const inv2Token = /\/convite#token=([A-Za-z0-9_-]{43})/.exec(mailInv2.text)[1];

    const outboxBeforeAlert = mailOutbox.length;
    const amigaGoogle = agent("198.51.100.29");
    const amigaAccepted = await runGoogleFlow(
      amigaGoogle,
      { mode: "invite", invitationToken: inv2Token },
      { sub: "google-sub-amiga-011", email: existingVerifiedEmail, name: "Amiga Google" },
    );
    assert.equal(amigaAccepted.callback.location, `/app/${encodeURIComponent(enxovalId)}?auth=google_invite`);
    assert.equal(await waitForMail(outboxBeforeAlert + 1), outboxBeforeAlert + 1);
    assert.equal(mailOutbox[outboxBeforeAlert].to, existingVerifiedEmail);
    assert.match(mailOutbox[outboxBeforeAlert].subject, /Google conectada/i);

    const amigaBoot = await amigaGoogle.call("/bootstrap");
    assert.equal(amigaBoot.data.user.isGuest, false);
    assert.equal(amigaBoot.data.activeEnxoval.id, enxovalId);

    // 10c. Conta Google-only já existente aceita novo convite pelo sub
    const googleOnlyFriendEmail = "google.only.amiga@example.invalid";
    const googleOnlyFriendSub = "google-sub-only-amiga-012";
    const googleOnlyActor = agent("198.51.100.30");
    await runGoogleFlow(
      googleOnlyActor,
      { mode: "register" },
      { sub: googleOnlyFriendSub, email: googleOnlyFriendEmail, name: "Bia Google" },
    );
    const inv3 = await owner.call(`/enxovais/${enxovalId}/invitations`, "POST", { email: googleOnlyFriendEmail });
    assert.equal(inv3.status, 201);
    const mailInv3 = mailOutbox.find((m) => m.to === googleOnlyFriendEmail);
    const inv3Token = /\/convite#token=([A-Za-z0-9_-]{43})/.exec(mailInv3.text)[1];
    const inv3Accepted = await runGoogleFlow(
      agent("198.51.100.31"),
      { mode: "invite", invitationToken: inv3Token },
      { sub: googleOnlyFriendSub, email: googleOnlyFriendEmail, name: "Bia Google" },
    );
    assert.equal(inv3Accepted.callback.location, `/app/${encodeURIComponent(enxovalId)}?auth=google_invite`);
    console.log("PASS 10: modo convite com Google preserva convite em e-mail errado, cria convidado, faz auto-link seguro e aceita por sub existente.");
  }

  // ---------------------------------------------------------------------------
  // 11. Admin: hasPassword e authProviders
  // ---------------------------------------------------------------------------
  {
    const admin = agent("192.0.2.10");
    assert.equal(
      (await admin.call("/admin/login", "POST", {
        login: process.env.ADMIN_LOGIN,
        password: process.env.ADMIN_PASSWORD,
      })).status,
      200,
    );
    const usersRes = await admin.call("/admin/users");
    assert.equal(usersRes.status, 200);
    const byEmail = new Map(usersRes.data.users.map((u) => [u.email, u]));

    // Clara (senha + Google)
    const clara = byEmail.get(verifiedEmail);
    assert.equal(clara.hasPassword, true);
    assert.deepEqual(clara.authProviders, ["google"]);

    // Convidado Google-only
    const guest = byEmail.get("parceiro.convidado@example.invalid");
    assert.equal(guest.hasPassword, false);
    assert.deepEqual(guest.authProviders, ["google"]);

    // Lucas (apenas e-mail/senha, sem Google)
    const lucas = byEmail.get("lucas.conflito@example.invalid");
    assert.equal(lucas.hasPassword, true);
    assert.deepEqual(lucas.authProviders, []);
    console.log("PASS 11: /admin/users expõe hasPassword e authProviders corretamente.");
  }

  // ---------------------------------------------------------------------------
  // 12. Relay local em dev para portless/worktrees (dev_callback_origin)
  // ---------------------------------------------------------------------------
  {
    assert.equal(parseLocalDevOrigin("http://casamia.localhost"), "http://casamia.localhost");
    assert.equal(parseLocalDevOrigin("http://wt-1.casamia.localhost"), "http://wt-1.casamia.localhost");
    assert.equal(parseLocalDevOrigin("http://localhost:4874"), "http://localhost:4874");
    assert.equal(parseLocalDevOrigin("http://127.0.0.1:4874"), "http://127.0.0.1:4874");
    assert.equal(parseLocalDevOrigin("https://evil.example"), null);
    assert.equal(parseLocalDevOrigin("http://casamia.localhost.evil.com"), null);
    assert.equal(parseLocalDevOrigin("javascript:alert(1)"), null);
    assert.equal(parseLocalDevOrigin("http://user:pass@casamia.localhost"), null);

    // Reserva uma porta loopback livre para o relay de teste
    const probe = http.createServer();
    await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const relayPort = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));

    const prevRedirect = process.env.GOOGLE_REDIRECT_URI;
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.GOOGLE_REDIRECT_URI = `http://127.0.0.1:${relayPort}/api/auth/google/callback`;

    const httpRaw = ({ port, method, path: reqPath, headers = {}, body }) =>
      new Promise((resolve, reject) => {
        const payload = body === undefined ? undefined : JSON.stringify(body);
        const req = http.request(
          {
            host: "127.0.0.1",
            port,
            method,
            path: reqPath,
            headers: {
              ...headers,
              ...(payload !== undefined
                ? {
                    "Content-Type": "application/json",
                    "Content-Length": Buffer.byteLength(payload),
                  }
                : {}),
            },
          },
          (res) => {
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () => {
              const raw = Buffer.concat(chunks).toString("utf8");
              let data;
              try {
                data = raw ? JSON.parse(raw) : undefined;
              } catch {
                data = raw;
              }
              resolve({ status: res.statusCode, headers: res.headers, data });
            });
          },
        );
        req.on("error", reject);
        if (payload !== undefined) req.write(payload);
        req.end();
      });

    try {
      stopRelay = startDevGoogleCallbackRelay(server.address().port);
      // Aguarda o socket do relay escutar
      let relayReady = false;
      for (let i = 0; i < 40; i++) {
        try {
          const ping = await fetch(`http://127.0.0.1:${relayPort}/health-probe`);
          if (ping.status === 404) {
            relayReady = true;
            break;
          }
        } catch {
          /* aguardando listen */
        }
        await sleep(25);
      }
      assert.equal(relayReady, true, "relay dev precisa responder em loopback");

      const appPort = server.address().port;
      const startPortless = await httpRaw({
        port: appPort,
        method: "POST",
        path: "/api/auth/google/start",
        headers: {
          Host: "casamia.localhost",
          Origin: "http://casamia.localhost",
          "X-Forwarded-For": "198.51.100.40",
        },
        body: { mode: "register" },
      });
      assert.equal(startPortless.status, 200);
      const portlessCookies = startPortless.headers["set-cookie"] ?? [];
      const portlessStateCookie = portlessCookies
        .find((c) => c.startsWith(`${OAUTH_STATE_COOKIE}=`))
        ?.split(";")[0];
      assert.ok(portlessStateCookie, "deve emitir cookie de estado OAuth na origem portless");

      const authUrl = new URL(startPortless.data.url);
      assert.equal(authUrl.searchParams.get("redirect_uri"), process.env.GOOGLE_REDIRECT_URI);
      const relayState = authUrl.searchParams.get("state");
      const [storedStateRow] = await query(
        "SELECT dev_callback_origin FROM oauth_states WHERE state_hash = $1",
        [createHash("sha256").update(relayState).digest("hex")],
      );
      assert.equal(storedStateRow.dev_callback_origin, "http://casamia.localhost");

      const relayCode = `code_${randomUUID()}`;
      pendingCodes.set(relayCode, {
        codeChallenge: authUrl.searchParams.get("code_challenge"),
        expectedNonce: authUrl.searchParams.get("nonce"),
        sub: "google-sub-portless-013",
        email: "portless.google@example.invalid",
        name: "Morador Portless",
      });

      // 12a. O relay devolve 302 para http://casamia.localhost/api/auth/google/callback sem consumir oauth_states
      const relayRes = await fetch(
        `http://127.0.0.1:${relayPort}/api/auth/google/callback?code=${encodeURIComponent(relayCode)}&state=${encodeURIComponent(relayState)}`,
        { redirect: "manual" },
      );
      assert.equal(relayRes.status, 302);
      const bouncedTo = relayRes.headers.get("location") ?? "";
      assert.equal(
        bouncedTo,
        `http://casamia.localhost/api/auth/google/callback?code=${encodeURIComponent(relayCode)}&state=${encodeURIComponent(relayState)}`,
      );
      const [stillPending] = await query(
        "SELECT count(*)::int AS n FROM oauth_states WHERE state_hash = $1",
        [createHash("sha256").update(relayState).digest("hex")],
      );
      assert.equal(stillPending.n, 1, "relay não pode consumir oauth_states antes do servidor de origem");

      // 12b. A worktree de origem conclui o callback com o cookie da mesma origem
      const bouncedUrl = new URL(bouncedTo);
      const finalCb = await httpRaw({
        port: appPort,
        method: "GET",
        path: `${bouncedUrl.pathname}${bouncedUrl.search}`,
        headers: {
          Host: "casamia.localhost",
          Cookie: portlessStateCookie,
          "X-Forwarded-For": "198.51.100.40",
        },
      });
      assert.equal(finalCb.status, 302);
      assert.equal(finalCb.headers.location, "/comecar?auth=google_signup");
      const finalSessionCookie = (finalCb.headers["set-cookie"] ?? [])
        .find((c) => c.startsWith("enxoval_session="))
        ?.split(";")[0];
      assert.ok(finalSessionCookie, "sessão deve ser criada ao concluir o fluxo via relay");
      const bootViaPortless = await httpRaw({
        port: appPort,
        method: "GET",
        path: "/api/bootstrap",
        headers: { Host: "casamia.localhost", Cookie: finalSessionCookie },
      });
      assert.equal(bootViaPortless.status, 200);
      assert.equal(bootViaPortless.data.user.email, "portless.google@example.invalid");

      // 12c. Origem não local não grava dev_callback_origin
      const evilStart = await httpRaw({
        port: appPort,
        method: "POST",
        path: "/api/auth/google/start",
        headers: {
          Host: "evil.example",
          Origin: "https://evil.example",
          "X-Forwarded-For": "198.51.100.41",
        },
        body: { mode: "login" },
      });
      assert.equal(evilStart.status, 200);
      const evilState = new URL(evilStart.data.url).searchParams.get("state");
      const [evilRow] = await query(
        "SELECT dev_callback_origin FROM oauth_states WHERE state_hash = $1",
        [createHash("sha256").update(evilState).digest("hex")],
      );
      assert.equal(evilRow.dev_callback_origin, null);

      // 12d. Em produção, não grava dev_callback_origin e resolveDevCallbackBounce sempre retorna null
      process.env.NODE_ENV = "production";
      const prodStart = await httpRaw({
        port: appPort,
        method: "POST",
        path: "/api/auth/google/start",
        headers: {
          Host: "casamia.localhost",
          Origin: "http://casamia.localhost",
          "X-Forwarded-For": "198.51.100.42",
        },
        body: { mode: "login" },
      });
      assert.equal(prodStart.status, 200);
      const prodState = new URL(prodStart.data.url).searchParams.get("state");
      const [prodRow] = await query(
        "SELECT dev_callback_origin FROM oauth_states WHERE state_hash = $1",
        [createHash("sha256").update(prodState).digest("hex")],
      );
      assert.equal(prodRow.dev_callback_origin, null);
      assert.equal(
        await resolveDevCallbackBounce(relayState, `http://127.0.0.1:${relayPort}`),
        null,
      );
      console.log("PASS 12: relay loopback em dev encaminha callback Google para portless/worktree sem vazar em produção ou origens externas.");
    } finally {
      if (stopRelay) await stopRelay();
      stopRelay = undefined;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevRedirect === undefined) delete process.env.GOOGLE_REDIRECT_URI;
      else process.env.GOOGLE_REDIRECT_URI = prevRedirect;
    }
  }
} finally {
  if (stopRelay) {
    await stopRelay();
  }
  if (oidcServer) {
    await new Promise((resolve) => oidcServer.close(resolve));
  }
  if (server) {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
  await getPool().end();
  if (created) await control.query(`DROP SCHEMA "${schema}" CASCADE`);
  await control.end();
}
