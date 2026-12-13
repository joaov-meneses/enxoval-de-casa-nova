// Uma etapa por vez: dica, o que conferir e as ações.
import { useMemo, useState } from "react";
import { Check, EyeOff, Pencil, Ruler, Undo2 } from "@/src/components/icons";
import { Button } from "@/src/components/ui/button";
import { handoverAnchors } from "../../../shared/handover";
import { longMonth, resolveSteps } from "../../planning/handover";
import { MoveStepDialog } from "./HandoverDialogs";
import { PlanScreen } from "./PlanScreen";
import type { Handover } from "./useHandover";

export function StepDetail({ stepId, moveDate, handover, focusTitle, onMeasure, onBack, showToast }: {
  stepId: string;
  moveDate: string | null;
  handover: Handover;
  focusTitle: boolean;
  onMeasure: () => void;
  onBack: () => void;
  showToast: (text: string, undo?: () => Promise<void> | void) => void;
}) {
  const [moving, setMoving] = useState(false);
  const { state, timeline } = handover;
  const step = useMemo(
    () => state
      ? resolveSteps(state.steps, handoverAnchors(state.keysExpectedOn, moveDate)).find((entry) => entry.id === stepId && !entry.hidden) ?? null
      : null,
    [state, moveDate, stepId],
  );
  const frame = { backLabel: "a tela anterior", onBack, focusTitle, error: handover.error };

  if (!step || !timeline) {
    return (
      <PlanScreen {...frame} title="Etapa">
        {!state
          ? <p role={handover.loadError ? "alert" : "status"}>{handover.loadError || "Abrindo a etapa…"}</p>
          : <p>Não encontramos essa etapa.</p>}
      </PlanScreen>
    );
  }

  const busy = handover.busyStepId === step.id;

  async function change(input: { done?: boolean; hidden?: boolean }, message: string, undo: { done?: boolean; hidden?: boolean }) {
    if (!(await handover.changeStep(step!.id, input))) return;
    showToast(message, async () => {
      await handover.changeStep(step!.id, undo);
    });
    onBack();
  }

  return (
    <PlanScreen {...frame} title={step.title}>
      <p className="plan-step-meta">
        {step.month ? longMonth(step.month) : "Sem mês"}
        {step.moved && !step.custom && " · Mês escolhido por você"}
        {step.done && " · Feita"}
      </p>
      {step.hint && !step.done && <p>{step.hint}</p>}
      {step.checklist.length > 0 && !step.done && (
        <section className="plan-card">
          <h3>O que conferir</h3>
          <ul className="plan-checklist">
            {step.checklist.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </section>
      )}
      <div className="plan-actions is-stacked">
        {step.done ? (
          <Button variant="brand" size="brand" type="button" className="button button-outline" disabled={busy}
            onClick={() => void handover.changeStep(step.id, { done: false })}>
            <Undo2 size={16} aria-hidden="true" /> Marcar como não feita
          </Button>
        ) : (
          <Button variant="brand" size="brand" type="button" className="button button-dark" disabled={busy}
            onClick={() => void change({ done: true }, "Etapa feita. Mais um passo até a casa nova.", { done: false })}>
            <Check size={16} aria-hidden="true" /> Marcar como feita
          </Button>
        )}
        {step.actionKey === "measure" && !step.done && (
          <Button variant="brand" size="brand" type="button" className="button button-outline" onClick={onMeasure}>
            <Ruler size={16} aria-hidden="true" /> Anotar medidas
          </Button>
        )}
        <Button variant="brand" size="brand" type="button" className="plan-text-button" disabled={busy} onClick={() => setMoving(true)}>
          <Pencil size={16} aria-hidden="true" /> Mudar o mês
        </Button>
        <Button variant="brand" size="brand" type="button" className="plan-text-button" disabled={busy}
          onClick={() => void change({ hidden: true }, "Etapa escondida.", { hidden: false })}>
          <EyeOff size={16} aria-hidden="true" /> Esconder esta etapa
        </Button>
      </div>
      <MoveStepDialog step={moving ? step : null} timeline={timeline} onClose={() => setMoving(false)} onSave={handover.moveStep} />
    </PlanScreen>
  );
}
