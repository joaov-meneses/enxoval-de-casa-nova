// Estado do "Até a chave", buscado uma vez só e dividido entre as subtelas do Planejamento.
import { useCallback, useEffect, useMemo, useState } from "react";
import { addHandoverStep, fetchHandover, saveHandover, updateHandoverStep } from "../../api";
import type { HandoverState, HandoverStepRecord } from "../../../shared/handover";
import { buildHandoverTimeline, type HandoverTimeline, type TimelineStep } from "../../planning/handover";
import type { EnxovalItem, EnxovalSummary } from "../../types";

export function useHandover(enxoval: EnxovalSummary, items: EnxovalItem[]) {
  const [state, setState] = useState<HandoverState | null>(null);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [busyStepId, setBusyStepId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const data = await fetchHandover(enxoval.id);
      // Resposta sem a lista de etapas não derruba a tela: vira o aviso de erro, com "Tentar de novo".
      if (!Array.isArray(data?.steps)) throw new Error("Ops, tropeçamos aqui e não deu para abrir o plano até a chave.");
      setState(data);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Ops, tropeçamos aqui e não deu para abrir o plano até a chave.");
    }
  }, [enxoval.id]);

  // A data da mudança ancora as etapas quando não há previsão: ao mudar, o servidor cria o que faltar.
  useEffect(() => {
    void load();
  }, [load, enxoval.moveDate]);

  const timeline = useMemo<HandoverTimeline | null>(
    () =>
      state
        ? buildHandoverTimeline(
            { keysExpectedOn: state.keysExpectedOn, moveDate: enxoval.moveDate, steps: state.steps },
            items,
            { tier: enxoval.spendingTier, monthlyBudgetCents: enxoval.monthlyBudgetCents ?? null },
          )
        : null,
    [state, items, enxoval.moveDate, enxoval.spendingTier, enxoval.monthlyBudgetCents],
  );

  const replaceStep = (step: HandoverStepRecord) =>
    setState((current) => (current ? { ...current, steps: current.steps.map((entry) => (entry.id === step.id ? step : entry)) } : current));

  return {
    state,
    timeline,
    loadError,
    error,
    busyStepId,
    reload: load,
    clearError: useCallback(() => setError(""), []),
    /** Verdadeiro quando salvou. */
    async changeStep(stepId: string, input: { done?: boolean; hidden?: boolean }) {
      setBusyStepId(stepId);
      setError("");
      try {
        replaceStep(await updateHandoverStep(enxoval.id, stepId, input));
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Ops, tropeçamos aqui. Tente de novo em instantes.");
        return false;
      } finally {
        setBusyStepId(null);
      }
    },
    async saveKeys(input: { keysExpectedOn: string | null; offPlan: boolean | null }) {
      setState(await saveHandover(enxoval.id, input));
    },
    async addStep(input: { title: string; month: string }) {
      const step = await addHandoverStep(enxoval.id, input);
      setState((current) => (current ? { ...current, steps: [...current.steps, step] } : current));
    },
    async moveStep(step: TimelineStep, month: string | null) {
      replaceStep(await updateHandoverStep(enxoval.id, step.id, { month }));
    },
  };
}

export type Handover = ReturnType<typeof useHandover>;
