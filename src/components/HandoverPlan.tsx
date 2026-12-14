// "Tudo até a chave": o plano mês a mês até a mudança, juntando as etapas da entrega (vistoria, ligações,
// instaladores) com as compras sugeridas e o orçamento de cada mês. Cada etapa é uma linha que abre o detalhe.
import { useId, useState } from "react";
import {
  CalendarDays,
  Check,
  ChevronRight,
  EyeOff,
  KeyRound,
  Plus,
  ShoppingBag,
  Truck,
  Wallet,
} from "@/src/components/icons";
import { Button } from "@/src/components/ui/button";
import { longMonth, shortMonth, type TimelineMonth, type TimelineStep } from "../planning/handover";
import { AddStepDialog, KeysDateDialog } from "./plan/HandoverDialogs";
import { PlanScreen, PlanSheet, type PlanNavigate } from "./plan/PlanScreen";
import type { Handover } from "./plan/useHandover";
import "../handover.css";

const wholeReais = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const money = (cents: number) => wholeReais.format(cents / 100);

function quietRange(from: string, to: string) {
  if (from === to) return longMonth(from);
  const toLabel = longMonth(to).toLowerCase();
  return from.slice(0, 4) === to.slice(0, 4) ? `${longMonth(from).split(" de ")[0]} a ${toLabel}` : `${longMonth(from)} a ${toLabel}`;
}
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
function listNames(names: string[], max = 3) {
  if (names.length <= max) return names.length > 1 ? `${names.slice(0, -1).join(", ")} e ${names.at(-1)}` : names[0] ?? "";
  return `${names.slice(0, max).join(", ")} e mais ${names.length - max}`;
}

interface StepActions {
  busyStepId: string | null;
  onToggle: (step: TimelineStep) => void;
  onOpen: (step: TimelineStep) => void;
}

export function HandoverAll({ handover, moveDate, focusTitle, onNavigate, onBack, showToast }: {
  handover: Handover;
  moveDate: string | null;
  focusTitle: boolean;
  onNavigate: PlanNavigate;
  onBack: () => void;
  showToast: (text: string, undo?: () => Promise<void> | void) => void;
}) {
  const [dialog, setDialog] = useState<"date" | "add" | "hidden" | null>(null);
  const { state, timeline, loadError } = handover;
  const frame = { title: "Tudo até a chave", backLabel: "Planejamento", onBack, focusTitle, error: handover.error };

  if (!state || !timeline) {
    return (
      <PlanScreen {...frame}>
        {loadError ? (
          <>
            <p role="alert">{loadError}</p>
            <Button variant="brand" size="brand" type="button" className="button button-outline" onClick={() => void handover.reload()}>
              Tentar de novo
            </Button>
          </>
        ) : (
          <p role="status">Abrindo o seu plano mês a mês…</p>
        )}
      </PlanScreen>
    );
  }

  const actions: StepActions = {
    busyStepId: handover.busyStepId,
    onOpen: (step) => onNavigate({ name: "step", stepId: step.id }),
    onToggle: (step) =>
      void handover.changeStep(step.id, { done: !step.done }).then((saved) => {
        if (saved && !step.done) {
          showToast("Etapa feita. Mais um passo até a casa nova.", async () => {
            await handover.changeStep(step.id, { done: false });
          });
        }
      }),
  };
  const anchored = Boolean(timeline.anchors.keysMonth);

  return (
    <PlanScreen {...frame}>
      {!anchored && (
        <p>
          Conte quando as chaves devem chegar e a gente monta um plano mês a mês: as etapas da entrega e o que comprar em
          cada mês.{!state.canEditDate && " Quem criou o enxoval informa a previsão."}
        </p>
      )}

      {anchored && (
        <div className="hv">
          <ol className="hv-timeline" aria-label="Plano mês a mês até a mudança">
            {timeline.segments.map((segment) =>
              segment.kind === "behind" ? (
                <BehindEntry key="behind" steps={segment.steps} {...actions} />
              ) : segment.kind === "quiet" ? (
                <li key={`quiet-${segment.from}`} className="hv-quiet">
                  <span className="hv-dot" aria-hidden="true" />
                  <p>
                    <strong>{quietRange(segment.from, segment.to)}</strong>
                    <span>{segment.count === 1 ? "Mês tranquilo, sem etapas nem compras." : "Meses tranquilos, sem etapas nem compras."}</span>
                  </p>
                </li>
              ) : (
                <MonthEntry key={segment.month.month} month={segment.month} {...actions} />
              ),
            )}
          </ol>
          {(timeline.after.count > 0 || timeline.pastDoneCount > 0) && (
            <p className="hv-note">
              {timeline.after.count > 0 && (
                <>
                  Depois da mudança: {plural(timeline.after.count, "compra sugerida", "compras sugeridas")}, cerca de{" "}
                  {money(timeline.after.cents)}. Elas aparecem em Dinheiro &gt; Etapas até a casa pronta.{" "}
                </>
              )}
              {timeline.pastDoneCount > 0 && <>{plural(timeline.pastDoneCount, "etapa feita", "etapas feitas")} em meses anteriores.</>}
            </p>
          )}
        </div>
      )}

      {(anchored || state.canEditDate || timeline.hidden.length > 0) && (
        <div className="plan-actions is-stacked">
          {anchored && (
            <Button variant="brand" size="brand" type="button" className="button button-outline" onClick={() => setDialog("add")}>
              <Plus size={16} aria-hidden="true" /> Adicionar etapa
            </Button>
          )}
          {state.canEditDate && (
            <Button variant="brand" size="brand" type="button" className="plan-text-button" onClick={() => setDialog("date")}>
              <CalendarDays size={16} aria-hidden="true" />
              {state.keysExpectedOn ? "Mudar a previsão das chaves" : "Informar a previsão das chaves"}
            </Button>
          )}
          {timeline.hidden.length > 0 && (
            <Button variant="brand" size="brand" type="button" className="plan-text-button" onClick={() => setDialog("hidden")}>
              <EyeOff size={16} aria-hidden="true" /> Ver etapas escondidas ({timeline.hidden.length})
            </Button>
          )}
        </div>
      )}

      <KeysDateDialog isOpen={dialog === "date"} state={state} moveDate={moveDate} onClose={() => setDialog(null)} onSave={handover.saveKeys} />
      {anchored && <AddStepDialog isOpen={dialog === "add"} timeline={timeline} onClose={() => setDialog(null)} onSave={handover.addStep} />}
      <PlanSheet title="Etapas escondidas" open={dialog === "hidden"} onClose={() => setDialog(null)}>
        {timeline.hidden.length === 0 ? (
          <p>Nenhuma etapa escondida.</p>
        ) : (
          <ul className="plan-list plan-entries">
            {timeline.hidden.map((step) => (
              <li key={step.id}>
                <span className="plan-link-text"><strong>{step.title}</strong></span>
                <Button variant="brand" size="brand" type="button" className="plan-text-button" disabled={handover.busyStepId === step.id}
                  onClick={() => void handover.changeStep(step.id, { hidden: false })}>
                  Mostrar de novo
                </Button>
              </li>
            ))}
          </ul>
        )}
        {handover.error && <p className="pp-error" role="alert">{handover.error}</p>}
      </PlanSheet>
    </PlanScreen>
  );
}

/* ------------------------------------------------------------------ mês */

function MonthEntry({ month, ...actions }: { month: TimelineMonth } & StepActions) {
  const headingId = useId();
  const classes = ["hv-month", month.isCurrent && "is-current"].filter(Boolean).join(" ");
  const carried = month.items.some((item) => item.carried);
  return (
    <li className={classes} aria-labelledby={headingId} aria-current={month.isCurrent ? "date" : undefined}>
      <span className="hv-dot" aria-hidden="true" />
      <div className="hv-month-head">
        <h3 id={headingId}>{longMonth(month.month)}</h3>
        <span className="hv-tags">
          {month.isCurrent && <span className="hv-tag is-current">Este mês</span>}
          {month.isKeys && (
            <span className="hv-tag is-keys">
              <KeyRound size={14} aria-hidden="true" /> Chaves
            </span>
          )}
          {month.isMove && (
            <span className="hv-tag is-move">
              <Truck size={14} aria-hidden="true" /> Mudança
            </span>
          )}
        </span>
      </div>

      {month.steps.length > 0 && (
        <ul className="hv-steps">
          {month.steps.map((step) => <StepRow key={step.id} step={step} {...actions} />)}
        </ul>
      )}

      {month.items.length > 0 && (
        <div className="hv-buy">
          <p className="hv-buy-line">
            <ShoppingBag size={16} aria-hidden="true" />
            <span>
              <strong>
                {plural(month.items.length, "compra", "compras")}, cerca de {money(month.itemsCents)}
              </strong>
              <span className="hv-buy-names">{listNames(month.items.map((item) => item.name))}</span>
              {(month.estimatedCount > 0 || carried) && (
                <small>
                  {month.estimatedCount > 0 && `${plural(month.estimatedCount, "valor estimado", "valores estimados")} pelo seu perfil de gasto. `}
                  {carried && "Inclui itens cuja semana sugerida já passou."}
                </small>
              )}
            </span>
          </p>
        </div>
      )}

      {month.budget && (month.budget.committedCents > 0 || month.budget.plannedCents > 0) && (
        <p className={`hv-budget${month.budget.over ? " is-over" : ""}`}>
          <Wallet size={16} aria-hidden="true" />
          <span>
            {money(month.budget.committedCents + month.budget.plannedCents)} de {money(month.budget.budgetCents)} do orçamento do mês
            {month.budget.committedCents > 0 && <> ({money(month.budget.committedCents)} em parcelas)</>}
            {month.budget.over && (
              <small>
                Passou do limite previsto em {money(month.budget.committedCents + month.budget.plannedCents - month.budget.budgetCents)}.
                Dá para ajustar parcelas ou mover compras em Dinheiro &gt; Etapas até a casa pronta.
              </small>
            )}
          </span>
        </p>
      )}

      {month.steps.length === 0 && month.items.length === 0 && <p className="hv-empty">Nada marcado para este mês.</p>}
    </li>
  );
}

/** O que ficou por fazer em meses que já passaram: um grupo só, sem alarme. */
function BehindEntry({ steps, ...actions }: { steps: TimelineStep[] } & StepActions) {
  const headingId = useId();
  return (
    <li className="hv-month is-behind" aria-labelledby={headingId}>
      <span className="hv-dot" aria-hidden="true" />
      <div className="hv-month-head">
        <h3 id={headingId}>De meses anteriores</h3>
        <span className="hv-tags">
          <span className="hv-tag is-behind">Ficou para trás</span>
        </span>
      </div>
      <p className="hv-behind-note">
        Tudo bem, ainda dá tempo. Marque o que já foi feito, ou toque em uma etapa para escolher um novo mês ou escondê-la.
      </p>
      <ul className="hv-steps">
        {steps.map((step) => <StepRow key={step.id} step={step} behind {...actions} />)}
      </ul>
    </li>
  );
}

function StepRow({ step, behind = false, busyStepId, onToggle, onOpen }: { step: TimelineStep; behind?: boolean } & StepActions) {
  const titleId = useId();
  const meta = behind && step.month
    ? `Era para ${shortMonth(step.month)}`
    : step.moved && !step.custom ? "Mês escolhido por você" : step.month ? shortMonth(step.month) : "";
  return (
    <li className={`hv-step${step.done ? " is-done" : ""}`}>
      <Button
        variant="brand"
        size="brand"
        type="button"
        className="hv-check"
        aria-pressed={step.done}
        aria-describedby={titleId}
        aria-label={step.done ? "Marcar como não feita" : "Marcar como feita"}
        disabled={busyStepId === step.id}
        onClick={() => onToggle(step)}
      >
        <span className="hv-check-circle" aria-hidden="true">{step.done && <Check size={14} />}</span>
      </Button>
      <Button variant="brand" size="brand" type="button" className="hv-step-open" onClick={() => onOpen(step)}>
        <span className="hv-step-body">
          <span className="hv-step-title" id={titleId}>
            {step.title}
            {step.done && <span className="hv-step-state"> · Feita</span>}
          </span>
          {meta && <span className="hv-step-meta">{meta}</span>}
        </span>
        <ChevronRight size={18} aria-hidden="true" />
      </Button>
    </li>
  );
}
