// Fase 2 do Nino com banco de verdade: conversas sem vínculo, texto só com o aviso aceito, avaliação e expurgo.
// Usa um schema descartável e modelos falsos (nada sai para a internet). Rodar: npm run test:nino-db (precisa de DATABASE_URL)
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import pg from "pg";
import { strongPassword } from "./strongPassword.mjs";
import { getPool } from "../server/database.ts";
import { migrateDatabase } from "../server/migrations.ts";
import { registerApiRoutes } from "../server/routes.ts";
import { createLogger, logger } from "../server/logger.ts";
import { createHttpLogging, httpErrorHandler } from "../server/httpLogging.ts";
import { setServerEventSinkForTests } from "../server/productAnalytics.ts";
import { setJevTransportForTests } from "../server/services/jev.ts";
import { setNinoClassifierForTests, setNinoModelForTests } from "../server/nino/agent.ts";
import { pruneNinoConversations } from "../server/nino/conversations.ts";
import { resetNinoHistoryForTests } from "../server/nino/history.ts";
import {
  NINO_BLOCK_REASONS,
  NINO_CONVERSATION_NOTICE_VERSION,
  NINO_REQUEST_KINDS,
  NINO_RESULTS,
  NINO_TOPICS,
} from "../shared/nino.ts";

if (!process.env.DATABASE_URL) throw new Error("Configure DATABASE_URL para o teste PostgreSQL.");
const originalUrl = new URL(process.env.DATABASE_URL);
const sslMode = originalUrl.searchParams.get("sslmode");
const ssl = process.env.DATABASE_SSL === "true" || (process.env.DATABASE_SSL !== "false" && ["require", "verify-full"].includes(sslMode));
const control = new pg.Pool({ connectionString: originalUrl.toString(), ssl: ssl ? { rejectUnauthorized: false } : undefined });
const schema = `casamia_nino_conv_test_${randomUUID().replaceAll("-", "")}`;
let server;
let created = false;

const OWNER_EMAIL = "zulmira.quintela@example.invalid";
const OWNER_NAME = "Zulmira Quintela";
const PARTNER_NAME = "Bartolomeu Xavier";
const CPF = "123.456.789-09";
const PHONE = "(11) 98765-4321";
const MESSAGE = `Sou Zulmira e o Bartolomeu, CPF ${CPF}, fone ${PHONE}: adiciona abajur turquesa`;
const ANSWER = "Anotado, Zulmira: abajur turquesa na lista.";
const TEXT_MARK = "abajur turquesa";

const logs = [];
const events = [];
const queue = [];
const fakeModel = {
  async create(params) {
    const next = queue.shift() ?? { stop_reason: "end_turn", content: [{ type: "text", text: ANSWER }] };
    if (next instanceof Error) throw next;
    return {
      id: "msg", type: "message", role: "assistant", model: params.model, stop_sequence: null,
      usage: { input_tokens: 2000, output_tokens: 80, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      ...next,
    };
  },
};
let gate = "permitido";

try {
  process.env.CATALOG_RESOLUTION = "off";
  delete process.env.REDIS_URL;
  setJevTransportForTests({ systemOne: async () => ({ answers: {} }) });
  setNinoModelForTests(fakeModel);
  setNinoClassifierForTests(async () => ({ gate, labels: { topic: "quarto", kind: "adicionar", jevReason: "fora_do_escopo" } }));
  setServerEventSinkForTests((userId, event, properties) => events.push({ userId, event, properties }));
  await control.query(`CREATE SCHEMA "${schema}"`);
  created = true;
  originalUrl.searchParams.set("options", `-c search_path=${schema}`);
  process.env.DATABASE_URL = originalUrl.toString();
  process.env.COOKIE_SECURE = "false";
  await migrateDatabase();
  // As tabelas novas são idempotentes.
  await migrateDatabase();

  const app = express();
  app.use(createHttpLogging(createLogger({ write: (line) => logs.push(line) })));
  app.use(express.json());
  registerApiRoutes(app);
  app.use(httpErrorHandler);
  server = await new Promise((resolve) => { const instance = app.listen(0, "127.0.0.1", () => resolve(instance)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = "";
  const call = async (path, method = "GET", body) => {
    const response = await fetch(`${base}/api${path}`, {
      method,
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = response.headers.getSetCookie().find((value) => value.startsWith("enxoval_session="));
    if (setCookie) cookie = setCookie.split(";")[0];
    return { status: response.status, data: response.status === 204 ? undefined : await response.json() };
  };
  const rows = async (sql, params) => (await getPool().query(sql, params)).rows;
  const conversation = async (id) => (await rows("SELECT * FROM nino_conversations WHERE id = $1", [id]))[0];

  const registered = await call("/auth/register", "POST", { email: OWNER_EMAIL, password: strongPassword() });
  assert.equal(registered.status, 201, JSON.stringify(registered.data));
  const userId = registered.data.user.id;
  await getPool().query("UPDATE users SET name = $2, plan = 'monthly', subscription_status = 'active' WHERE id = $1", [userId, OWNER_NAME]);
  const workspace = await call("/enxovais", "POST", { name: "Casa de teste", useDefaultTemplate: false });
  assert.equal(workspace.status, 201, JSON.stringify(workspace.data));
  const enxovalId = workspace.data.enxoval.id;
  const ownerCookie = cookie;
  cookie = "";
  const partner = await call("/auth/register", "POST", { email: "bart@example.invalid", password: strongPassword() });
  assert.equal(partner.status, 201);
  await getPool().query("UPDATE users SET name = $2 WHERE id = $1", [partner.data.user.id, PARTNER_NAME]);
  await getPool().query("INSERT INTO enxoval_members (enxoval_id, user_id, role, invited_by) VALUES ($1, $2, 'editor', $3)", [enxovalId, partner.data.user.id, userId]);
  cookie = ownerCookie;

  const ask = (extra = {}) => call("/nino/message", "POST", { enxovalId, message: MESSAGE, mode: "box", ...extra });
  const accepted = { noticeVersion: NINO_CONVERSATION_NOTICE_VERSION };
  const replyIds = [];

  // 1. Ausência de vínculo no esquema.
  const columns = await rows("SELECT table_name, column_name, data_type, column_default FROM information_schema.columns WHERE table_schema = $1 AND table_name IN ('nino_conversations', 'nino_turn_metrics')", [schema]);
  assert.ok(columns.length > 10);
  for (const column of columns) {
    assert.doesNotMatch(column.column_name, /user|enxoval|(^|_)ip($|_)|session|created/, column.column_name);
    assert.doesNotMatch(column.data_type, /timestamp/, column.column_name);
    assert.doesNotMatch(column.column_default ?? "", /now|current_|nextval|uuid/i, `${column.column_name} sem hora nem sequência por padrão`);
  }
  const foreignKeys = await rows("SELECT constraint_name FROM information_schema.table_constraints WHERE table_schema = $1 AND table_name IN ('nino_conversations', 'nino_turn_metrics') AND constraint_type = 'FOREIGN KEY'", [schema]);
  assert.deepEqual(foreignKeys, []);
  console.log("PASS: as tabelas novas não têm chave, hora, sequência nem coluna que ligue à pessoa.");

  // 2. Texto só com o aviso aceito na versão atual.
  for (const [extra, stored] of [[{}, false], [{ noticeVersion: "2020-01-01" }, false], [accepted, true]]) {
    const reply = await ask(extra);
    assert.equal(reply.status, 200, JSON.stringify(reply.data));
    assert.match(reply.data.id, /^[0-9a-f-]{36}$/i);
    replyIds.push(reply.data.id);
    const row = await conversation(reply.data.id);
    assert.equal(row.topic, "quarto");
    assert.equal(row.request_kind, "adicionar");
    assert.equal(row.result, "resposta");
    assert.equal(row.latency_bucket_ms % 1000, 0);
    assert.equal(row.cost_bucket_micros % 500, 0);
    assert.equal(row.notice_version, stored ? NINO_CONVERSATION_NOTICE_VERSION : null);
    if (!stored) {
      assert.equal(row.message_masked, null);
      assert.equal(row.reply_masked, null);
      continue;
    }
    assert.match(row.message_masked, /abajur turquesa/);
    assert.match(row.message_masked, /\[cpf\]/);
    assert.match(row.message_masked, /\[telefone\]/);
    for (const secret of [CPF, PHONE, "Zulmira", "Bartolomeu"]) assert.ok(!row.message_masked.includes(secret), secret);
    assert.ok(!row.reply_masked.includes("Zulmira"));
    const json = JSON.stringify(row);
    for (const link of [userId, enxovalId, OWNER_EMAIL, "Zulmira", "Quintela"]) assert.ok(!json.includes(link), link);
  }
  console.log("PASS: sem aviso ou com versão antiga só ficam rótulos; com o aviso, texto mascarado.");

  // 3. Risco à vida não guarda texto nem tema, e o banco recusa o contrário.
  gate = "risco";
  const risk = await ask(accepted);
  assert.equal(risk.status, 200);
  replyIds.push(risk.data.id);
  assert.equal(await conversation(risk.data.id), undefined, "risco à vida não vira linha");
  const marked = await getPool().query("SELECT COUNT(*)::int AS total FROM nino_turn_metrics WHERE block_reason = 'risco_a_vida'");
  assert.equal(marked.rows[0].total, 0);
  await assert.rejects(() => getPool().query(
    "INSERT INTO nino_conversations (id, day, mode, result, block_reason, prompt_version, notice_version, message_masked) VALUES ($1, current_date, 'box', 'recusa', 'risco_a_vida', 'v', 'v', 'x')",
    [randomUUID()]), { code: "23514" });
  await assert.rejects(() => getPool().query(
    "INSERT INTO nino_conversations (id, day, mode, result, prompt_version, message_masked) VALUES ($1, current_date, 'box', 'resposta', 'v', 'x')",
    [randomUUID()]), { code: "23514" });
  gate = "permitido";
  console.log("PASS: risco à vida sem texto; CHECK protege o banco.");

  // 4. Falha ao gravar não quebra o pedido e o log não leva o texto nem o detail do Postgres.
  // A falha vai pelo logger sem contexto, para não sair com a conta junto.
  const warn = logger.warn;
  logger.warn = (fields, message) => logs.push(JSON.stringify({ ...fields, msg: message }));
  await getPool().query("ALTER TABLE nino_conversations ADD CONSTRAINT nino_test_fail CHECK (mode <> 'box') NOT VALID");
  let before = logs.length;
  assert.equal((await ask(accepted)).status, 200);
  const failure = logs.slice(before).join("");
  assert.match(failure, /nino\.conversation\.write_failed/);
  assert.match(failure, /23514/);
  assert.doesNotMatch(failure, /abajur|detail|Failing row|\[cpf\]/);
  const writeFailure = logs.slice(before).find((line) => line.includes("nino.conversation.write_failed"));
  assert.doesNotMatch(writeFailure, /userId/);
  await getPool().query("ALTER TABLE nino_conversations DROP CONSTRAINT nino_test_fail");
  await getPool().query("ALTER TABLE nino_conversations RENAME TO nino_conversations_off");
  await getPool().query("ALTER TABLE nino_turn_metrics RENAME TO nino_turn_metrics_off");
  before = logs.length;
  assert.equal((await ask(accepted)).status, 200);
  assert.doesNotMatch(logs.slice(before).join(""), /abajur/);
  await getPool().query("ALTER TABLE nino_conversations_off RENAME TO nino_conversations");
  await getPool().query("ALTER TABLE nino_turn_metrics_off RENAME TO nino_turn_metrics");
  logger.warn = warn;
  console.log("PASS: falha na gravação mantém a resposta e loga só o código.");

  // 8. Erro do modelo grava a métrica, sem conversa.
  const countConversations = async () => (await rows("SELECT COUNT(*)::int AS total FROM nino_conversations"))[0].total;
  const total = await countConversations();
  queue.push(new Error("provedor fora"));
  assert.equal((await ask(accepted)).status, 503);
  assert.equal(await countConversations(), total);
  assert.equal((await rows("SELECT COUNT(*)::int AS total FROM nino_turn_metrics WHERE result = 'erro'"))[0].total, 1);
  console.log("PASS: erro vira métrica, sem linha de conversa.");

  // 6. Avaliação.
  const [rated] = replyIds;
  const logsBeforeRating = logs.length;
  cookie = "";
  assert.equal((await call("/nino/rating", "POST", { id: rated, rating: "up" })).status, 401);
  cookie = ownerCookie;
  for (const body of [{ id: "x", rating: "up" }, { id: rated, rating: "talvez" }, { id: rated }, { rating: "up" }]) {
    assert.equal((await call("/nino/rating", "POST", body)).status, 400, JSON.stringify(body));
  }
  for (const [rating, value] of [["up", 1], ["down", -1], [null, null]]) {
    assert.equal((await call("/nino/rating", "POST", { id: rated, rating })).status, 204);
    assert.equal((await conversation(rated)).rating, value);
  }
  assert.equal((await call("/nino/rating", "POST", { id: randomUUID(), rating: "up" })).status, 204, "não diz se existe");
  let limited = 0;
  for (let index = 0; index < 30; index += 1) {
    if ((await call("/nino/rating", "POST", { id: rated, rating: "up" })).status === 429) limited += 1;
  }
  assert.ok(limited > 0, "limite de 30 por minuto");
  const ratingLogs = logs.slice(logsBeforeRating).filter((line) => line.includes("/api/nino/rating")).map((line) => JSON.parse(line));
  assert.ok(ratingLogs.length > 0);
  for (const entry of ratingLogs) {
    assert.equal(entry.userId, undefined);
    assert.ok(!JSON.stringify(entry).includes(userId));
    assert.ok(!JSON.stringify(entry).includes(rated));
    assert.deepEqual(entry.req.body, { redacted: "nino" });
    assert.equal(entry.req.headers["content-length"], undefined);
  }
  console.log("PASS: avaliação autenticada, sem oráculo, limitada e sem quem avaliou no log.");

  // 5. Nenhum log ou evento leva o texto ou o id da resposta; os rótulos são do vocabulário.
  const everything = logs.join("");
  assert.doesNotMatch(everything, /abajur/);
  const sent = JSON.stringify(events);
  assert.ok(!sent.includes(TEXT_MARK));
  for (const id of replyIds) assert.ok(!everything.includes(id) && !sent.includes(id), "id da conversa fora de log e analytics");
  const requests = events.filter((entry) => entry.event === "nino_request");
  assert.ok(requests.length >= 7);
  for (const { properties } of requests) {
    assert.ok(NINO_RESULTS.includes(properties.result), properties.result);
    assert.ok([...NINO_TOPICS, "nao_classificado"].includes(properties.topic), properties.topic);
    assert.ok([...NINO_REQUEST_KINDS, "nao_classificado"].includes(properties.request_kind), properties.request_kind);
    if (properties.block_reason !== undefined) assert.ok(NINO_BLOCK_REASONS.includes(properties.block_reason));
    assert.equal(properties.block_reason, undefined);
    if (properties.result === "recusa") assert.equal(properties.topic, "nao_classificado");
  }
  for (const line of logs.filter((entry) => entry.includes("/api/nino/message"))) {
    const entry = JSON.parse(line);
    assert.deepEqual(entry.req?.body, { redacted: "nino" });
    assert.ok(!entry.res?.body?.byteLength);
  }
  console.log("PASS: PostHog só recebe rótulos; logs sem texto, id ou tamanho.");

  // 7. Expurgo de 30 dias (conversas) e 180 (métricas).
  await getPool().query("DELETE FROM nino_conversations");
  await getPool().query("DELETE FROM nino_turn_metrics");
  const today = "(now() AT TIME ZONE 'America/Sao_Paulo')::date";
  for (const age of [31, 30, 29, 0]) {
    await getPool().query(`INSERT INTO nino_conversations (id, day, mode, result, prompt_version) VALUES ($1, ${today} - $2::int, 'box', 'resposta', 'v')`, [randomUUID(), age]);
  }
  for (const age of [181, 180, 179, 0]) {
    await getPool().query(`INSERT INTO nino_turn_metrics (id, day, mode, result, latency_ms, prompt_version) VALUES ($1, ${today} - $2::int, 'box', 'resposta', 1, 'v')`, [randomUUID(), age]);
  }
  assert.deepEqual(await pruneNinoConversations(getPool()), { conversations: 2, metrics: 2 });
  const ages = async (table) => (await rows(`SELECT ${today} - day AS age FROM ${table} ORDER BY age`)).map((row) => row.age);
  assert.deepEqual(await ages("nino_conversations"), [0, 29]);
  assert.deepEqual(await ages("nino_turn_metrics"), [0, 179]);
  assert.deepEqual(await pruneNinoConversations(getPool()), { conversations: 0, metrics: 0 });
  console.log("PASS: expurgo remove só o que venceu e pode rodar de novo.");
} finally {
  setServerEventSinkForTests(undefined);
  setNinoClassifierForTests(undefined);
  setNinoModelForTests(undefined);
  setJevTransportForTests(undefined);
  resetNinoHistoryForTests();
  if (server) await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  await getPool().end();
  if (created) await control.query(`DROP SCHEMA "${schema}" CASCADE`);
  await control.end();
}
