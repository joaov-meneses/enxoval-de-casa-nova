// HTTP falso (nada sai para a internet nem gasta a chave). Usa um schema descartável. Rodar: npm run test:ai-db
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { strongPassword } from "./strongPassword.mjs";
import { createServer } from "node:http";
import zlib from "node:zlib";
import express from "express";
import pg from "pg";
import { getPool } from "../server/database.ts";
import { migrateDatabase } from "../server/migrations.ts";
import { registerApiRoutes } from "../server/routes.ts";
import { setJevTransportForTests } from "../server/services/jev.ts";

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
const schema = `casamia_ai_test_${randomUUID().replaceAll("-", "")}`;
let server;
let fakeJev;
let created = false;

const OWNER_EMAIL = "nino-dona@example.invalid";
const OWNER_NAME = "Marina Teste";

/** Servidor que imita POST /v1/systemone e guarda o que recebeu. */
const received = [];
function startFakeJev() {
  const instance = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let raw = Buffer.concat(chunks);
      // O SDK comprime com zstd pedidos de 1 KiB ou mais.
      if (req.headers["content-encoding"] === "zstd") raw = zlib.zstdDecompressSync(raw);
      else if (req.headers["content-encoding"] === "gzip") raw = zlib.gunzipSync(raw);
      const body = JSON.parse(raw.toString("utf8"));
      received.push({ url: req.url, auth: req.headers.authorization, body });

      const answers = {};
      for (const [id, question] of Object.entries(body.questions)) {
        if (question.type === "noul") answers[id] = { type: "noul", noul: 0.95 };
        else if (question.type === "score") {
          const levels = question.criteria.length;
          answers[id] = {
            type: "score",
            score: 3.2,
            legend: Object.fromEntries(question.criteria.map((text, index) => [String(index), text])),
            probabilities: Object.fromEntries(question.criteria.map((_, index) => [String(index), index === 3 ? 0.8 : 0.2 / (levels - 1)])),
            confidence: 0.8,
          };
        } else {
          const options = Object.keys(question.criteria);
          const pick = id === "sobreposicao" ? "Airfryer" : id === "ambiente" ? "Cozinha" : options.find((name) => name !== "__nenhum__");
          answers[id] = {
            type: "choice",
            choice: pick,
            probabilities: Object.fromEntries(options.map((name) => [name, name === pick ? 0.9 : 0.1 / (options.length - 1)])),
            confidence: 0.9,
          };
        }
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ model: "jev-1.13.0", answers, usage: { input_tokens: 10, output_tokens: 5 } }));
    });
  });
  return new Promise((resolve) => instance.listen(0, "127.0.0.1", () => resolve(instance)));
}

const profile = {
  moment: "casal",
  moveDate: "2026-12-05",
  moveDateAnswered: true,
  state: "BA",
  city: "salvador",
  housing: "apartamento",
  people: 2,
  rooms: ["cozinha", "quarto"],
  owned: "nada",
  style: "full",
  budget: "10-25",
  worries: [],
  usage: [],
  source: "",
};

const plan = {
  categories: [
    {
      name: "Cozinha",
      items: [
        { name: "Airfryer", description: "", priceCategory: 3, priority: "optional", timing: null },
        { name: "Jogo de panelas", description: "", priceCategory: 3, priority: "essential", timing: null },
      ],
    },
    {
      name: "Quarto",
      items: [{ name: "Cama de casal", description: "", priceCategory: 4, priority: "essential", timing: "first_night" }],
    },
  ],
};

try {
  fakeJev = await startFakeJev();
  // A cascata completa do catálogo (que também chama o Jev) tem teste próprio: tests/catalog-db.mjs.
  process.env.CATALOG_RESOLUTION = "off";
  process.env.TYPESAFE_API_KEY = "chave-de-teste";
  process.env.TYPESAFE_BASE_URL = `http://127.0.0.1:${fakeJev.address().port}`;
  setJevTransportForTests(undefined);

  await control.query(`CREATE SCHEMA "${schema}"`);
  created = true;
  originalUrl.searchParams.set("options", `-c search_path=${schema}`);
  process.env.DATABASE_URL = originalUrl.toString();
  process.env.COOKIE_SECURE = "false";
  await migrateDatabase();

  const app = express();
  app.use(express.json());
  registerApiRoutes(app);
  server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = "";
  const call = async (path, method = "GET", body) => {
    const response = await fetch(`${base}/api${path}`, {
      method,
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = response.headers
      .getSetCookie()
      .find((value) => value.startsWith("enxoval_session="));
    if (setCookie) cookie = setCookie.split(";")[0];
    return {
      status: response.status,
      data: response.status === 204 ? undefined : await response.json(),
    };
  };

  // 0. Sem login, nada funciona.
  assert.equal((await call("/ai/assess-item", "POST", { enxovalId: "x", name: "Torradeira" })).status, 401);

  const registered = await call("/auth/register", "POST", { email: OWNER_EMAIL, password: strongPassword() });
  assert.equal(registered.status, 201, JSON.stringify(registered.data));
  // Conta paga: este teste cobre o assess-item, não as travas do plano gratuito (tests/freemium-db.mjs).
  await getPool().query("UPDATE users SET plan = 'monthly' WHERE id = $1", [registered.data.user.id]);
  const funnel = await call("/enxovais", "POST", { name: "Casa da Marina", plan, profile, userName: OWNER_NAME });
  assert.equal(funnel.status, 201, JSON.stringify(funnel.data));
  const enxovalId = funnel.data.enxoval.id;
  const kitchen = funnel.data.categories.find((category) => category.name === "Cozinha");
  assert.ok(kitchen);

  // 2a. Item que o catálogo conhece: ambiente e redundância saem do banco, sem nenhuma chamada ao Jev.
  received.length = 0;
  const fromCatalog = await call("/ai/assess-item", "POST", { enxovalId, name: "Fritadeira elétrica", classify: true });
  assert.equal(fromCatalog.status, 200, JSON.stringify(fromCatalog.data));
  assert.equal(fromCatalog.data.source, "catalog");
  assert.equal(fromCatalog.data.catalogItem.name, "Fritadeira elétrica");
  assert.deepEqual(fromCatalog.data.environment, { id: kitchen.id, name: "Cozinha", confidence: 1 });
  assert.deepEqual(fromCatalog.data.redundancy, { probability: 1, overlapsWith: "Airfryer" }, "mesmo grupo de função da Airfryer");
  assert.equal(received.length, 0, "o catálogo responde sem consultar o Jev");
  console.log("PASS: item conhecido pelo catálogo tem ambiente e aviso de repetição sem Jev.");

  // 2b. Item novo para o catálogo: ambiente e redundância numa única chamada ao Jev.
  received.length = 0;
  const assessed = await call("/ai/assess-item", "POST", { enxovalId, name: "Fritadeira de imersão", classify: true });
  assert.equal(assessed.status, 200, JSON.stringify(assessed.data));
  assert.equal(assessed.data.available, true);
  assert.equal(assessed.data.source, "jev");
  assert.equal(assessed.data.environment.id, kitchen.id);
  assert.equal(assessed.data.environment.name, "Cozinha");
  assert.deepEqual(assessed.data.redundancy, { probability: 0.95, overlapsWith: "Airfryer" });
  assert.equal(received.length, 1, "uma chamada só para as duas perguntas");
  assert.equal(received[0].url, "/v1/systemone");
  assert.equal(received[0].auth, "Bearer chave-de-teste");
  const sent = received[0].body;
  assert.equal(sent.state.novo_item, "Fritadeira de imersão");
  assert.equal(sent.state.moradia, "apartamento");
  assert.equal(sent.state.moradores, 2);
  assert.deepEqual(sent.state.itens_por_ambiente.Cozinha.sort(), ["Airfryer", "Jogo de panelas"]);
  assert.deepEqual(Object.keys(sent.questions).sort(), ["ambiente", "redundante", "sobreposicao"]);
  // Nada pessoal sai do servidor.
  const wire = JSON.stringify(sent);
  assert.ok(!wire.includes(OWNER_EMAIL) && !wire.includes(OWNER_NAME) && !wire.includes("Marina"), "nome e e-mail ficam em casa");
  console.log("PASS: assess-item sugere o ambiente e avisa da redundância, sem enviar dados pessoais.");

  // 3. Ambiente já escolhido pela pessoa: o Jev nem é perguntado sobre o ambiente.
  received.length = 0;
  const chosen = await call("/ai/assess-item", "POST", { enxovalId, name: "Forno de convecção", classify: false });
  assert.equal(chosen.data.environment, null);
  assert.ok(chosen.data.redundancy);
  assert.ok(!("ambiente" in received[0].body.questions));
  // Nome curto demais não gasta chamada.
  received.length = 0;
  const short = await call("/ai/assess-item", "POST", { enxovalId, name: "ab", classify: true });
  assert.deepEqual(short.data, { available: true, environment: null, redundancy: null, catalogItem: null });
  assert.equal(received.length, 0);
  console.log("PASS: só pergunta o ambiente quando a pessoa ainda não escolheu; nomes curtos não consultam.");

  // 4. Outra pessoa não consulta o enxoval alheio.
  const ownerCookie = cookie;
  cookie = "";
  const stranger = await call("/auth/register", "POST", { email: "intrusa@example.invalid", password: strongPassword() });
  assert.equal(stranger.status, 201, JSON.stringify(stranger.data));
  received.length = 0;
  assert.equal((await call("/ai/assess-item", "POST", { enxovalId, name: "Torradeira", classify: true })).status, 404, "/ai/assess-item de enxoval alheio");
  assert.equal(received.length, 0);
  cookie = ownerCookie;
  console.log("PASS: só quem participa do enxoval consulta /ai/assess-item sobre ele.");

  // 5. Jev fora do ar: a rota responde vazio, sem erro.
  await new Promise((resolve) => fakeJev.close(resolve));
  fakeJev = undefined;
  setJevTransportForTests(undefined);
  process.env.TYPESAFE_BASE_URL = "http://127.0.0.1:9";
  const down = await call("/ai/assess-item", "POST", { enxovalId, name: "Panquequeira", classify: true });
  assert.equal(down.status, 200, JSON.stringify(down.data));
  assert.deepEqual(down.data, { available: true, source: "jev", catalogItem: null, environment: null, redundancy: null });
  console.log("PASS: se o Jev não responde, a rota devolve vazio e o app segue.");

  // 6. Sem chave: o Jev não é chamado, mas o catálogo local segue respondendo.
  setJevTransportForTests(null);
  assert.deepEqual((await call("/ai/assess-item", "POST", { enxovalId, name: "Panquequeira", classify: true })).data, { available: false, environment: null, redundancy: null, catalogItem: null });
  const offline = await call("/ai/assess-item", "POST", { enxovalId, name: "Torradeira", classify: true });
  assert.equal(offline.data.source, "catalog", "o catálogo continua ajudando sem a chave do Jev");
  assert.equal(offline.data.environment.id, kitchen.id);
  console.log("PASS: sem chave do Jev o app funciona com o catálogo.");
} finally {
  if (fakeJev) await new Promise((resolve) => fakeJev.close(resolve));
  if (server)
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  await getPool().end();
  if (created) await control.query(`DROP SCHEMA "${schema}" CASCADE`);
  await control.end();
}
