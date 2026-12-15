// Rotas do Nino: POST /api/nino/message (pedido na caixa ou no chat) e GET /api/nino/status.
// O servidor lê a lista, chama o modelo e devolve propostas. Quem grava é o app, pelas rotas de itens, depois que a
// pessoa confirma: limites do plano e validações continuam num lugar só.
import { randomUUID } from 'node:crypto';
import type { Request, Router } from 'express';
import { getPool, type Queryable } from '../database.ts';
import { asyncHandler, HttpError, rateLimit } from '../security.ts';
import { effectivePlanSql } from '../freemium.ts';
import { captureServerEvent } from '../productAnalytics.ts';
import { getLogger } from '../logger.ts';
import { loadProfile } from '../ai.ts';
import { assessItem, isJevConfigured, isNinoClassificationBudgetExhausted } from '../services/jev.ts';
import { findRedundancy, getCatalogIndex, matchName, recordMetric } from '../catalog/store.ts';
import { categoryForRoom } from '../../src/catalog/rooms.ts';
import { isAccountPlan, ninoDailyLimit, planLimits, type AccountPlan } from '../../src/plans.ts';
import { isItemStatus } from '../../src/itemStatus.ts';
import type { AuthUser, EnxovalCategory, EnxovalItem } from '../../src/types.ts';
import {
  NINO_MAX_MESSAGE_LENGTH,
  NINO_MODES,
  NINO_RATINGS,
  hasNinoRoom,
  isNinoScreen,
  type NinoMode,
  type NinoRating,
  type NinoReply,
  type NinoStatus
} from '../../shared/nino.ts';
import { getNinoModel, isNinoConfigured, NINO_MODEL_ID, NinoTurnError, runNinoTurn, type NinoUsage } from './agent.ts';
import { isNinoBudgetExhausted } from './budget.ts';
import { NINO_PROMPT_VERSION } from './prompts.ts';
import { loadNinoHistory, saveNinoHistory } from './history.ts';
import { latencyBucketMs, rateNinoConversation, recordNinoTurn } from './conversations.ts';
import { createNinoDataSource } from './data.ts';
import { NINO_TOOLS, type NinoAssessor, type NinoSnapshot } from './tools.ts';
import { computeRoomSlots } from '../../shared/lockedRooms.ts';

export interface NinoDependencies {
  requireUser: (req: Request) => Promise<AuthUser>;
  fetchItems: (queryable: Queryable, userId: string, enxovalId: string) => Promise<EnxovalItem[]>;
  fetchCategories: (queryable: Queryable, userId: string, enxovalId: string) => Promise<EnxovalCategory[]>;
}

const DAY_SQL = `(now() AT TIME ZONE 'America/Sao_Paulo')::date`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asPlan(value: unknown): AccountPlan {
  return isAccountPlan(value) ? value : 'free';
}

/** Plano de quem é dono do enxoval: convidados herdam o limite de quem os convidou. */
async function ownerPlan(queryable: Queryable, enxovalId: string) {
  const result = await queryable.query<{ plan: string }>(
    `SELECT ${effectivePlanSql('u')} AS plan FROM enxovais e JOIN users u ON u.id = e.owner_id WHERE e.id = $1`,
    [enxovalId]
  );
  if (!result.rows[0]) throw new HttpError(404, 'Enxoval não encontrado.');
  return asPlan(result.rows[0].plan);
}

async function usedToday(queryable: Queryable, userId: string) {
  const result = await queryable.query<{ requests: number }>(
    `SELECT requests FROM nino_usage_daily WHERE user_id = $1 AND day = ${DAY_SQL}`,
    [userId]
  );
  return result.rows[0]?.requests ?? 0;
}

/** Reserva um pedido do dia de forma atômica. Devolve o total usado, ou null quando o limite já foi atingido. */
async function reserveRequest(queryable: Queryable, userId: string, limit: number) {
  const result = await queryable.query<{ requests: number }>(`
    INSERT INTO nino_usage_daily (user_id, day, requests) VALUES ($1, ${DAY_SQL}, 1)
    ON CONFLICT (user_id, day) DO UPDATE SET requests = nino_usage_daily.requests + 1, updated_at = now()
      WHERE nino_usage_daily.requests < $2
    RETURNING requests
  `, [userId, limit]);
  return result.rows[0]?.requests ?? null;
}

/** Papel no enxoval da sessão: só o dono recebe proposta de data da mudança. */
async function memberRole(queryable: Queryable, userId: string, enxovalId: string) {
  const result = await queryable.query<{ role: string }>(
    'SELECT role FROM enxoval_members WHERE enxoval_id = $1 AND user_id = $2', [enxovalId, userId]);
  return result.rows[0]?.role === 'owner' ? 'owner' as const : 'editor' as const;
}

/** Falha do provedor não conta como pedido: a pessoa não recebeu ajuda. */
async function refundRequest(queryable: Queryable, userId: string) {
  await queryable.query(
    `UPDATE nino_usage_daily SET requests = GREATEST(requests - 1, 0), updated_at = now() WHERE user_id = $1 AND day = ${DAY_SQL}`,
    [userId]
  );
}

async function recordUsage(queryable: Queryable, userId: string, usage: NinoUsage, proposals: number) {
  await queryable.query(`
    UPDATE nino_usage_daily SET
      input_tokens = input_tokens + $2, output_tokens = output_tokens + $3,
      cache_read_tokens = cache_read_tokens + $4, cache_write_tokens = cache_write_tokens + $5,
      cost_micros = cost_micros + $6, proposals = proposals + $7, updated_at = now()
    WHERE user_id = $1 AND day = ${DAY_SQL}
  `, [userId, usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens, Math.round(usage.costMicros), proposals]);
}

export function ninoLimitError(limit: number) {
  return new HttpError(403,
    `Você já fez ${limit} pedidos ao Nino hoje, o máximo do plano gratuito. Amanhã ele volta, ou conheça os planos para pedir bem mais.`,
    'LIMIT_REACHED_NINO');
}

/** Palpite de ambiente e de item repetido: catálogo primeiro (sem custo), Jev só quando o catálogo não sabe. */
function makeAssessor(profile: Awaited<ReturnType<typeof loadProfile>>, items: EnxovalItem[]): NinoAssessor {
  return async (name, snapshot) => {
    const catalog = await getCatalogIndex();
    const known = matchName(catalog, name).item;
    if (known) {
      recordMetric('nino_assess_catalog');
      const overlapsWith = findRedundancy(catalog, known, name, items.map(item => ({ name: item.name, catalogItemId: item.catalogItemId ?? null })));
      const category = categoryForRoom(snapshot.categories, known.room) ?? null;
      return { category, source: category ? 'catalogo' : null, overlapsWith: overlapsWith ?? null };
    }
    if (!isJevConfigured() || snapshot.categories.length === 0) return { category: null, source: null, overlapsWith: null };
    recordMetric('nino_assess_jev');
    const assessment = await assessItem({
      name,
      environments: snapshot.categories.map(category => category.name),
      classify: snapshot.categories.length >= 2,
      existing: items.map(item => ({ name: item.name, environment: item.category })),
      profile
    });
    const category = assessment?.environment
      ? snapshot.categories.find(candidate => candidate.name === assessment.environment!.name) ?? null
      : null;
    if (snapshot.categories.length === 1) return { category: snapshot.categories[0], source: 'jev', overlapsWith: assessment?.redundancy?.overlapsWith ?? null };
    return { category, source: category ? 'jev' : null, overlapsWith: assessment?.redundancy?.overlapsWith ?? null };
  };
}

const UNAVAILABLE_MESSAGE = 'O Nino está descansando agora. Você pode adicionar pelo botão de sempre.';

function todayInSaoPaulo() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function registerNinoRoutes(router: Router, deps: NinoDependencies) {
  const { requireUser, fetchItems, fetchCategories } = deps;
  // Proteção contra rajadas; o limite do plano é por dia e fica no banco.
  const burst = rateLimit(20, 60_000, 'Muitos pedidos seguidos ao Nino. Aguarde um instante.');
  const ratingBurst = rateLimit(30, 60_000, 'Muitas avaliações seguidas. Aguarde um instante.');

  router.get('/nino/status', asyncHandler(async (req, res) => {
    const user = await requireUser(req);
    const enxovalId = typeof req.query.enxovalId === 'string' ? req.query.enxovalId : '';
    if (!enxovalId) throw new HttpError(400, 'Enxoval é obrigatório.');
    await fetchCategories(getPool(), user.id, enxovalId);
    const plan = await ownerPlan(getPool(), enxovalId);
    const dailyLimit = ninoDailyLimit(plan);
    const used = await usedToday(getPool(), user.id);
    const status: NinoStatus = {
      available: isNinoConfigured() && isJevConfigured() && !(await isNinoClassificationBudgetExhausted()) && !(await isNinoBudgetExhausted(getPool())),
      dailyLimit: plan === 'free' ? dailyLimit : null,
      remainingToday: plan === 'free' ? Math.max(dailyLimit - used, 0) : null
    };
    res.json(status);
  }));

  router.post('/nino/message', burst, asyncHandler(async (req, res) => {
    const user = await requireUser(req);
    const enxovalId = typeof req.body?.enxovalId === 'string' ? req.body.enxovalId : '';
    if (!enxovalId) throw new HttpError(400, 'Enxoval é obrigatório.');
    const message = typeof req.body?.message === 'string' ? req.body.message.replace(/\s+/g, ' ').trim() : '';
    if (!message) throw new HttpError(400, 'Escreva o que o Nino deve fazer.');
    if (message.length > NINO_MAX_MESSAGE_LENGTH) throw new HttpError(400, `O pedido pode ter no máximo ${NINO_MAX_MESSAGE_LENGTH} caracteres.`);
    const mode: NinoMode = (NINO_MODES as readonly string[]).includes(req.body?.mode) ? req.body.mode : 'box';
    // Versão do aviso de conversas aceito no app. Sem ela (cliente antigo ou recusa), o texto não é guardado.
    const noticeVersion = typeof req.body?.noticeVersion === 'string' && req.body.noticeVersion.length <= 40 ? req.body.noticeVersion : null;
    // Tela aberta no app, de vocabulário fechado. Valor desconhecido é ignorado e não vai para log nenhum.
    const screen = isNinoScreen(req.body?.screen) ? req.body.screen : null;
    const rawRoom = typeof req.body?.categoryId === 'string' && req.body.categoryId.length <= 64 ? req.body.categoryId : null;
    // Aleatório, sem relação com a conta: é o que o app usa para avaliar. Nunca vai para log nem analytics.
    const replyId = randomUUID();

    const pool = getPool();
    const [categories, items] = await Promise.all([
      fetchCategories(pool, user.id, enxovalId),
      fetchItems(pool, user.id, enxovalId)
    ]);
    // O cômodo aberto só vale se for deste enxoval. Um que foi apagado não pode quebrar a conversa: é ignorado.
    const roomId = screen && hasNinoRoom(screen) && categories.some(category => category.id === rawRoom) ? rawRoom : null;
    const model = getNinoModel();
    if (!model) throw new HttpError(503, UNAVAILABLE_MESSAGE, 'NINO_UNAVAILABLE');

    const plan = await ownerPlan(pool, enxovalId);
    const dailyLimit = ninoDailyLimit(plan);
    // Teto global do dia: antes de reservar, para não gastar a cota de ninguém.
    if (await isNinoBudgetExhausted(pool)) {
      captureServerEvent(user.id, 'nino_request', { mode, outcome: 'budget', plan });
      throw new HttpError(503, UNAVAILABLE_MESSAGE, 'NINO_UNAVAILABLE');
    }
    const used = await reserveRequest(pool, user.id, dailyLimit);
    if (used === null) {
      captureServerEvent(user.id, 'nino_request', { mode, outcome: 'limit', plan });
      throw ninoLimitError(dailyLimit);
    }

    const profile = await loadProfile(pool, enxovalId);
    // O histórico é o que o servidor guardou; o que vier no corpo do pedido é ignorado. `fresh` começa outra conversa.
    const fresh = mode === 'box' || req.body?.fresh === true;
    let history;
    try {
      history = mode === 'chat' && !fresh ? await loadNinoHistory(user.id, enxovalId) : [];
    } catch (err) {
      await refundRequest(pool, user.id).catch(() => {});
      getLogger().warn({ event: 'nino.history.failed', err }, 'Nino history read failed.');
      throw new HttpError(503, UNAVAILABLE_MESSAGE, 'NINO_UNAVAILABLE');
    }
    const limits = planLimits(plan);
    const today = todayInSaoPaulo();
    const snapshot: NinoSnapshot = {
      role: await memberRole(pool, user.id, enxovalId),
      categories: categories.map(category => ({ id: category.id, name: category.name })),
      items: items.map(item => ({
        id: item.id,
        name: item.name,
        categoryId: item.categoryId,
        status: isItemStatus(item.status) ? item.status : 'researching',
        priceCents: item.priceCents,
        quantity: item.quantity
      })),
      limits: { environments: limits.environments, itemsPerEnvironment: limits.itemsPerEnvironment },
      lockedCategoryIds: categories.filter(category => category.locked).map(category => category.id),
      freeRoomSlots: limits.environments === null ? null : computeRoomSlots(categories, limits.environments).free
    };

    const started = Date.now();
    let result;
    try {
      result = await runNinoTurn({
        model,
        snapshot,
        profile,
        history,
        message,
        mode,
        assess: makeAssessor(profile, items),
        data: createNinoDataSource({ queryable: pool, enxovalId, items, profile, today }),
        today,
        screen: screen ? { id: screen, roomId } : null
      });
    } catch (err) {
      // Chamadas já pagas entram no teto do dia, mesmo sem resposta para a pessoa.
      if (err instanceof NinoTurnError && err.usage.calls > 0) {
        await recordUsage(pool, user.id, err.usage, 0).catch(usageErr =>
          getLogger().warn({ event: 'nino.usage.failed', err: usageErr }, 'Nino usage write failed.'));
      }
      await refundRequest(pool, user.id).catch(() => {});
      getLogger().warn({ event: 'nino.request.failed', err: err instanceof NinoTurnError ? err.cause : err }, 'Nino request failed.');
      const latencyMs = Date.now() - started;
      const subject = err instanceof NinoTurnError ? err.labels : undefined;
      // Só o número: sem resposta entregue, não há conversa para guardar.
      await recordNinoTurn(pool, {
        mode, latencyMs, costMicros: err instanceof NinoTurnError ? err.usage.costMicros : 0,
        labels: { result: 'erro', topic: null, kind: null, blockReason: null }
      });
      captureServerEvent(user.id, 'nino_request', {
        mode, outcome: 'error', plan, latency_ms: latencyMs, result: 'erro',
        topic: subject?.topic ?? 'nao_classificado', request_kind: subject?.kind ?? 'nao_classificado'
      });
      throw new HttpError(503, 'O Nino não conseguiu responder agora. Tente de novo em instantes.', 'NINO_UNAVAILABLE');
    }

    await recordUsage(pool, user.id, result.usage, result.proposals.length).catch(err =>
      getLogger().warn({ event: 'nino.usage.failed', err }, 'Nino usage write failed.'));
    // Só a conversa precisa de memória: o pedido rápido não guarda texto.
    if (mode === 'chat') {
      try {
        await saveNinoHistory(user.id, enxovalId, [
        ...history,
        { role: 'user', text: message },
        { role: 'assistant', text: result.text }
        ]);
      } catch (err) {
        await refundRequest(pool, user.id).catch(() => {});
        getLogger().warn({ event: 'nino.history.failed', err }, 'Nino history write failed.');
        throw new HttpError(503, UNAVAILABLE_MESSAGE, 'NINO_UNAVAILABLE');
      }
    }
    recordMetric('nino_request');
    const latencyMs = Date.now() - started;
    const { labels } = result;
    // Recusa vai neutra: senão o que falta no evento revelaria um caso de risco à vida, que é dado de saúde.
    const shared = labels.result === 'recusa' ? { topic: null, kind: null } : labels;
    // Sem texto de pedido nem de resposta: só o necessário para custo, qualidade e conversão.
    captureServerEvent(user.id, 'nino_request', {
      mode,
      outcome: result.outcome,
      plan,
      model: NINO_MODEL_ID,
      prompt_version: NINO_PROMPT_VERSION,
      // Só nomes de ferramentas que existem: o que o modelo inventar não vai para o analytics.
      tools: result.tools.map(tool => tool.name).filter(name => NINO_TOOLS.some(tool => tool.name === name)).join(',') || 'none',
      proposals: result.proposals.length,
      model_calls: result.usage.calls,
      input_tokens: result.usage.inputTokens,
      output_tokens: result.usage.outputTokens,
      cache_read_tokens: result.usage.cacheReadTokens,
      cost_usd: Number((result.usage.costMicros / 1_000_000).toFixed(6)),
      // Em faixas: o valor exato ligaria a conta à linha de `nino_turn_metrics`.
      latency_ms: latencyBucketMs(latencyMs),
      result: labels.result,
      topic: shared.topic ?? 'nao_classificado',
      request_kind: shared.kind ?? 'nao_classificado'
    });
    // Sem a pessoa: rótulos, números e, só com o aviso aceito, o texto mascarado. Uma falha aqui não afeta a resposta.
    await recordNinoTurn(pool, {
      mode, labels, latencyMs, costMicros: result.usage.costMicros,
      conversation: { id: replyId, enxovalId, city: profile.city, message, reply: result.text, noticeVersion }
    });

    const reply: NinoReply = {
      id: replyId,
      text: result.text,
      proposals: result.proposals,
      remainingToday: plan === 'free' ? Math.max(dailyLimit - used, 0) : null
    };
    res.json(reply);
  }));

  // Sem `/feedback` no nome: esse caminho tem exceção no middleware de acesso. Não registra quem avaliou.
  router.post('/nino/rating', ratingBurst, asyncHandler(async (req, res) => {
    await requireUser(req);
    const id = typeof req.body?.id === 'string' ? req.body.id : '';
    const rating = req.body?.rating as NinoRating | null;
    if (!UUID.test(id) || !(rating === null || (NINO_RATINGS as readonly unknown[]).includes(rating))) {
      throw new HttpError(400, 'Avaliação inválida.');
    }
    await rateNinoConversation(getPool(), id, rating);
    res.status(204).end();
  }));
}
