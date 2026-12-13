// "Parcelas por mês" no Planejamento (Fase 11.1): quanto da renda de cada mês já está comprometido com parcelas,
// mais a previsão dos itens pendentes pela semana de compra, contra o teto mensal que o casal escolher.
import type React from "react";
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight, CreditCard, TriangleAlert } from "@/src/components/icons";
import { Button } from "@/src/components/ui/button";
import { Input } from "@/src/components/ui/input";
import { Label } from "@/src/components/ui/label";
import { formatMonth, monthlyFlow, type FlowMonth } from "../planning/installments";
import type { PurchasePlan } from "../planning/purchasePlan";
import type { EnxovalItem, EnxovalSummary } from "../types";
import { PlanSheet } from "./plan/PlanScreen";
import "./installmentsPlan.css";

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const wholeMoney = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });

/**
 * Escala das colunas: raiz do valor (potência 0,6) com piso. Em escala linear, um mês de R$ 240 ao lado de um de R$ 5,8 mil
 * vira um risco e o outro uma torre; assim a diferença continua visível sem ficar discrepante. Os valores seguem escritos.
 */
export function barRatio(cents: number, max: number) {
  if (cents <= 0 || max <= 0) return 0;
  return Math.min(1, Math.max(0.14, Math.pow(cents / max, 0.6)));
}

/** No celular cabem quatro meses com texto legível; em telas largas, seis. */
const NARROW = "(max-width: 719px)";
function useMonthsPerPage() {
  const narrow = useSyncExternalStore(
    (notify) => {
      const media = window.matchMedia(NARROW);
      media.addEventListener("change", notify);
      return () => media.removeEventListener("change", notify);
    },
    () => window.matchMedia(NARROW).matches,
    () => true,
  );
  return narrow ? 4 : 6;
}

function MonthBar({ month, max, budget, onOpen }: { month: FlowMonth; max: number; budget: number | null; onOpen: (month: string) => void }) {
  const total = month.committedCents + month.forecastCents;
  const over = budget !== null && total > budget;
  // A coluna inteira usa a escala; o trecho assumido ocupa a parte proporcional dela.
  const column = barRatio(total, max);
  const height = (cents: number) => `calc(var(--flow-plot) * ${total > 0 ? (column * cents) / total : 0})`;
  const label = `${formatMonth(month.month)}: ${money.format(month.committedCents / 100)} em parcelas assumidas${
    month.forecastCents ? ` e ${money.format(month.forecastCents / 100)} previstos` : ""
  }${over ? ", acima do teto" : ""}`;
  return (
    <li className={`flow-month${over ? " is-over" : ""}`}>
      <button type="button" className="flow-bar-hit" aria-label={label} onClick={() => onOpen(month.month)}>
        <span className="flow-bar" aria-hidden="true">
          <span className="flow-bar-value">{total > 0 ? compact.format(total / 100) : ""}</span>
          {month.forecastCents > 0 && <span className="flow-seg is-forecast" style={{ height: height(month.forecastCents) }} />}
          {month.committedCents > 0 && <span className="flow-seg is-committed" style={{ height: height(month.committedCents) }} />}
        </span>
        <span className="flow-tooltip" role="tooltip">
          <strong>{formatMonth(month.month)}</strong>
          <span>Parcelas assumidas: {money.format(month.committedCents / 100)}</span>
          {month.forecastCents > 0 && <span>Previsão: {money.format(month.forecastCents / 100)}</span>}
          {over && budget !== null && <span className="flow-tooltip-over">{money.format((total - budget) / 100)} acima do teto</span>}
        </span>
      </button>
      <span className="flow-month-label" aria-hidden="true">
        {over && <TriangleAlert size={14} aria-hidden="true" />}
        {formatMonth(month.month).replace("/20", "/")}
      </span>
    </li>
  );
}

export function InstallmentsPlan({
  enxoval,
  items,
  plan,
  canEdit,
  onSaveBudget,
  onOpenMonth,
}: {
  enxoval: EnxovalSummary;
  items: EnxovalItem[];
  plan: PurchasePlan<EnxovalItem>;
  canEdit: boolean;
  onSaveBudget: (cents: number | null) => Promise<void>;
  /** Abre as compras de um mês. */
  onOpenMonth: (month: string) => void;
}) {
  const perPage = useMonthsPerPage();
  const [start, setStart] = useState(0);
  const [tableOpen, setTableOpen] = useState(false);
  const flow = useMemo(() => monthlyFlow(items, plan, enxoval.moveDate), [items, plan, enxoval.moveDate]);
  const budget = enxoval.monthlyBudgetCents ?? null;
  const [budgetText, setBudgetText] = useState(budget ? money.format(budget / 100) : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setBudgetText(budget ? money.format(budget / 100) : ""), [budget]);
  const id = useId();
  const max = Math.max(1, budget ?? 0, ...flow.months.map((month) => month.committedCents + month.forecastCents));
  const overCount = budget === null ? 0 : flow.months.filter((month) => month.committedCents + month.forecastCents > budget).length;
  const hasInstallments = items.some((item) => (item.installments ?? 1) > 1);
  const from = Math.min(start, Math.max(0, flow.months.length - 1));
  const shown = flow.months.slice(from, from + perPage);

  async function saveBudget() {
    const cents = Number(budgetText.replace(/\D/g, "")) || null;
    if (cents === budget) return;
    setSaving(true);
    setError("");
    try {
      await onSaveBudget(cents);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível salvar o teto mensal.");
    } finally {
      setSaving(false);
    }
  }

  async function clearBudget() {
    setSaving(true); setError("");
    try { await onSaveBudget(null); setBudgetText(""); }
    catch (err) { setError(err instanceof Error ? err.message : "Não foi possível remover o orçamento."); }
    finally { setSaving(false); }
  }

  return (
    <section className="pp-card flow-card" aria-labelledby={`${id}-title`}>
      <div className="flow-head">
        <h3 id={`${id}-title`}>
          <CreditCard size={16} aria-hidden="true" /> Orçamento e compras por mês
        </h3>
        <p className="pp-hint">
          Compras à vista e parcelas já assumidas, mais a previsão dos itens que faltam. O orçamento ajuda a distribuir as compras opcionais.
        </p>
      </div>

      <dl className="flow-stats">
        <div>
          <dt>Comprometido nos próximos 3 meses</dt>
          <dd>{money.format(flow.committedNext3Cents / 100)}</dd>
        </div>
        <div>
          <dt>Última parcela</dt>
          <dd>{flow.lastInstallmentMonth ? formatMonth(flow.lastInstallmentMonth) : "—"}</dd>
        </div>
        {flow.interestCents > 0 && (
          <div>
            <dt>Juros informados</dt>
            <dd>{money.format(flow.interestCents / 100)}</dd>
          </div>
        )}
      </dl>

      <div className="flow-budget">
        <Label htmlFor={`${id}-budget`}>Quanto você pode destinar à casa por mês?</Label>
        <div className="flow-budget-row">
          <Input
            id={`${id}-budget`}
            inputMode="numeric"
            placeholder="Sem teto mensal"
            value={budgetText}
            disabled={!canEdit || saving}
            onChange={(event) => {
              const digits = event.target.value.replace(/\D/g, "").slice(0, 10);
              setBudgetText(digits ? money.format(Number(digits) / 100) : "");
            }}
            onBlur={() => void saveBudget()}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void saveBudget();
              }
            }}
          />
          {canEdit && budget !== null && (
            <Button variant="brand" size="brand" type="button" className="pp-link" disabled={saving} onClick={() => void clearBudget()}>
              Tirar teto
            </Button>
          )}
        </div>
        <small>
          {!canEdit
            ? "Só quem criou o enxoval define o teto."
            : overCount > 0
              ? `${overCount} ${overCount === 1 ? "mês passa" : "meses passam"} do teto.`
              : enxoval.moveDate ? "O planejamento respeita este valor ao distribuir os opcionais. Itens sem preço usam estimativas." : "Informe a data da mudança para distribuir as compras pelo orçamento mensal."}
        </small>
        {error && <p className="pp-error" role="alert">{error}</p>}
      </div>

      {flow.months.length === 0 ? (
        <p className="pp-empty">
          {hasInstallments || items.some((item) => item.status === "bought")
            ? "Nenhuma parcela a partir deste mês."
            : "Ao marcar um item como comprado, informe as parcelas: elas aparecem aqui mês a mês."}
        </p>
      ) : (
        <>
          <ul className="flow-legend" aria-label="Legenda">
            <li><i className="flow-key is-committed" aria-hidden="true" /> Parcelas assumidas</li>
            <li><i className="flow-key is-forecast" aria-hidden="true" /> Previsão dos itens pendentes</li>
            {budget !== null && <li><i className="flow-key is-budget" aria-hidden="true" /> Teto de {wholeMoney.format(budget / 100)}</li>}
          </ul>
          <p className="pp-hint">Valores em reais. Toque em um mês para ver as compras.</p>
          <div className="flow-chart" role="group" aria-label="Parcelas por mês">
            {budget !== null && budget <= max && (
              <span className="flow-budget-line" style={{ "--ratio": barRatio(budget, max) } as React.CSSProperties} aria-hidden="true" />
            )}
            <ol className="flow-months">
              {shown.map((month) => (
                <MonthBar key={month.month} month={month} max={max} budget={budget} onOpen={onOpenMonth} />
              ))}
            </ol>
          </div>
          {flow.months.length > perPage && (
            <div className="flow-pager">
              <Button variant="brand" size="brand" type="button" className="flow-page" aria-label="Meses anteriores"
                disabled={from === 0} onClick={() => setStart(Math.max(0, from - perPage))}>
                <ChevronLeft size={18} aria-hidden="true" />
              </Button>
              <span aria-live="polite">{formatMonth(shown[0].month)} a {formatMonth(shown.at(-1)!.month)}</span>
              <Button variant="brand" size="brand" type="button" className="flow-page" aria-label="Próximos meses"
                disabled={from + perPage >= flow.months.length} onClick={() => setStart(from + perPage)}>
                <ChevronRight size={18} aria-hidden="true" />
              </Button>
            </div>
          )}
          {flow.unscheduledCount > 0 && (
            <p className="pp-hint">
              {flow.unscheduledCount} {flow.unscheduledCount === 1 ? "item pendente ficou" : "itens pendentes ficaram"} fora da previsão: informe a data da mudança para encaixá-los nos meses.
            </p>
          )}
          <Button variant="brand" size="brand" type="button" className="plan-text-button" onClick={() => setTableOpen(true)}>
            Ver em tabela
          </Button>
          <PlanSheet title="Parcelas e previsão por mês" open={tableOpen} onClose={() => setTableOpen(false)}>
            <table className="flow-table">
              <thead>
                <tr><th scope="col">Mês</th><th scope="col">Parcelas assumidas</th><th scope="col">Previsão</th><th scope="col">Total</th></tr>
              </thead>
              <tbody>
                {flow.months.map((month) => (
                  <tr key={month.month}>
                    <th scope="row">{formatMonth(month.month)}</th>
                    <td data-label="Parcelas assumidas">{money.format(month.committedCents / 100)}</td>
                    <td data-label="Previsão">{money.format(month.forecastCents / 100)}</td>
                    <td data-label="Total">{money.format((month.committedCents + month.forecastCents) / 100)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </PlanSheet>
        </>
      )}
    </section>
  );
}
