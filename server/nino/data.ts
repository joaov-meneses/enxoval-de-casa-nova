// Dados da casa que só algumas ferramentas do Nino usam: planejamento, itens para o plano de compras e medidas.
// Cada um é lido sob demanda e uma vez por pedido. O enxoval vem da sessão, nunca do modelo. A cópia dos itens é por
// lista branca: link, descrição, presente, responsável, loja, meio de pagamento e documentos nunca passam daqui.
import type { Queryable } from '../database.ts';
import { loadFitData } from '../fit/routes.ts';
import { DEFAULT_SPENDING_TIER, isSpendingTier, type SpendingTier } from '../../src/planning/spending.ts';
import type { PlannableItem } from '../../src/planning/purchasePlan.ts';
import type { EnxovalItem } from '../../src/types.ts';
import type { FitData } from '../../shared/fit.ts';
import type { JevProfile } from '../services/jev.ts';

export interface NinoPlanning {
  moveDate: string | null;
  spendingTier: SpendingTier;
  monthlyBudgetCents: number | null;
}

export interface NinoDataSource {
  /** AAAA-MM-DD de hoje no fuso da pessoa. */
  today: string;
  /** Meio-dia de hoje em São Paulo: o mesmo pedido calcula sempre o mesmo plano. */
  now: Date;
  profile: JevProfile | null;
  planning(): Promise<NinoPlanning>;
  plannable(): Promise<PlannableItem[]>;
  fit(): Promise<FitData>;
}

export function noonInSaoPaulo(today: string) {
  return new Date(`${today}T12:00:00-03:00`);
}

/** Só os campos que o cálculo do plano usa. */
export function toPlannable(item: EnxovalItem): PlannableItem {
  return {
    id: item.id,
    name: item.name,
    category: item.category,
    categoryId: item.categoryId,
    status: item.status,
    priceCents: item.priceCents,
    discountCents: item.discountCents,
    quantity: item.quantity,
    buyWeek: item.buyWeek,
    priceCategory: item.priceCategory,
    priority: item.priority,
    timing: item.timing,
    catalog: item.catalog,
    aiUrgency: item.aiUrgency,
    aiUrgencyConfidence: item.aiUrgencyConfidence,
    leadTimeWeeks: item.leadTimeWeeks,
    researchWeeks: item.researchWeeks,
    hasTemporarySolution: item.hasTemporarySolution,
    dependsOnItemId: item.dependsOnItemId,
    installments: item.installments,
    installmentCents: item.installmentCents,
    firstInstallmentOn: item.firstInstallmentOn,
    purchasedAt: item.purchasedAt,
    updatedAt: item.updatedAt
  } as PlannableItem;
}

function once<T>(load: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  return () => (pending ??= load());
}

export function createNinoDataSource(input: {
  queryable: Queryable;
  enxovalId: string;
  items: EnxovalItem[];
  profile: JevProfile | null;
  today: string;
}): NinoDataSource {
  const { queryable, enxovalId, items, profile, today } = input;
  return {
    today,
    now: noonInSaoPaulo(today),
    profile,
    planning: once(async () => {
      const result = await queryable.query<{ move_date: string | null; spending_tier: string | null; monthly_budget_cents: number | null }>(
        `SELECT to_char(move_date, 'YYYY-MM-DD') AS move_date, spending_tier, monthly_budget_cents FROM enxovais WHERE id = $1`,
        [enxovalId]
      );
      const row = result.rows[0];
      const tier = row?.spending_tier;
      return {
        moveDate: row?.move_date ?? null,
        spendingTier: isSpendingTier(tier) ? tier : DEFAULT_SPENDING_TIER,
        monthlyBudgetCents: row?.monthly_budget_cents == null ? null : Number(row.monthly_budget_cents)
      };
    }),
    plannable: once(async () => items.map(toPlannable)),
    fit: once(() => loadFitData(queryable, enxovalId))
  };
}
