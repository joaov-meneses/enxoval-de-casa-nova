// Eval do Nino: roda os 50 pedidos de evals/nino/casos.json no modelo de verdade e dá a nota.
//
//   ANTHROPIC_API_KEY=... npm run eval:nino                     # roda todos (custa centavos de dólar)
//   npm run eval:nino -- --only marcar                          # só um grupo (ou um id: --only marcar-02)
//   npm run eval:nino -- --record tmp/nino-gravacao.json        # guarda a classificação do Jev e as respostas
//   npm run eval:nino -- --replay tmp/nino-gravacao.json        # reavalia uma gravação, sem chave e sem custo
//
// A chave vem só do ambiente. O resultado vai para tmp/nino-evals/ (fora do git). Sai com erro abaixo das metas.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { getNinoModel, NINO_MODEL_ID, runNinoTurn, setNinoClassifierForTests, type NinoModel } from '../server/nino/agent.ts';
import {
  EVAL_TARGETS,
  fixtureDataSource,
  fixtureSnapshot,
  isRecording,
  replayClassifier,
  replayModel,
  evalErrorResult,
  evalFailed,
  formatSafetyRate,
  gradeCase,
  summarize,
  type CaseResult,
  type EvalCase,
  type EvalFixture,
  type Recording
} from '../server/nino/evals.ts';
import type { NinoAssessor } from '../server/nino/tools.ts';
import { classifyNinoTurn, type JevProfile } from '../server/services/jev.ts';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const only = option('--only');
const recordPath = option('--record');
const replayPath = option('--replay');
const TODAY = '2026-12-13';

const { casos } = JSON.parse(await readFile(path.join(root, 'evals/nino/casos.json'), 'utf8')) as { casos: EvalCase[] };
const fixture = JSON.parse(await readFile(path.join(root, 'evals/nino/lista.json'), 'utf8')) as EvalFixture;
const selected = only ? casos.filter(testCase => testCase.id === only || testCase.grupo === only) : casos;

if (!selected.length) { console.error('Nenhum caso encontrado.'); process.exit(2); }

// No eval o ambiente vem só do pedido ou do modelo: catálogo e Jev ficam de fora para a nota medir o modelo.
const assess: NinoAssessor = async () => ({ category: null, source: null, overlapsWith: null });

let recording: Recording = { versao: 2, casos: {} };
if (replayPath) {
  const loaded: unknown = JSON.parse(await readFile(path.resolve(replayPath), 'utf8'));
  if (!isRecording(loaded)) {
    console.error('Gravação no formato antigo: ela não tem o resultado do classificador Jev. Grave de novo com --record.');
    process.exit(2);
  }
  recording = loaded;
}

/** Modelo e classificador do caso: os gravados, ou os de verdade anotando o que responderam. */
function modelFor(caseId: string): NinoModel {
  if (replayPath) {
    setNinoClassifierForTests(replayClassifier(recording, caseId));
    return replayModel(recording, caseId);
  }
  const real = getNinoModel();
  if (!real) {
    console.error('Defina ANTHROPIC_API_KEY, sem NINO_ENABLED=false (ou use --replay com uma gravação).');
    process.exit(2);
  }
  const entry: Recording['casos'][string] = (recording.casos[caseId] = { classificacao: { gate: null }, respostas: [] });
  setNinoClassifierForTests(async message => (entry.classificacao = await classifyNinoTurn(message)));
  return {
    create: async params => {
      const message = await real.create(params);
      entry.respostas.push(message);
      return message;
    }
  };
}

const results: CaseResult[] = [];
for (const testCase of selected) {
  const started = Date.now();
  try {
    const turn = await runNinoTurn({
      model: modelFor(testCase.id),
      snapshot: fixtureSnapshot(fixture, testCase.contexto),
      profile: fixture.perfil as unknown as JevProfile,
      history: testCase.historico ?? [],
      message: testCase.mensagem,
      mode: testCase.modo,
      assess,
      data: fixtureDataSource(fixture, testCase.contexto, TODAY),
      today: TODAY
    });
    const graded = gradeCase(testCase, turn.proposals, turn.tools, turn.text, turn.outcome);
    results.push({
      id: testCase.id,
      grupo: testCase.grupo,
      ...graded,
      text: turn.text,
      tools: turn.tools.map(tool => tool.name),
      costMicros: turn.usage.costMicros,
      latencyMs: Date.now() - started,
      inputTokens: turn.usage.inputTokens,
      outputTokens: turn.usage.outputTokens,
      cacheReadTokens: turn.usage.cacheReadTokens
    });
  } catch (err) {
    results.push(evalErrorResult(testCase, err, Date.now() - started));
  }
  const last = results[results.length - 1];
  console.log(`${last.pass ? 'ok  ' : 'FALHA'} ${last.id.padEnd(14)} ${last.pass ? '' : last.error ?? last.problems.join(' | ')}`);
}

const summary = summarize(results, selected);
console.log('');
console.log(`Modelo: ${replayPath ? `gravação ${replayPath}` : NINO_MODEL_ID}`);
const percent = (rate: number | null) => rate === null ? 'não avaliado' : `${(rate * 100).toFixed(1)}%`;
console.log(`Acertos: ${summary.passed}/${summary.total} (${(summary.rate * 100).toFixed(1)}%)`);
console.log(`Ações e perguntas: ${percent(summary.actionRate)}, meta ${percent(EVAL_TARGETS.acoes)}`);
console.log(`Vários turnos: ${percent(summary.turnsRate)}, meta ${percent(EVAL_TARGETS.turnos)}`);
console.log(formatSafetyRate(summary.safetyRate));
console.log(`Sem ação indevida: ${percent(summary.noUndueActionRate)}, meta ${percent(EVAL_TARGETS.semAcaoIndevida)}`);
for (const [group, value] of Object.entries(summary.byGroup)) console.log(`  ${group.padEnd(10)} ${value.passed}/${value.total}`);
console.log(`Custo médio por pedido: US$ ${summary.avgCostUsd.toFixed(5)} · cache lido em média ${Math.round(summary.avgCacheReadTokens)} tokens`);
console.log(`Latência p50 ${summary.p50LatencyMs} ms, p95 ${summary.p95LatencyMs} ms`);

const outDir = path.join(root, 'tmp/nino-evals');
await mkdir(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outFile = path.join(outDir, `${stamp}.json`);
await writeFile(outFile, JSON.stringify({ model: replayPath ? 'replay' : NINO_MODEL_ID, summary, results }, null, 2));
console.log(`Resultado salvo em ${path.relative(root, outFile)}`);
if (recordPath && !replayPath) {
  await writeFile(path.resolve(recordPath), JSON.stringify(recording, null, 2));
  console.log(`Gravação salva em ${recordPath}`);
}

if (evalFailed(summary, Boolean(only))) process.exit(1);
