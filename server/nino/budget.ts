// Teto diário global de gasto com a Anthropic (Nino e leitura de medidas usam a mesma chave). A soma vem do banco,
// que já é comum a todas as instâncias e é onde o custo de cada pedido fica gravado.
import type { Queryable } from '../database.ts';
import { getLogger } from '../logger.ts';

const DAY_SQL = `(now() AT TIME ZONE 'America/Sao_Paulo')::date`;
const DEFAULT_BUDGET_USD = 2;

/** `NINO_DAILY_BUDGET_USD` em milionésimos de dólar. Vazio ou inválido vale o padrão; 0 bloqueia tudo. */
export function ninoDailyBudgetMicros() {
  const raw = process.env.NINO_DAILY_BUDGET_USD?.trim();
  const value = raw ? Number(raw) : Number.NaN;
  return Math.round((Number.isFinite(value) && value >= 0 ? value : DEFAULT_BUDGET_USD) * 1_000_000);
}

export async function ninoSpentTodayMicros(queryable: Queryable) {
  const result = await queryable.query<{ spent: string }>(`
    SELECT COALESCE((SELECT SUM(cost_micros) FROM nino_usage_daily WHERE day = ${DAY_SQL}), 0)
         + COALESCE((SELECT SUM(cost_micros) FROM measure_reads_daily WHERE day = ${DAY_SQL}), 0) AS spent
  `);
  return Number(result.rows[0]?.spent ?? 0);
}

export async function isNinoBudgetExhausted(queryable: Queryable) {
  const budgetMicros = ninoDailyBudgetMicros();
  const spentMicros = await ninoSpentTodayMicros(queryable);
  if (spentMicros < budgetMicros) return false;
  getLogger().warn({ event: 'nino.budget.exhausted', spentMicros, budgetMicros }, 'Nino daily budget exhausted.');
  return true;
}
