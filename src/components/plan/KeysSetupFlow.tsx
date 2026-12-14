// Fluxo guiado em passos puláveis: chaves (e data da mudança), lugar e perfil de gasto. Cada "Continuar" salva o
// próprio passo; só aparece o que ainda não foi respondido.
import { useId, useState } from "react";
import { Button } from "@/src/components/ui/button";
import { Label } from "@/src/components/ui/label";
import type { HandoverState } from "../../../shared/handover";
import { pendingSetupSteps, type SetupStep } from "../../planning/planSetup";
import type { SpendingTier } from "../../planning/spending";
import type { EnxovalSummary } from "../../types";
import { DatePicker } from "../DatePicker";
import type { PlanningUpdates } from "../PurchasePlan";
import { KeysFields, useKeysForm } from "./HandoverDialogs";
import { PlaceFields, TierChoices } from "./MoveFields";
import { PlanScreen } from "./PlanScreen";
import type { Handover } from "./useHandover";

const TITLES: Record<SetupStep, string> = {
  keys: "Chaves e mudança",
  place: "Onde fica a casa nova?",
  tier: "Como você quer gastar?",
};

interface FlowProps {
  enxoval: EnxovalSummary;
  canEdit: boolean;
  handover: Handover;
  focusTitle: boolean;
  onUpdateEnxoval: (updates: PlanningUpdates) => Promise<void>;
  onBack: () => void;
}

export function KeysSetupFlow(props: FlowProps) {
  const { handover, focusTitle, onBack } = props;
  if (handover.state) return <Flow {...props} state={handover.state} />;
  return (
    <PlanScreen title="Vamos montar seu plano" backLabel="Planejamento" onBack={onBack} focusTitle={focusTitle}>
      {handover.loadError ? (
        <>
          <p role="alert">{handover.loadError}</p>
          <Button variant="brand" size="brand" type="button" className="button button-outline" onClick={() => void handover.reload()}>
            Tentar de novo
          </Button>
        </>
      ) : (
        <p role="status">Abrindo o seu plano…</p>
      )}
    </PlanScreen>
  );
}

function Flow({ enxoval, canEdit, handover, state, focusTitle, onUpdateEnxoval, onBack }: FlowProps & { state: HandoverState }) {
  // Calculados uma vez, ao entrar: salvar um passo não pode fazer o seguinte sumir.
  const [{ steps, askMoveDate }] = useState(() =>
    pendingSetupSteps({ enxoval, keysExpectedOn: state.keysExpectedOn, canEdit, canEditDate: state.canEditDate }));
  const [index, setIndex] = useState(0);
  const [moved, setMoved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const keys = useKeysForm(state, enxoval.moveDate);
  const [moveDate, setMoveDate] = useState(enxoval.moveDate);
  const [uf, setUf] = useState(enxoval.state ?? "");
  const [city, setCity] = useState(enxoval.city ?? "");
  const [tier, setTier] = useState<SpendingTier>(enxoval.spendingTier);
  const dateLabel = useId();
  const dateValue = useId();

  const step = steps[index];
  const last = index >= steps.length - 1;

  function goTo(next: number) {
    setError("");
    setMoved(true);
    setIndex(next);
  }
  function advance() {
    if (last) onBack();
    else goTo(index + 1);
  }

  async function save() {
    setBusy(true);
    setError("");
    try {
      if (step === "keys") {
        await handover.saveKeys(keys.value());
        if (askMoveDate && moveDate) await onUpdateEnxoval({ moveDate });
      } else if (step === "place") {
        if (uf) await onUpdateEnxoval({ state: uf, city: city || null });
      } else await onUpdateEnxoval({ spendingTier: tier });
      advance();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível salvar. Tente de novo.");
    } finally {
      setBusy(false);
    }
  }

  if (!step) {
    return (
      <PlanScreen title="Tudo certo por aqui" backLabel="Planejamento" onBack={onBack} focusTitle={focusTitle}>
        <p>Não falta nenhuma resposta para montar o seu plano.</p>
        <Button variant="brand" size="brand" type="button" className="button button-dark" onClick={onBack}>Ver meu plano</Button>
      </PlanScreen>
    );
  }

  return (
    <PlanScreen
      key={step}
      title={TITLES[step]}
      backLabel={index > 0 ? "o passo anterior" : "Planejamento"}
      onBack={index > 0 ? () => goTo(index - 1) : onBack}
      focusTitle={focusTitle || moved}
    >
      {steps.length > 1 && (
        <p className="plan-sub">Passo {index + 1} de {steps.length} · você pode pular e preencher depois</p>
      )}
      <div className="plan-form">
        {step === "keys" && (
          <>
            <KeysFields form={keys} disabled={busy} />
            {askMoveDate ? (
              <div className="plan-field">
                <Label id={dateLabel}>Data da mudança (se já souber)</Label>
                <DatePicker
                  id={dateValue}
                  value={moveDate}
                  onChange={setMoveDate}
                  disabled={busy}
                  ariaLabelledBy={`${dateLabel} ${dateValue}`}
                  placeholder="Ainda não sei"
                />
              </div>
            ) : !enxoval.moveDate && (
              <p className="plan-sub">Data da mudança: ainda não sei. Dá para alterar em Minha mudança.</p>
            )}
          </>
        )}
        {step === "place" && (
          <>
            <PlaceFields uf={uf} city={city} disabled={busy} onState={(value) => { setUf(value); setCity(""); }} onCity={setCity} />
            <p className="plan-sub">O condomínio você encontra em Minha mudança.</p>
          </>
        )}
        {step === "tier" && (
          <>
            <p className="plan-sub">Serve como referência. O preço de cada item é sempre o que você informa.</p>
            <TierChoices value={tier} disabled={busy} onChange={setTier} />
          </>
        )}
        {error && <p className="pp-error" role="alert">{error}</p>}
        <div className="plan-actions is-stacked">
          <Button variant="brand" size="brand" type="button" className="button button-dark" disabled={busy} onClick={() => void save()}>
            {busy ? "Salvando…" : last ? "Ver meu plano" : "Continuar"}
          </Button>
          <Button variant="brand" size="brand" type="button" className="plan-text-button" disabled={busy} onClick={advance}>
            Pular
          </Button>
        </div>
      </div>
    </PlanScreen>
  );
}
