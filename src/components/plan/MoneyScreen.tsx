// Dinheiro: o resumo, o orçamento por mês e o caminho para as compras e as etapas.
import { AlertCircle, ListOrdered, ShoppingBag, Wallet } from "@/src/components/icons";
import { Button } from "@/src/components/ui/button";
import { monthKeyOf } from "../../../shared/handover";
import type { PurchasePlan } from "../../planning/purchasePlan";
import { SPENDING_TIER_INFO, type Band } from "../../planning/spending";
import type { EnxovalItem, EnxovalSummary } from "../../types";
import { InstallmentsPlan } from "../InstallmentsPlan";
import { monthName } from "./MonthPurchases";
import { PlanLink, PlanScreen, type PlanNavigate } from "./PlanScreen";

const wholeReais = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const exactMoney = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const money = (cents: number) => wholeReais.format(cents / 100);
const range = (band: Band) => (band.maxCents === 0 ? "—" : `${money(band.minCents)} a ${money(band.maxCents)}`);

export function MoneyScreen({ enxoval, items, plan, canEdit, bandOpen, focusTitle, error, onRevealBand, onSaveBudget, onNavigate, onBack }: {
  enxoval: EnxovalSummary;
  items: EnxovalItem[];
  plan: PurchasePlan<EnxovalItem>;
  canEdit: boolean;
  bandOpen: boolean;
  focusTitle: boolean;
  error: string;
  onRevealBand: () => void;
  onSaveBudget: (cents: number | null) => Promise<void>;
  onNavigate: PlanNavigate;
  onBack: () => void;
}) {
  const current = monthKeyOf(new Date());
  const conflicts = plan.budgetConflicts.length;
  return (
    <PlanScreen title="Dinheiro" backLabel="Planejamento" onBack={onBack} focusTitle={focusTitle} error={error}>
      <section className="pp-summary" aria-label="Resumo do planejamento">
        {/* A faixa é referência, não meta: fica a um toque, para não ancorar o orçamento de quem quer gastar pouco. */}
        <div className="is-band">
          <span><Wallet size={14} aria-hidden="true" /> Faixa de referência</span>
          {bandOpen ? (
            <strong>{range(plan.totals.band)}</strong>
          ) : (
            <Button variant="brand" size="brand" type="button" className="pp-band-reveal" onClick={onRevealBand}>Ver referência</Button>
          )}
          <small>Média do perfil {SPENDING_TIER_INFO[enxoval.spendingTier].label} para o enxoval todo. Serve para orientar; quem decide o valor é você.</small>
        </div>
        <div className="is-planned">
          <span>Você planejou</span>
          <strong>{plan.totals.plannedCents > 0 ? money(plan.totals.plannedCents) : "—"}</strong>
          <small>
            {plan.totals.unpricedCount > 0
              ? `${plan.totals.unpricedCount} ${plan.totals.unpricedCount === 1 ? "item ainda sem preço" : "itens ainda sem preço"}`
              : "Todos os itens têm preço"}
          </small>
        </div>
        <div className="is-spent">
          <span>Já investimos</span>
          {/* Centavos como em Meu Lar, para o mesmo número não aparecer arredondado em uma tela e exato na outra. */}
          <strong>{exactMoney.format(plan.totals.spentCents / 100)}</strong>
          <small>
            {plan.totals.overdueCount > 0
              ? `${plan.totals.overdueCount} ${plan.totals.overdueCount === 1 ? "item passou da semana sugerida" : "itens passaram da semana sugerida"}`
              : enxoval.moveDate
                ? "Tudo dentro das semanas sugeridas"
                : "Informe a data para organizar as semanas"}
          </small>
        </div>
      </section>

      {conflicts > 0 && (
        <section className="plan-card is-warning">
          <p><AlertCircle size={16} aria-hidden="true" /> {conflicts === 1 ? "1 mês passa do orçamento." : `${conflicts} meses passam do orçamento.`}</p>
          <Button variant="brand" size="brand" type="button" className="plan-text-button" onClick={() => onNavigate({ name: "stages" })}>
            Ver nas etapas de compra
          </Button>
        </section>
      )}

      <InstallmentsPlan
        enxoval={enxoval}
        items={items}
        plan={plan}
        canEdit={canEdit}
        onSaveBudget={onSaveBudget}
        onOpenMonth={(month) => onNavigate({ name: "month", month })}
      />

      <div className="plan-list">
        <PlanLink icon={<ShoppingBag size={20} />} label={`Compras de ${monthName(current)}`} onClick={() => onNavigate({ name: "month", month: current })} />
        <PlanLink icon={<ListOrdered size={20} />} label="Etapas até a casa pronta" detail="Semana de compra de cada item" onClick={() => onNavigate({ name: "stages" })} />
      </div>
    </PlanScreen>
  );
}
