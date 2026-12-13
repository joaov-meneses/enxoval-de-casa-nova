// Compras de um mês: parcelas assumidas e a previsão dos itens que faltam.
import { Button } from "@/src/components/ui/button";
import { longMonth } from "../../planning/handover";
import { monthlyFlow } from "../../planning/installments";
import type { PurchasePlan } from "../../planning/purchasePlan";
import type { EnxovalItem } from "../../types";
import { PlanScreen, type PlanNavigate } from "./PlanScreen";

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

/** "dezembro", com o ano só quando não é o atual. */
export function monthName(month: string) {
  const full = longMonth(month).toLowerCase();
  return month.startsWith(`${new Date().getFullYear()}-`) ? full.split(" de ")[0] : full;
}

export function MonthPurchases({ month, items, plan, moveDate, focusTitle, onNavigate, onBack }: {
  month: string;
  items: EnxovalItem[];
  plan: PurchasePlan<EnxovalItem>;
  moveDate: string | null;
  focusTitle: boolean;
  onNavigate: PlanNavigate;
  onBack: () => void;
}) {
  const bucket = monthlyFlow(items, plan, moveDate).months.find((entry) => entry.month === month);
  const entries = [...(bucket?.entries ?? [])].sort((a, b) => b.cents - a.cents);
  return (
    <PlanScreen title={`Compras de ${monthName(month)}`} backLabel="Dinheiro" onBack={onBack} focusTitle={focusTitle}>
      {entries.length === 0 ? (
        <p>Nenhuma compra neste mês.</p>
      ) : (
        <>
          <p className="plan-total">{money.format((bucket!.committedCents + bucket!.forecastCents) / 100)}</p>
          <ul className="plan-list plan-entries">
            {entries.map((entry) => (
              <li key={`${entry.id}-${entry.installment}`}>
                <span className="plan-link-text">
                  <strong>{entry.name}</strong>
                  <span>
                    {entry.kind === "forecast" ? "Previsto" : entry.of > 1 ? "Comprado" : "Comprado à vista"}
                    {entry.of > 1 && `, parcela ${entry.installment} de ${entry.of}`}
                  </span>
                </span>
                <span className="plan-value">{money.format(entry.cents / 100)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="plan-sub">Para mudar a semana de uma compra, use as etapas de compra.</p>
      <Button variant="brand" size="brand" type="button" className="plan-text-button" onClick={() => onNavigate({ name: "stages" })}>
        Ver etapas de compra
      </Button>
    </PlanScreen>
  );
}
