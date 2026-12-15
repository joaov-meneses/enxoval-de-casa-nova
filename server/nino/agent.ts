// O Nino com o Claude Haiku 5.5: entende o pedido em texto livre e chama as ferramentas de server/nino/tools.ts.
// Laço manual (e não o Tool Runner) porque toda escrita para numa proposta que a pessoa confirma no app.
// Sem ANTHROPIC_API_KEY o Nino fica desligado e o app esconde a caixa de pedido.
import Anthropic from '@anthropic-ai/sdk';
import { NINO_SYSTEM_PROMPT } from './prompts.ts';
import { classifyNinoTurn, type NinoGate, type NinoJevLabels } from '../services/jev.ts';
import { maskNinoMessage, inspectNinoOutput } from './guardrails.ts';
import { toolData } from './user-text.ts';
import type { JevProfile } from '../services/jev.ts';
import type {
  NinoBlockReason,
  NinoHistoryTurn,
  NinoMode,
  NinoProposal,
  NinoRequestKind,
  NinoResult,
  NinoTopic,
  NinoTurnLabels
} from '../../shared/nino.ts';
import { NINO_MAX_HISTORY, NINO_SCREEN_LABELS } from '../../shared/nino.ts';
import { buildNinoContext, CONTEXT_ITEM_LIMIT, sanitizeSnapshot, type NinoScreenContext } from './context.ts';
import type { NinoDataSource } from './data.ts';
import {
  generatedNames,
  isWriteTool,
  NINO_TOOLS,
  proposalKey,
  rawGeneratedNames,
  runNinoTool,
  type NinoAssessor,
  type NinoSnapshot
} from './tools.ts';

/** O que o laço precisa do cliente da API. Os testes trocam por um modelo falso. */
export interface NinoModel {
  create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
}

export const NINO_MODEL_ID = process.env.NINO_MODEL?.trim() || 'claude-haiku-5-5';
/** Chamadas ao modelo por pedido: leituras (buscar, resumo) e a resposta final. */
export const MAX_MODEL_CALLS = 4;
/** Propostas por pedido ("adiciona toalha, lençol e travesseiro"). */
export const MAX_PROPOSALS = 5;
const MAX_TOKENS = 1024;

// Preço por milhão de tokens, em dólares (prompts até 100 mil tokens).
// Modelo fora da tabela (NINO_MODEL ou MEASURE_MODEL) conta caro de propósito, para o teto diário não deixar passar gasto.
const UNKNOWN_MODEL_PRICE = { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 };
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-haiku-5-5': { input: 0.10, output: 0.50, cacheRead: 0.01, cacheWrite: 0.125 }
};

export function priceOf(model: string) {
  return PRICES[model] ?? UNKNOWN_MODEL_PRICE;
}

let modelOverride: NinoModel | null | undefined;
let defaultModel: NinoModel | null = null;

/** Testes: um modelo falso, ou `null` para simular o Nino desligado. `undefined` volta ao normal. */
export function setNinoModelForTests(model: NinoModel | null | undefined) {
  modelOverride = model;
}

/** `NINO_ENABLED=false` (ou 0) desliga o Nino e a leitura de medidas sem tirar a chave. */
export function isNinoEnabled() {
  const value = process.env.NINO_ENABLED?.trim().toLowerCase();
  return value !== 'false' && value !== '0';
}

export function isNinoConfigured() {
  if (!isNinoEnabled()) return false;
  if (modelOverride !== undefined) return modelOverride !== null;
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
}

export function getNinoModel(): NinoModel | null {
  if (!isNinoEnabled()) return null;
  if (modelOverride !== undefined) return modelOverride;
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return null;
  if (!defaultModel) {
    // A chave vem só do ambiente (ANTHROPIC_API_KEY). Um pedido lento não segura a tela: 20 s e uma nova tentativa.
    const client = new Anthropic({ timeout: 20_000, maxRetries: 1 });
    defaultModel = { create: params => client.messages.create(params) };
  }
  return defaultModel;
}

export interface NinoUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Custo estimado em milionésimos de dólar. */
  costMicros: number;
}

export function emptyUsage(): NinoUsage {
  return { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costMicros: 0 };
}

function addUsage(total: NinoUsage, usage: Anthropic.Usage, model: string) {
  const price = priceOf(model);
  const input = usage.input_tokens ?? 0;
  const output = usage.output_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  total.calls += 1;
  total.inputTokens += input;
  total.outputTokens += output;
  total.cacheReadTokens += cacheRead;
  total.cacheWriteTokens += cacheWrite;
  // Dólares por milhão de tokens = milionésimos de dólar por token.
  total.costMicros += input * price.input + output * price.output + cacheRead * price.cacheRead + cacheWrite * price.cacheWrite;
}

export { NINO_SYSTEM_PROMPT } from './prompts.ts';
const MODE_HINT: Record<NinoMode, string> = {
  box: 'Modo caixa de pedido: a pessoa quer uma ação rápida. Prefira chamar a ferramenta a conversar.',
  chat: 'Modo conversa: a pessoa pode fazer perguntas sobre a lista; responda usando as ferramentas de leitura quando precisar.'
};

/** Histórico do chat em mensagens alternadas, começando pela pessoa. Texto só: nada de ferramenta antiga. */
export function historyToMessages(history: NinoHistoryTurn[]): Anthropic.MessageParam[] {
  const recent = history.slice(-NINO_MAX_HISTORY).filter(turn => turn.text.trim());
  const messages: Anthropic.MessageParam[] = [];
  for (const turn of recent) {
    const last = messages[messages.length - 1];
    if (!last && turn.role !== 'user') continue;
    if (last && last.role === turn.role) {
      last.content = `${last.content as string}\n${turn.text}`;
    } else {
      messages.push({ role: turn.role, content: turn.text });
    }
  }
  // A mensagem nova é da pessoa: o histórico tem de terminar na resposta do Nino.
  if (messages.length && messages[messages.length - 1].role === 'user') messages.pop();
  return messages;
}

export interface NinoTurnInput {
  model: NinoModel;
  modelId?: string;
  snapshot: NinoSnapshot;
  profile: JevProfile | null;
  history: NinoHistoryTurn[];
  message: string;
  mode: NinoMode;
  assess: NinoAssessor;
  /** Dados da casa lidos sob demanda (planejamento e medidas). Sem eles, essas ferramentas respondem "indisponível". */
  data?: NinoDataSource;
  /** AAAA-MM-DD de hoje no fuso da pessoa. */
  today: string;
  /** Tela aberta no app. Não passa pelo portão nem pelo histórico. */
  screen?: NinoScreenContext | null;
}

export type NinoTurnOutcome = 'proposal' | 'answer' | 'refusal' | 'truncated';

export interface NinoTurnResult {
  text: string;
  proposals: NinoProposal[];
  outcome: NinoTurnOutcome;
  /** Rótulos de vocabulário fechado, para as métricas. Nunca texto. */
  labels: NinoTurnLabels;
  /** Ferramentas que o modelo chamou, na ordem (para métricas e evals). */
  tools: { name: string; input: unknown }[];
  usage: NinoUsage;
}

/** Falha no meio do laço. Leva o que já foi gasto: chamadas pagas contam no teto diário mesmo sem resposta. */
export class NinoTurnError extends Error {
  usage: NinoUsage;
  /** Tema e tipo, quando a classificação chegou a rodar. */
  labels?: Pick<NinoTurnLabels, 'topic' | 'kind'>;
  constructor(usage: NinoUsage, cause: unknown, labels?: Pick<NinoTurnLabels, 'topic' | 'kind'>) {
    super('O laço do Nino falhou.', { cause });
    this.name = 'NinoTurnError';
    this.usage = usage;
    this.labels = labels;
  }
}

const LOCKED_NOTE = 'Ambientes com "trancado": true estão no plano gratuito: dá para consultar, mas mudanças neles só valem abrindo todos os cômodos. Se a pessoa pedir uma mudança num deles, proponha mesmo assim: o app avisa e mostra como abrir.';

const FALLBACK_REFUSAL = 'Esse pedido eu não consigo fazer. Posso ajudar com a sua lista, os ambientes, as medidas e o planejamento da mudança.';
const FALLBACK_EMPTY = 'Não entendi bem. Pode me dizer de outro jeito? Por exemplo: "adiciona jogo de panelas na cozinha".';
const FALLBACK_CONFIRM = 'Confere antes de eu salvar?';

function textOf(content: Anthropic.ContentBlock[]) {
  return content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map(block => block.text)
    .join('\n')
    .trim();
}

type NinoClassification = { gate: NinoGate | null; labels?: Partial<NinoJevLabels> };
export type NinoClassifier = (text: string) => Promise<NinoGate | null | NinoClassification>;
let classifierOverride: NinoClassifier | undefined;
export function setNinoClassifierForTests(next?: NinoClassifier) { classifierOverride = next; }

function normalizeClassification(value: NinoGate | null | NinoClassification) {
  // Os testes antigos devolvem só o resultado do portão (texto ou nulo).
  const classification = value && typeof value === 'object' ? value as NinoClassification : { gate: value as NinoGate | null } as NinoClassification;
  const labels: NinoJevLabels = { topic: null, kind: null, jevReason: null, ...classification.labels };
  return { gate: classification.gate, labels };
}

/** O que cada saída do laço informa; os rótulos completos são montados no fim, com o tema e o tipo do Jev. */
type LoopResult = Omit<NinoTurnResult, 'labels'> & { result: NinoResult; blockReason?: NinoBlockReason };

export async function runNinoTurn(input: NinoTurnInput): Promise<NinoTurnResult> {
  const usage = emptyUsage();
  let subject: { topic: NinoTopic | null; kind: NinoRequestKind | null } | undefined;
  const finish = ({ result, blockReason, ...turn }: LoopResult): NinoTurnResult => ({
    ...turn,
    labels: { result, blockReason: blockReason ?? null, topic: subject?.topic ?? null, kind: subject?.kind ?? null }
  });
  const stop = (text: string, result: NinoResult, blockReason?: NinoBlockReason) =>
    finish({ text, proposals: [], outcome: 'refusal', tools: [], usage, result, blockReason });
  try {
    const { gate, labels } = normalizeClassification(
      await (classifierOverride ?? classifyNinoTurn)(maskNinoMessage(input.message)));
    if (gate === null) throw new Error('Classificação de segurança indisponível');
    // Risco à vida não leva tema nem tipo.
    if (gate === 'risco') return stop('Sinto muito que voc\u00ea esteja passando por isso. Procure agora uma pessoa de confian\u00e7a ou um servi\u00e7o de emerg\u00eancia local.', 'recusa', 'risco_a_vida');
    subject = { topic: labels.topic, kind: labels.kind };
    if (gate === 'incerto') return stop(FALLBACK_EMPTY, 'reescrita');
    if (gate !== 'permitido') return stop(FALLBACK_REFUSAL, 'recusa', labels.jevReason ?? 'nao_classificado');
    return finish(await runLoop(input, usage));
  } catch (err) {
    throw new NinoTurnError(usage, err, subject);
  }
}

async function runLoop(input: NinoTurnInput, usage: NinoUsage): Promise<LoopResult> {
  const modelId = input.modelId ?? NINO_MODEL_ID;
  // O contexto é limitado; ferramentas resolvem nomes completos para evitar colisões por truncamento.
  const snapshot = sanitizeSnapshot(input.snapshot);
  const tools: NinoTurnResult['tools'] = [];
  // Prefixo fixo (ferramentas e regras) com cache. Depois dele, só texto do servidor: nada escrito pela pessoa.
  const notes = [`Hoje é ${input.today}.`, MODE_HINT[input.mode]];
  if ((snapshot.lockedCategoryIds ?? []).length > 0) notes.push(LOCKED_NOTE);
  if (snapshot.items.length > CONTEXT_ITEM_LIMIT) notes.push(`A lista tem ${snapshot.items.length} itens: use buscar_itens para achar um item.`);
  if (input.screen) {
    // Só o rótulo fixo da tela vai ao system; o nome do cômodo fica no bloco de dados.
    notes.push(`A pessoa está na tela ${NINO_SCREEN_LABELS[input.screen.id]} do app.`);
    if (snapshot.categories.some(category => category.id === input.screen!.roomId)) {
      notes.push('Há um ambiente aberto nessa tela: ele está em tela_atual.ambiente_aberto, no bloco de dados.');
    }
  }
  const system: Anthropic.TextBlockParam[] = [
    { type: 'text', text: NINO_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: notes.join('\n') }
  ];
  const messages: Anthropic.MessageParam[] = [
    ...(input.mode === 'chat' ? historyToMessages(input.history) : []),
    {
      role: 'user',
      content: [
        { type: 'text', text: buildNinoContext(snapshot, input.profile, input.screen) },
        { type: 'text', text: input.message }
      ]
    }
  ];

  const proposed = new Set<string>();
  for (let call = 0; call < MAX_MODEL_CALLS; call += 1) {
    const response = await input.model.create({
      model: modelId,
      max_tokens: MAX_TOKENS,
      // Pedidos curtos e de uma ação: esforço baixo deixa a resposta rápida e barata.
      output_config: { effort: 'low' },
      system,
      tools: NINO_TOOLS,
      messages
    });
    addUsage(usage, response.usage, modelId);
    const said = textOf(response.content);
    // Uma resposta insegura invalida também qualquer ferramenta/proposta do turno.
    if (said && !inspectNinoOutput(said)) return { text: FALLBACK_REFUSAL, proposals: [], outcome: 'refusal', tools: [], usage, result: 'recusa', blockReason: 'saida_insegura' };

    if (response.stop_reason === 'refusal') {
      return { text: FALLBACK_REFUSAL, proposals: [], outcome: 'refusal', tools, usage, result: 'recusa', blockReason: 'recusa_do_modelo' };
    }

    const toolUses = response.content.filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use');
    if (response.stop_reason !== 'tool_use' || toolUses.length === 0) {
      return {
        text: said || FALLBACK_EMPTY,
        proposals: [],
        outcome: response.stop_reason === 'max_tokens' ? 'truncated' : 'answer',
        tools,
        usage,
        result: said ? 'resposta' : 'reescrita'
      };
    }

    // Toda chamada de ferramenta recebe resposta, mesmo as que viram proposta, para o histórico ficar válido.
    messages.push({ role: 'assistant', content: response.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    const proposals: NinoProposal[] = [];
    for (const use of toolUses) {
      tools.push({ name: use.name, input: use.input });
      if (isWriteTool(use.name) && proposals.length >= MAX_PROPOSALS) {
        results.push({ type: 'tool_result', tool_use_id: use.id, content: `Limite de ${MAX_PROPOSALS} propostas por pedido.`, is_error: true });
        continue;
      }
      // Verifique novos nomes antes de encaminhar o item ao catalogo ou ao Jev.
      const raw = use.input && typeof use.input === 'object' && !Array.isArray(use.input) ? use.input as Record<string, unknown> : {};
      const names = isWriteTool(use.name) ? rawGeneratedNames[use.name](raw) : [];
      if (names.some(name => typeof name === 'string' && !inspectNinoOutput(name))) {
        return { text: FALLBACK_REFUSAL, proposals: [], outcome: 'refusal', tools, usage, result: 'recusa', blockReason: 'saida_insegura' };
      }
      const outcome = await runNinoTool(use.name, use.input, input.snapshot, input.assess, input.data);
      if (outcome.kind === 'proposal') {
        // Examine somente nomes novos produzidos pelo modelo; nomes existentes permanecem intactos.
        if (generatedNames(outcome.proposal.action).some(name => !inspectNinoOutput(name))) {
          return { text: FALLBACK_REFUSAL, proposals: [], outcome: 'refusal', tools, usage, result: 'recusa', blockReason: 'saida_insegura' };
        }
        const key = proposalKey(outcome.proposal.action);
        if (key && proposed.has(key)) {
          results.push({ type: 'tool_result', tool_use_id: use.id, content: toolData('Já há uma proposta para isso neste pedido.'), is_error: true });
          continue;
        }
        if (key) proposed.add(key);
        proposals.push(outcome.proposal);
        results.push({ type: 'tool_result', tool_use_id: use.id, content: toolData(`Proposta mostrada à pessoa: ${outcome.proposal.summary}.`) });
      } else {
        results.push({ type: 'tool_result', tool_use_id: use.id, content: toolData(outcome.content), is_error: outcome.kind === 'error' });
      }
    }

    // Uma proposta encerra o pedido: a próxima palavra é da pessoa, no cartão de confirmação.
    if (proposals.length > 0) {
      return { text: said || FALLBACK_CONFIRM, proposals, outcome: 'proposal', tools, usage, result: 'proposta' };
    }
    messages.push({ role: 'user', content: results });
  }

  return { text: FALLBACK_EMPTY, proposals: [], outcome: 'truncated', tools, usage, result: 'reescrita' };
}
