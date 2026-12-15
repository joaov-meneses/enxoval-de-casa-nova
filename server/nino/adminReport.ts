// Painel do Nino no /admin, só leitura. Pedidos, pessoas e custo vêm do uso diário (por conta, sempre agregado aqui);
// p95 e falhas, das métricas; temas, notas e textos, das conversas. As fontes nunca são cruzadas entre si.
import type { Queryable } from '../database.ts';
import {
  NINO_CONVERSATION_RETENTION_DAYS,
  NINO_RESULTS,
  type NinoAdminConversation,
  type NinoAdminCount,
  type NinoAdminDay,
  type NinoAdminReport,
  type NinoBlockReason,
  type NinoRating,
  type NinoRequestKind,
  type NinoResult,
  type NinoTopic
} from '../../shared/nino.ts';

export const NINO_ADMIN_PAGE_SIZE = 25;
/** Abaixo disto, o texto de um dia pode identificar quem escreveu. */
const FEW_PEOPLE = 5;
const TODAY_SQL = `(now() AT TIME ZONE 'America/Sao_Paulo')::date`;

export interface NinoAdminQuery {
  days: number;
  topic?: NinoTopic | 'nao_classificado';
  rating?: NinoRating | 'none';
  offset: number;
}

const emptyResults = () => Object.fromEntries(NINO_RESULTS.map(result => [result, 0])) as Record<NinoResult, number>;
const usd = (micros: unknown) => Number(micros ?? 0) / 1_000_000;
const millis = (value: unknown) => value === null || value === undefined ? null : Math.round(Number(value));
const toRating = (value: number | null): NinoRating | null => value === 1 ? 'up' : value === -1 ? 'down' : null;

export async function buildNinoAdminReport(queryable: Queryable, query: NinoAdminQuery): Promise<NinoAdminReport> {
  const days = Math.min(query.days, NINO_CONVERSATION_RETENTION_DAYS);
  // O filtro vale mesmo que o expurgo atrase.
  const window = `day > ${TODAY_SQL} - $1::int`;
  const rows = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = [days]) =>
    (await queryable.query<T>(sql, params)).rows;

  const usage = await rows<{ day: string; requests: number; people: number; cost: string }>(`
    SELECT to_char(day, 'YYYY-MM-DD') AS day, SUM(requests)::int AS requests,
      COUNT(*) FILTER (WHERE requests > 0)::int AS people, SUM(cost_micros) AS cost
    FROM nino_usage_daily WHERE ${window} GROUP BY nino_usage_daily.day`);
  const [{ people }] = await rows<{ people: number }>(
    `SELECT COUNT(DISTINCT user_id)::int AS people FROM nino_usage_daily WHERE ${window} AND requests > 0`);
  const metrics = await rows<{ day: string | null; result: string | null; total: number; p95: number | null }>(`
    SELECT to_char(day, 'YYYY-MM-DD') AS day, result, COUNT(*)::int AS total,
      percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95
    FROM nino_turn_metrics WHERE ${window}
    GROUP BY GROUPING SETS ((day), (day, result), (result), ())`);
  const reasons = await rows<{ key: NinoBlockReason; count: number }>(`
    SELECT block_reason AS key, COUNT(*)::int AS count FROM nino_turn_metrics
    WHERE ${window} AND block_reason IS NOT NULL GROUP BY block_reason ORDER BY count DESC, block_reason`);
  const countBy = <T extends string>(column: 'topic' | 'request_kind') => rows<{ key: T; count: number }>(`
    SELECT COALESCE(${column}, 'nao_classificado') AS key, COUNT(*)::int AS count FROM nino_conversations
    WHERE ${window} GROUP BY 1 ORDER BY count DESC, 1`) as Promise<NinoAdminCount<T>[]>;
  const [ratings] = await rows<{ up: number; down: number }>(`
    SELECT COUNT(*) FILTER (WHERE rating = 1)::int AS up, COUNT(*) FILTER (WHERE rating = -1)::int AS down
    FROM nino_conversations WHERE ${window}`);

  const params: unknown[] = [days];
  const filters = [window];
  if (query.topic === 'nao_classificado') filters.push('topic IS NULL');
  else if (query.topic) filters.push(`topic = $${params.push(query.topic)}`);
  if (query.rating === 'none') filters.push('rating IS NULL');
  else if (query.rating) filters.push(`rating = ${query.rating === 'up' ? 1 : -1}`);
  // Sem filtro, só o que tem texto para ler.
  if (!query.topic && !query.rating) filters.push('(message_masked IS NOT NULL OR reply_masked IS NOT NULL)');
  const where = filters.join(' AND ');
  const [{ total }] = await rows<{ total: number }>(`SELECT COUNT(*)::int AS total FROM nino_conversations WHERE ${where}`, params);
  // O id é aleatório: dentro do dia, a ordem não revela o horário.
  const conversations = await rows<{
    id: string; day: string; mode: NinoAdminConversation['mode']; topic: NinoTopic | null; kind: NinoRequestKind | null;
    result: NinoResult; message: string | null; reply: string | null; rating: number | null;
  }>(`
    SELECT id, to_char(day, 'YYYY-MM-DD') AS day, mode, topic, request_kind AS kind, result,
      message_masked AS message, reply_masked AS reply, rating
    FROM nino_conversations WHERE ${where}
    ORDER BY nino_conversations.day DESC, id
    LIMIT ${NINO_ADMIN_PAGE_SIZE} OFFSET $${params.length + 1}`, [...params, query.offset]);

  const byDay = new Map<string, NinoAdminDay>();
  const dayOf = (day: string) => {
    let entry = byDay.get(day);
    if (!entry) {
      entry = { day, requests: 0, people: 0, costUsd: 0, p95Ms: null, failures: 0, results: emptyResults(), fewPeople: true };
      byDay.set(day, entry);
    }
    return entry;
  };
  for (const row of usage) {
    Object.assign(dayOf(row.day), { requests: row.requests, people: row.people, costUsd: usd(row.cost), fewPeople: row.people < FEW_PEOPLE });
  }
  const results = emptyResults();
  let p95Ms: number | null = null;
  for (const row of metrics) {
    const result = row.result as NinoResult | null;
    if (row.day === null) {
      if (result === null) p95Ms = millis(row.p95);
      else results[result] = row.total;
      continue;
    }
    const entry = dayOf(row.day);
    if (result === null) entry.p95Ms = millis(row.p95);
    else {
      entry.results[result] = row.total;
      if (result === 'erro') entry.failures = row.total;
    }
  }
  // Um dia que só tem conversa também precisa do aviso de poucas pessoas; sem uso registrado, fica marcado.
  const daily = [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day));

  return {
    days,
    totals: {
      requests: usage.reduce((sum, row) => sum + row.requests, 0),
      people,
      costUsd: usage.reduce((sum, row) => sum + usd(row.cost), 0),
      p95Ms,
      failures: results.erro,
      ratedUp: ratings.up,
      ratedDown: ratings.down
    },
    daily,
    topics: await countBy<NinoTopic>('topic'),
    kinds: await countBy<NinoRequestKind>('request_kind'),
    results: NINO_RESULTS.map(key => ({ key, count: results[key] })).filter(entry => entry.count > 0).sort((a, b) => b.count - a.count),
    blockReasons: reasons,
    conversations: conversations.map(row => ({ ...row, rating: toRating(row.rating) })),
    conversationsTotal: total,
    actionOutcomes: null
  };
}
