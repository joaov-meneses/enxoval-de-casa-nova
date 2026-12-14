// Início do Planejamento: quanto falta, um próximo passo e três atalhos.
import { useId, useRef, useState } from "react";
import { CalendarDays, Check, KeyRound, Plus, Ruler, Truck, Wallet } from "@/src/components/icons";
import { Button } from "@/src/components/ui/button";
import { monthKeyOf } from "../../../shared/handover";
import { handoverHeadline, longMonth, nextOpenStep, shortMonth, type TimelineStep } from "../../planning/handover";
import { monthlyFlow } from "../../planning/installments";
import type { PurchasePlan } from "../../planning/purchasePlan";
import { SPENDING_TIER_INFO } from "../../planning/spending";
import { cityById } from "../../onboarding/regions";
import { stateInfo } from "../../onboarding/plan";
import type { EnxovalCategory, EnxovalItem, EnxovalSummary } from "../../types";
import { AddStepDialog } from "./HandoverDialogs";
import { PlanLink, PlanScreen, type PlanNavigate } from "./PlanScreen";
import type { Handover } from "./useHandover";

const wholeReais = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });

/** "Ainda não sei" só muda a aparência do lembrete, por isso fica no aparelho (sem campo novo na API). */
const postponedKey = (enxovalId: string) => `casamia:plano:chaves-adiadas:${enxovalId}`;
function readPostponed(enxovalId: string) {
  try {
    return localStorage.getItem(postponedKey(enxovalId)) === "1";
  } catch {
    return false;
  }
}

export function PlanHome({ enxoval, items, categories, plan, handover, focusTitle, error, onNavigate, onMeasure, showToast }: {
  enxoval: EnxovalSummary;
  items: EnxovalItem[];
  categories: EnxovalCategory[];
  plan: PurchasePlan<EnxovalItem>;
  handover: Handover;
  focusTitle: boolean;
  error: string;
  onNavigate: PlanNavigate;
  onMeasure: () => void;
  showToast: (text: string, undo?: () => Promise<void> | void) => void;
}) {
  const [postponed, setPostponed] = useState(() => readPostponed(enxoval.id));
  const [adding, setAdding] = useState(false);
  const nextHeading = useRef<HTMLHeadingElement>(null);
  const nextId = useId();
  const { state, timeline, loadError } = handover;

  const headline = timeline ? handoverHeadline(timeline, state?.offPlan ?? null) : null;
  const anchored = Boolean(timeline?.anchors.keysMonth);
  const next = timeline ? nextOpenStep(timeline) : null;
  const needsKeys = state !== null && state.keysExpectedOn === null;
  const title = !headline ? "Até a chave" : needsKeys && !anchored && !postponed ? "Vamos montar seu plano" : headline.title;

  function postpone() {
    try {
      localStorage.setItem(postponedKey(enxoval.id), "1");
    } catch {
      /* sem armazenamento, vale só nesta visita */
    }
    setPostponed(true);
  }

  async function markDone(step: TimelineStep) {
    if (!(await handover.changeStep(step.id, { done: true }))) return;
    showToast("Etapa feita. Mais um passo até a casa nova.", async () => {
      await handover.changeStep(step.id, { done: false });
    });
    nextHeading.current?.focus({ preventScroll: true });
  }

  const city = cityById(enxoval.city);
  const place = city?.name ?? (enxoval.state ? stateInfo(enxoval.state).name : null);
  const thisMonth = monthlyFlow(items, plan, enxoval.moveDate).months.find((month) => month.month === monthKeyOf(new Date()));
  const thisMonthCents = thisMonth ? thisMonth.committedCents + thisMonth.forecastCents : 0;
  const keysSummary = state?.keysExpectedOn ? `Chaves ${shortMonth(state.keysExpectedOn.slice(0, 7))}` : "Chaves sem previsão";
  const rooms = categories.length === 0
    ? "Nenhum ambiente ainda"
    : `${categories.slice(0, 3).map((category) => category.name).join(", ")}${categories.length > 3 ? ` e mais ${categories.length - 3}` : ""}`;

  return (
    <PlanScreen title={title} focusTitle={focusTitle} error={handover.error || error}>
      {headline?.forecast && <p className="plan-lead">{headline.forecast}</p>}
      {headline?.monthLine && <p className="plan-sub">{headline.monthLine}</p>}

      {needsKeys && (state.canEditDate ? (
        postponed ? (
          <section className="plan-card is-reminder">
            <h3>Falta a previsão das chaves</h3>
            <p>Informe para ver o que fazer em cada mês.</p>
            <Button variant="brand" size="brand" type="button" className="button button-outline" onClick={() => onNavigate({ name: "setup" })}>
              <CalendarDays size={16} aria-hidden="true" /> Informar a previsão
            </Button>
          </section>
        ) : (
          <section className="plan-card is-ask">
            <h3><KeyRound size={18} aria-hidden="true" /> Quando chegam as chaves?</h3>
            <p>Com o mês e o ano, montamos o passo a passo.</p>
            <div className="plan-actions">
              <Button variant="brand" size="brand" type="button" className="button button-dark" onClick={() => onNavigate({ name: "setup" })}>
                Informar a previsão
              </Button>
              <Button variant="brand" size="brand" type="button" className="plan-text-button" onClick={postpone}>
                Ainda não sei
              </Button>
            </div>
          </section>
        )
      ) : (
        <p className="plan-sub">Quem criou o enxoval informa a previsão.</p>
      ))}

      {loadError && !state ? (
        <section className="plan-card is-next">
          <p role="alert">{loadError}</p>
          <Button variant="brand" size="brand" type="button" className="button button-outline" onClick={() => void handover.reload()}>
            Tentar de novo
          </Button>
        </section>
      ) : !timeline ? (
        <section className="plan-card is-next is-loading" aria-busy="true">
          <p role="status">Abrindo o seu plano mês a mês…</p>
        </section>
      ) : anchored && (
        <section className="plan-card is-next" aria-labelledby={nextId}>
          <h3 id={nextId} ref={nextHeading} tabIndex={-1} className="plan-eyebrow">
            {next ? "Seu próximo passo" : "Tudo em dia por aqui"}
          </h3>
          {next ? (
            <>
              <p className="plan-step-title">{next.title}</p>
              <p className="plan-step-meta">
                {next.month! < timeline.currentMonth
                  ? `Ficou para trás, era para ${shortMonth(next.month!)}`
                  : next.month === timeline.currentMonth ? "Este mês" : longMonth(next.month!)}
              </p>
              <div className="plan-actions">
                {next.actionKey === "measure" && (
                  <Button variant="brand" size="brand" type="button" className="button button-dark" onClick={onMeasure}>
                    <Ruler size={16} aria-hidden="true" /> Anotar medidas
                  </Button>
                )}
                <Button
                  variant="brand"
                  size="brand"
                  type="button"
                  className={`button ${next.actionKey === "measure" ? "button-outline" : "button-dark"}`}
                  disabled={handover.busyStepId === next.id}
                  onClick={() => void markDone(next)}
                >
                  <Check size={16} aria-hidden="true" /> Marcar como feita
                </Button>
                <Button variant="brand" size="brand" type="button" className="plan-text-button" onClick={() => onNavigate({ name: "step", stepId: next.id })}>
                  Ver detalhes
                </Button>
              </div>
            </>
          ) : (
            <>
              <p>Nenhuma etapa aberta até a chave. Quando surgir algo, ela aparece aqui.</p>
              <div className="plan-actions">
                <Button variant="brand" size="brand" type="button" className="button button-outline" onClick={() => setAdding(true)}>
                  <Plus size={16} aria-hidden="true" /> Adicionar etapa
                </Button>
              </div>
            </>
          )}
        </section>
      )}

      <nav className="plan-list" aria-label="Atalhos do planejamento">
        <PlanLink
          icon={<Truck size={20} />}
          label="Minha mudança"
          detail={[keysSummary, place, SPENDING_TIER_INFO[enxoval.spendingTier].label].filter(Boolean).join(" · ")}
          onClick={() => onNavigate({ name: "move" })}
        />
        <PlanLink
          icon={<Wallet size={20} />}
          label="Dinheiro"
          detail={thisMonthCents > 0 ? `${wholeReais.format(thisMonthCents / 100)} este mês` : "Orçamento e compras por mês"}
          onClick={() => onNavigate({ name: "money" })}
        />
        <PlanLink icon={<Ruler size={20} />} label="Ambientes e medidas" detail={rooms} onClick={() => onNavigate({ name: "rooms" })} />
      </nav>
      <Button variant="brand" size="brand" type="button" className="plan-text-button plan-see-all" onClick={() => onNavigate({ name: "all" })}>
        Ver tudo até a chave
      </Button>

      {timeline && <AddStepDialog isOpen={adding} timeline={timeline} onClose={() => setAdding(false)} onSave={handover.addStep} />}
    </PlanScreen>
  );
}
