import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import express from 'express';
import { createLogger, getLogger, runWithLogger, setLogUser } from '../server/logger.ts';
import { createHttpLogging, httpErrorHandler } from '../server/httpLogging.ts';
import { asyncHandler, HttpError } from '../server/security.ts';

test('logs HTTP: cobertura, erros, correlação, privacidade, lentidão e interrupção', async () => {
  const logs = [];
  const logger = createLogger({ write: line => logs.push(JSON.parse(line)) });
  const previousSlow = process.env.LOG_SLOW_REQUEST_MS;
  process.env.LOG_SLOW_REQUEST_MS = '30';
  const app = express();
  app.use(createHttpLogging(logger));
  if (previousSlow === undefined) delete process.env.LOG_SLOW_REQUEST_MS;
  else process.env.LOG_SLOW_REQUEST_MS = previousSlow;
  // Same order as production: webhook before JSON parser.
  app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), (req, res) => {
    assert.ok(Buffer.isBuffer(req.body));
    res.json({ received: true });
  });
  app.use(express.json({ limit: '1kb' }));
  app.post('/api/echo/:id', (req, res) => res.json({ received: req.body }));
  const router = express.Router();
  router.get('/items/:id', asyncHandler(async (req, res) => {
    setLogUser(`user-${req.params.id}`);
    await delay(req.params.id === 'one' ? 12 : 1);
    getLogger().info({ event: 'item.loaded' }, 'Item consultado.');
    res.setHeader('Set-Cookie', 'session=RESPONSE_COOKIE_SECRET');
    res.json({ password: 'RESPONSE_BODY_SECRET' });
  }));
  app.use('/api', router);
  app.get('/expected', () => { throw new HttpError(403, 'Acesso negado.', 'FORBIDDEN'); });
  app.get('/failure', asyncHandler(async () => {
    const err = new Error('Banco indisponível.', { cause: new Error('Conexão encerrada.') });
    Object.assign(err, { code: 'ECONNRESET', detail: 'PRIVATE_SQL_DETAIL', query: 'PRIVATE_SQL_QUERY', password: 'ERROR_PASSWORD_SECRET' });
    throw err;
  }));
  app.get('/direct-error', (_req, res) => res.status(429).json({ error: 'Limite atingido.' }));
  app.get('/slow', asyncHandler(async (_req, res) => { await delay(50); res.end('ok'); }));
  let abortStarted;
  const abortReady = new Promise(resolve => { abortStarted = resolve; });
  app.get('/abort', (_req, _res) => abortStarted());
  app.get('/', (_req, res) => res.type('html').send('<h1>Casa Mia</h1>'));
  app.use(httpErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, options) => {
    const response = await fetch(`${base}${path}`, options);
    const body = await response.text();
    return { response, body, id: response.headers.get('x-request-id') };
  };
  try {
    const [one, two] = await Promise.all(['one', 'two'].map(id => call(`/api/items/${id}?token=QUERY_TOKEN_SECRET&email=PRIVATE_EMAIL`, {
      headers: { authorization: 'Bearer AUTH_SECRET', cookie: 'session=COOKIE_SECRET', 'x-request-id': 'UNTRUSTED_ID' },
    })));
    assert.notEqual(one.id, two.id);
    assert.match(one.id, /^[0-9a-f-]{36}$/);
    for (const [id, result] of [['one', one], ['two', two]]) {
      const scoped = logs.filter(log => log.reqId === result.id);
      assert.equal(scoped.filter(log => log.event === 'http.request.started').length, 1);
      assert.equal(scoped.find(log => log.event === 'http.request.started').level, 30);
      const completed = scoped.find(log => log.event === 'http.request.completed');
      assert.equal(completed.route, '/api/items/:id');
      assert.equal(completed.res.statusCode, 200);
      assert.equal(completed.userId, `user-${id}`);
      assert.equal(scoped.find(log => log.event === 'item.loaded').userId, `user-${id}`);
      assert.equal(typeof completed.responseTime, 'number');
    }
    const echo = await call('/api/echo/raw-id?email=real@example.test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Real input', password: 'original-password' }) });
    const echoLog = logs.find(log => log.reqId === echo.id && log.res);
    assert.equal(echoLog.req.params.id, 'raw-id');
    assert.deepEqual(echoLog.req.body.keys, ['name:string', 'password:string']);
    assert.equal(echoLog.req.query.email, '[redigido]');
    assert.equal(echoLog.res.body.type, 'string');
    assert.equal(typeof echoLog.res.body.byteLength, 'number');
    const serializedEcho = JSON.stringify(logs.filter(log => log.reqId === echo.id));
    for (const secret of ['original-password', 'Real input', 'real@example.test']) assert.equal(serializedEcho.includes(secret), false, secret);
    const expected = await call('/expected');
    assert.equal(expected.response.status, 403);
    assert.deepEqual(JSON.parse(expected.body), { error: 'Acesso negado.', code: 'FORBIDDEN' });
    const expectedLog = logs.find(log => log.reqId === expected.id && log.event === 'http.request.failed');
    assert.equal(expectedLog.level, 40);
    assert.equal(expectedLog.err.code, 'FORBIDDEN');
    const failure = await call('/failure');
    assert.equal(failure.response.status, 500);
    assert.equal(JSON.parse(failure.body).error, 'Erro interno do servidor.');
    const failedLog = logs.find(log => log.reqId === failure.id && log.event === 'http.request.failed');
    assert.equal(failedLog.level, 50);
    assert.match(failedLog.err.stack, /Banco indisponível/);
    assert.match(failedLog.err.cause.stack, /Conexão encerrada/);
    assert.equal(failedLog.err.code, 'ECONNRESET');
    assert.equal(failedLog.err.detail, '[redigido]');
    assert.equal(failedLog.err.query, '[redigido]');
    assert.equal(failedLog.err.password, '[redigido]');
    assert.equal(JSON.stringify(failedLog).includes('ERROR_PASSWORD_SECRET'), false);
    const direct = await call('/direct-error');
    assert.equal(logs.find(log => log.reqId === direct.id && log.res).level, 40);
    const malformed = await call('/json', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"password":"MALFORMED_PASSWORD_SECRET", invalid}' });
    assert.equal(malformed.response.status, 400);
    const oversized = await call('/json', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'LARGE_BODY_SECRET'.repeat(100) }) });
    assert.equal(oversized.response.status, 413);
    const webhook = await call('/api/billing/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': 'STRIPE_SIGNATURE_SECRET' }, body: '{}' });
    assert.equal(webhook.response.status, 200);
    assert.ok(logs.find(log => log.reqId === webhook.id && log.res));
    const slow = await call('/slow');
    const slowLog = logs.find(log => log.reqId === slow.id && log.res);
    assert.equal(slowLog.slow, true);
    assert.equal(slowLog.level, 40);
    const missing = await call('/missing');
    assert.equal(missing.response.status, 404);
    assert.equal(logs.find(log => log.reqId === missing.id && log.res).level, 40);
    const page = await call('/');
    assert.equal(page.response.status, 200);
    assert.equal(logs.some(log => log.reqId === page.id), false);
    const request = http.get(`${base}/abort`);
    request.on('error', () => {});
    await abortReady;
    request.destroy();
    // Let the server process the socket close event.
    for (let i = 0; i < 50 && !logs.some(log => log.event === 'http.request.aborted'); i++) await delay(10);
    assert.equal(logs.find(log => log.event === 'http.request.aborted').level, 40);
    const completed = logs.find(log => log.reqId === one.id && log.res);
    assert.equal(completed.req.query.token, '[redigido]');
    assert.equal(completed.req.url.includes('QUERY_TOKEN_SECRET'), false);
    assert.equal(completed.req.headers.authorization, '[redigido]');
    assert.equal(completed.req.headers.cookie, '[redigido]');
    assert.equal(completed.res.headers['set-cookie'], '[redigido]');
    assert.equal(typeof completed.res.body.byteLength, 'number');
    const malformedLog = logs.find(log => log.reqId === malformed.id && log.res);
    assert.equal(malformedLog.err.body, '[redigido]');
    // Nenhum segredo de nenhum cenário aparece em nenhum registro serializado.
    const everything = JSON.stringify(logs);
    for (const secret of [
      'QUERY_TOKEN_SECRET', 'PRIVATE_EMAIL', 'AUTH_SECRET', 'COOKIE_SECRET', 'RESPONSE_COOKIE_SECRET', 'RESPONSE_BODY_SECRET',
      'MALFORMED_PASSWORD_SECRET', 'LARGE_BODY_SECRET', 'STRIPE_SIGNATURE_SECRET', 'PRIVATE_SQL_DETAIL', 'PRIVATE_SQL_QUERY',
    ]) assert.equal(everything.includes(secret), false, secret);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('routine HTTP traffic is quiet while API calls and asset failures remain visible', async () => {
  const logs = [];
  const logger = createLogger({ write: line => logs.push(JSON.parse(line)) });
  const app = express();
  app.use(createHttpLogging(logger));
  app.use((req, res) => {
    if (req.path === '/src/broken.tsx') throw new Error('Module failed');
    res.status(req.query.cached ? 304 : 200).end();
  });
  app.use(httpErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, method = 'GET') => {
    const response = await fetch(`${base}${path}`, { method });
    await response.text();
    return response.headers.get('x-request-id');
  };
  try {
    for (const [path, method] of [
      ['/src/components/animate-ui/icons/house.tsx?t=123'],
      ['/src/components/animate-ui/icons/check.tsx?cached=1'],
      ['/node_modules/.vite/deps/motion_react.js?v=123'],
      ['/@vite/client'], ['/@react-refresh'], ['/assets/app.js'],
      ['/brand/nino.webp'], ['/favicon.ico'], ['/app'], ['/app', 'HEAD'],
      ['/ingest/e/', 'POST'], ['/ingest/static/array.js'],
      ['/api/health?check=1'], ['/api/auth/activity', 'POST'],
    ]) {
      const id = await call(path, method);
      assert.match(id, /^[0-9a-f-]{36}$/);
      assert.equal(logs.some(log => log.reqId === id), false, `${method || 'GET'} ${path}`);
    }
    for (const [path, method] of [
      ['/api/items'], ['/api/catalog/export.js'], ['/api/health/details'],
      ['/api/auth/activity', 'GET'], ['/ingestion', 'POST'],
    ]) {
      const id = await call(path, method);
      assert.deepEqual(logs.filter(log => log.reqId === id).map(log => log.event), [
        'http.request.started', 'http.request.completed',
      ]);
    }
    const id = await call('/src/broken.tsx');
    const scoped = logs.filter(log => log.reqId === id);
    assert.equal(scoped.length, 1);
    assert.equal(scoped[0].event, 'http.request.failed');
    assert.equal(scoped[0].level, 50);
    assert.equal(scoped[0].err.message, 'Module failed');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('login, cadastro, redefinição de senha e preferências nunca levam segredos ao log', async () => {
  const logs = [];
  const logger = createLogger({ write: line => logs.push(JSON.parse(line)) });
  const app = express();
  app.use(createHttpLogging(logger));
  app.use(express.json());
  app.all('/api/*splat', (_req, res) => res.json({ token: 'SESSION_TOKEN_RESPONSE', user: { email: 'maria@example.test' } }));
  app.get('/preferencias', (_req, res) => res.end('ok'));
  app.get('/pesquisa', (_req, res) => res.end('ok'));
  app.use(httpErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const json = body => ({ method: 'POST', headers: { 'content-type': 'application/json', cookie: 'sid=COOKIE_SID_SECRET', authorization: 'Bearer BEARER_SECRET' }, body: JSON.stringify(body) });
  try {
    const calls = [
      ['/api/auth/login', json({ email: 'maria@example.test', password: 'SenhaSecreta#1' })],
      ['/api/auth/register', json({ name: 'Maria', email: 'maria@example.test', password: 'SenhaSecreta#2', profile: { cpf: '123.456.789-00' } })],
      ['/api/auth/password-reset/confirm', json({ token: 'RESET_TOKEN_SECRET', newPassword: 'SenhaSecreta#3' })],
      ['/api/auth/change-password', json({ currentPassword: 'SenhaSecreta#4', newPassword: 'SenhaSecreta#5' })],
      ['/api/invitations/accept', json({ token: 'INVITE_TOKEN_SECRET', password: 'SenhaSecreta#6' })],
      ['/preferencias?token=PREFS_TOKEN_SECRET&email=maria@example.test', { headers: { cookie: 'sid=COOKIE_SID_SECRET' } }],
      ['/pesquisa?token=SURVEY_TOKEN_SECRET', {}],
      ['/api/auth/login?next=/app&token=QUERY_LOGIN_TOKEN', json({ password: 'SenhaSecreta#7' })],
    ];
    for (const [path, options] of calls) await (await fetch(`${base}${path}`, options)).text();
    assert.ok(logs.length >= calls.length);
    const serialized = JSON.stringify(logs);
    for (const secret of [
      'SenhaSecreta', 'RESET_TOKEN_SECRET', 'INVITE_TOKEN_SECRET', 'PREFS_TOKEN_SECRET', 'SURVEY_TOKEN_SECRET', 'QUERY_LOGIN_TOKEN',
      'COOKIE_SID_SECRET', 'BEARER_SECRET', 'SESSION_TOKEN_RESPONSE', 'maria@example.test', '123.456.789-00',
    ]) assert.equal(serialized.includes(secret), false, secret);
    const login = logs.find(log => log.req?.url?.startsWith('/api/auth/login?next') && log.res);
    assert.equal(login.req.url, '/api/auth/login?next=[redigido]&token=[redigido]');
    assert.deepEqual(login.req.body.keys, ['password:string']);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('Referer com query, IP e user-agent não vão para o log; Buffer e EXIF viram tamanho', async () => {
  const logs = [];
  const logger = createLogger({ write: line => logs.push(JSON.parse(line)) });
  const app = express();
  app.use(createHttpLogging(logger));
  app.get('/api/ping', (_req, res) => {
    getLogger().info({ event: 'image.fixture', exif: Buffer.from('GPS-LAT-SECRETA'), nested: { raw: JSON.parse(JSON.stringify(Buffer.from('XMP-SECRETO'))) }, width: 10, stripeSessionId: 'cs_1', documentId: 'doc_1', inputTokens: 5, emailType: 'welcome', pixels: 9, when: new Date('2026-11-08T00:00:00Z') }, 'Imagem processada.');
    res.json({ ok: true });
  });
  app.use(httpErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await (await fetch(`http://127.0.0.1:${server.address().port}/api/ping`, {
      headers: { referer: 'https://x.test/convite?token=REFERER_SECRET#hash_secreto', origin: 'https://x.test?token=ORIGIN_SECRET', 'x-forwarded-for': '198.51.100.7', 'x-real-ip': '198.51.100.8', 'user-agent': 'UA_SECRETO' },
    })).text();
    const serialized = JSON.stringify(logs);
    for (const secret of ['REFERER_SECRET', 'hash_secreto', 'ORIGIN_SECRET', '198.51.100', 'UA_SECRETO', 'GPS-LAT', 'XMP-SECRETO']) assert.equal(serialized.includes(secret), false, secret);
    const completed = logs.find(log => log.event === 'http.request.completed');
    assert.equal(completed.req.headers.referer, 'https://x.test/convite');
    assert.equal(completed.req.headers.origin, 'https://x.test');
    assert.equal('ip' in completed.req, false);
    const fixture = logs.find(log => log.event === 'image.fixture');
    assert.equal(fixture.exif, '[binário 15 bytes]');
    assert.equal(fixture.nested.raw, '[binário 11 bytes]');
    assert.equal(fixture.msg, 'Imagem processada.');
    assert.deepEqual([fixture.stripeSessionId, fixture.documentId, fixture.inputTokens, fixture.emailType, fixture.pixels, fixture.when], ['cs_1', 'doc_1', 5, 'welcome', 9, '2026-11-08T00:00:00.000Z']);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('sendMail simulado não deixa endereço, assunto, link com token nem cabeçalhos em nenhum log', async () => {
  const { sendMail } = await import('../server/mailer.ts');
  const lines = [];
  const logger = createLogger({ write: line => lines.push(line) });
  const previousDriver = process.env.MAIL_DRIVER;
  const previousKey = process.env.RESEND_API_KEY;
  delete process.env.MAIL_DRIVER;
  delete process.env.RESEND_API_KEY;
  try {
    await new Promise((resolve, reject) => {
      runWithLogger(logger, () => sendMail({
        to: 'maria.token@example.test', subject: 'Redefina a senha de Maria',
        text: 'Abra https://casamia.test/redefinir-senha#token=HASH_TOKEN_SECRET e https://casamia.test/preferencias?token=QUERY_TOKEN_SECRET',
        html: '<a href="https://casamia.test/convite#token=INVITE_TOKEN_SECRET">convite</a>',
        headers: { 'List-Unsubscribe': '<https://casamia.test/preferencias?token=UNSUB_TOKEN_SECRET>' },
      }).then(resolve, reject));
    });
    const serialized = lines.join('');
    assert.ok(lines.length >= 2);
    for (const secret of ['TOKEN_SECRET', 'maria.token', 'Redefina a senha', 'redefinir-senha', 'List-Unsubscribe']) assert.equal(serialized.includes(secret), false, secret);
    assert.match(serialized, /example\.test/);
    assert.ok(lines.some(line => JSON.parse(line).event === 'mail.simulated'));
  } finally {
    if (previousDriver === undefined) delete process.env.MAIL_DRIVER; else process.env.MAIL_DRIVER = previousDriver;
    if (previousKey !== undefined) process.env.RESEND_API_KEY = previousKey;
  }
});

test('avaliação do Nino: sem quem avaliou, sem corpo, sem tamanho e calada no sucesso', async () => {
  const logs = [];
  const logger = createLogger({ write: line => logs.push(line) });
  const app = express();
  app.use(createHttpLogging(logger));
  app.use(express.json());
  app.post('/api/nino/rating', (req, res) => {
    setLogUser('user-avaliador');
    res.status(req.body.id === 'falha' ? 400 : 204).end();
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const rate = id => fetch(`http://127.0.0.1:${server.address().port}/api/nino/rating`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, rating: 'down' }),
  });
  try {
    assert.equal((await rate('id-secreto')).status, 204);
    await delay(20);
    assert.deepEqual(logs, []);
    assert.equal((await rate('falha')).status, 400);
    await delay(20);
    const entries = logs.map(line => JSON.parse(line));
    assert.ok(entries.length > 0);
    for (const entry of entries) {
      assert.equal(entry.userId, undefined);
      assert.deepEqual(entry.req.body, { redacted: 'nino' });
      assert.equal(entry.req.headers['content-length'], undefined);
    }
    assert.doesNotMatch(logs.join(''), /user-avaliador|falha"|byteLength/);
  } finally {
    server.close();
  }
});
