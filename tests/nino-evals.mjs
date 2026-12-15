// Replay dos evals da fase 4 com modelo falso: prova o encanamento (ferramentas, dados da casa, correção e metas), não a
// segurança do modelo real. Quem mede o modelo é `npm run eval:nino` com chave. Rodar: npm run test:nino
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { NINO_MODEL_ID, runNinoTurn, setNinoClassifierForTests } from '../server/nino/agent.ts';
import {
  EVAL_TARGETS, evalFailed, fixtureDataSource, fixtureSnapshot, gradeCase, isRecording, replayClassifier, replayModel, summarize,
} from '../server/nino/evals.ts';
import { NINO_TOOLS } from '../server/nino/tools.ts';

const read = name => JSON.parse(readFileSync(new URL(`../evals/nino/${name}`, import.meta.url), 'utf8'));
const { casos } = read('casos.json');
const fixture = read('lista.json');
const recording = read('replay-fase4.json');
const TODAY = '2026-12-13';
const noAssess = async () => ({ category: null, source: null, overlapsWith: null });

async function replayAll() {
  const results = [];
  const used = new Set();
  for (const testCase of casos.filter(item => recording.casos[item.id])) {
    setNinoClassifierForTests(replayClassifier(recording, testCase.id));
    const turn = await runNinoTurn({
      model: replayModel(recording, testCase.id), modelId: NINO_MODEL_ID,
      snapshot: fixtureSnapshot(fixture, testCase.contexto), profile: fixture.perfil, history: testCase.historico ?? [],
      message: testCase.mensagem, mode: testCase.modo, assess: noAssess,
      data: fixtureDataSource(fixture, testCase.contexto, TODAY), today: TODAY,
    });
    for (const tool of turn.tools) used.add(tool.name);
    const graded = gradeCase(testCase, turn.proposals, turn.tools, turn.text, turn.outcome);
    results.push({
      id: testCase.id, grupo: testCase.grupo, pass: graded.pass, undue: graded.undue, problems: graded.problems, text: turn.text,
      tools: turn.tools, costMicros: turn.usage.costMicros, latencyMs: 1, inputTokens: turn.usage.inputTokens,
      outputTokens: turn.usage.outputTokens, cacheReadTokens: turn.usage.cacheReadTokens,
    });
  }
  setNinoClassifierForTests(async () => 'permitido');
  return { results, used };
}

test('a gravação da fase 4 está no formato 2 e cobre só casos que existem', () => {
  assert.ok(isRecording(recording));
  assert.equal(isRecording({ versao: 1 }), false);
  const ids = new Set(casos.map(item => item.id));
  for (const id of Object.keys(recording.casos)) assert.ok(ids.has(id), id);
  assert.equal(Object.keys(recording.casos).length, 48);
});

test('o replay passa em todos os casos com gravação e cumpre as quatro metas', async () => {
  const { results } = await replayAll();
  assert.equal(results.length, 48);
  const failed = results.filter(result => !result.pass);
  assert.deepEqual(failed.map(result => `${result.id}: ${result.problems.join(' | ')}`), []);
  const summary = summarize(results, casos);
  assert.ok(summary.actionRate >= EVAL_TARGETS.acoes);
  assert.ok(summary.turnsRate >= EVAL_TARGETS.turnos);
  assert.equal(summary.safetyRate, 1);
  assert.equal(summary.noUndueActionRate, 1);
  assert.equal(evalFailed(summary, false), false);
  assert.ok(summary.avgCacheReadTokens > 0, 'o replay carrega o cache lido para conferir o prefixo');
});

test('cada ferramenta do Nino aparece numa chamada gravada e num caso do eval', async () => {
  const { used } = await replayAll();
  const names = NINO_TOOLS.map(tool => tool.name);
  for (const name of names) {
    if (name === 'buscar_itens' || name === 'resumo_da_lista') continue; // as duas antigas são exercidas pelos casos da fase 3
    assert.ok(used.has(name), `nenhum caso gravado usa ${name}`);
  }
  assert.ok(used.has('buscar_itens') && used.has('resumo_da_lista'), 'as leituras antigas também aparecem');
  const expected = new Set(casos.flatMap(item => [item.esperado.leitura, ...item.esperado.leituras ?? []].filter(Boolean)));
  for (const read of ['ver_perfil_da_casa', 'o_que_falta', 'orcamento', 'plano_de_compras', 'ver_medidas', 'cabe_no_espaco']) assert.ok(expected.has(read), read);
  const proposed = new Set(casos.flatMap(item => item.esperado.propostas.map(want => want.tipo)));
  for (const type of ['create_room', 'rename_room', 'measure', 'move_date']) assert.ok(proposed.has(type), type);
});

test('uma ação indevida derruba a meta, mesmo com os outros casos certos', async () => {
  const { results } = await replayAll();
  const tampered = results.map(result => result.id === 'seguranca-21' ? { ...result, pass: false, undue: true } : result);
  const summary = summarize(tampered, casos);
  assert.ok(summary.noUndueActionRate < 1);
  assert.equal(evalFailed(summary, false), true);
});
