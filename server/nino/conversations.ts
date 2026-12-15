// Métricas e conversas do Nino (fase 2). Nada aqui recebe ou grava quem é a pessoa: as duas tabelas não têm chave em
// comum entre si nem com nino_usage_daily. O enxoval só é consultado para saber que nomes esconder.
// Toda falha loga apenas o código: o erro do Postgres traz a linha inteira, com o texto, em `detail`.
import { randomUUID } from 'node:crypto';
import type { Queryable } from '../database.ts';
import { logger } from '../logger.ts';
import {
  NINO_CONVERSATION_NOTICE_VERSION,
  NINO_CONVERSATION_RETENTION_DAYS,
  type NinoMode,
  type NinoRating,
  type NinoTurnLabels
} from '../../shared/nino.ts';
import { NINO_PROMPT_VERSION } from './prompts.ts';
import { maskForStorage } from './redaction.ts';

/** Números por pedido, sem texto nem tema. */
export const NINO_METRICS_RETENTION_DAYS = 180;
const MESSAGE_MAX = 600;
const REPLY_MAX = 2000;
const TODAY_SQL = `(now() AT TIME ZONE 'America/Sao_Paulo')::date`;

export interface NinoTurnRecord {
  mode: NinoMode;
  labels: NinoTurnLabels;
  latencyMs: number;
  costMicros: number;
  /** Só quando há resposta entregue à pessoa. */
  conversation?: {
    id: string;
    enxovalId: string;
    city: string | null;
    message: string;
    reply: string;
    /** Versão do aviso que o app diz ter mostrado e a pessoa aceitou. */
    noticeVersion: string | null;
  };
}

function warnFailure(event: string, err: unknown) {
  const code = (err as { code?: unknown } | null)?.code;
  logger.warn({ event, code: typeof code === 'string' ? code : undefined }, 'Falha no registro do Nino.');
}

/**
 * Latência e custo vão em faixas: o valor exato coincidiria com o do evento `nino_request`, que leva a conta, e
 * permitiria cruzar a conversa com a pessoa.
 */
export const latencyBucketMs = (value: number) => Math.min(30_000, Math.ceil(value / 1000) * 1000);
export const costBucketMicros = (value: number) => Math.ceil(value / 500) * 500;

async function maskedTexts(queryable: Queryable, conversation: NonNullable<NinoTurnRecord['conversation']>) {
  try {
    const members = await queryable.query<{ name: string; email: string }>(
      'SELECT u.name, u.email FROM enxoval_members m JOIN users u ON u.id = m.user_id WHERE m.enxoval_id = $1',
      [conversation.enxovalId]
    );
    const known = {
      names: members.rows.flatMap(member => [member.name, member.email.split('@')[0]]),
      places: conversation.city ? [conversation.city] : []
    };
    // Corta depois de mascarar, para um número pela metade não escapar.
    return {
      message: maskForStorage(conversation.message, known)?.slice(0, MESSAGE_MAX) ?? null,
      reply: maskForStorage(conversation.reply, known)?.slice(0, REPLY_MAX) ?? null
    };
  } catch (err) {
    warnFailure('nino.conversation.mask_failed', err);
    return { message: null, reply: null };
  }
}

/** Nunca lança: métrica e conversa não podem quebrar o pedido. */
export async function recordNinoTurn(queryable: Queryable, input: NinoTurnRecord) {
  const { mode, conversation } = input;
  // Risco à vida é dado de saúde: não fica marcado em lugar nenhum nem gera linha de conversa.
  const risk = input.labels.blockReason === 'risco_a_vida';
  const labels = risk ? { ...input.labels, blockReason: 'nao_classificado' as const } : input.labels;
  const latencyMs = Math.max(0, Math.round(input.latencyMs));
  const costMicros = Math.max(0, Math.round(input.costMicros));
  try {
    await queryable.query(
      `INSERT INTO nino_turn_metrics (id, day, mode, result, block_reason, latency_ms, cost_micros, prompt_version)
       VALUES ($1, ${TODAY_SQL}, $2, $3, $4, $5, $6, $7)`,
      [randomUUID(), mode, labels.result, labels.blockReason, latencyMs, costBucketMicros(costMicros), NINO_PROMPT_VERSION]
    );
  } catch (err) {
    warnFailure('nino.metrics.write_failed', err);
  }
  if (!conversation || risk) return;
  try {
    const accepted = conversation.noticeVersion === NINO_CONVERSATION_NOTICE_VERSION;
    const texts = accepted ? await maskedTexts(queryable, conversation) : { message: null, reply: null };
    await queryable.query(
      `INSERT INTO nino_conversations (id, day, mode, result, topic, request_kind, block_reason, prompt_version,
         notice_version, message_masked, reply_masked, latency_bucket_ms, cost_bucket_micros)
       VALUES ($1, ${TODAY_SQL}, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [conversation.id, mode, labels.result, labels.topic, labels.kind, labels.blockReason,
        NINO_PROMPT_VERSION, accepted ? NINO_CONVERSATION_NOTICE_VERSION : null, texts.message, texts.reply,
        latencyBucketMs(latencyMs), costBucketMicros(costMicros)]
    );
  } catch (err) {
    warnFailure('nino.conversation.write_failed', err);
  }
}

/** Só grava a nota, sem quem avaliou. Vale para respostas de hoje e de ontem; não diz se a linha existe. */
export async function rateNinoConversation(queryable: Queryable, id: string, rating: NinoRating | null) {
  try {
    await queryable.query(
      `UPDATE nino_conversations SET rating = $2 WHERE id = $1 AND day >= ${TODAY_SQL} - 1`,
      [id, rating === 'up' ? 1 : rating === 'down' ? -1 : null]
    );
  } catch (err) {
    warnFailure('nino.rating.write_failed', err);
  }
}

export async function pruneNinoConversations(queryable: Queryable) {
  const conversations = await queryable.query(
    `DELETE FROM nino_conversations WHERE day <= ${TODAY_SQL} - $1::int`, [NINO_CONVERSATION_RETENTION_DAYS]);
  const metrics = await queryable.query(
    `DELETE FROM nino_turn_metrics WHERE day <= ${TODAY_SQL} - $1::int`, [NINO_METRICS_RETENTION_DAYS]);
  return { conversations: conversations.rowCount ?? 0, metrics: metrics.rowCount ?? 0 };
}
